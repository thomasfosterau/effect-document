/**
 * The XLSX Reader: .xlsx bytes -> a multi-worksheet document in the XLSX read
 * profile.
 *
 * Opens the OOXML package with the shared `OpcReader` (lazy, size-limited
 * inflation), resolves the workbook and worksheet parts through their
 * relationship files, parses the SpreadsheetML, and builds
 * a sparse, typed worksheet per sheet.
 *
 * A worksheet holds only the rows that hold a value: empty `<row>`s and
 * style-only `<c>`s are not kept, and `<dimension>` is not read (it is only a
 * hint). A row's cells are positional, so it costs its width: one past its
 * last valued cell (a sheet with one value at A1 and one at XFD1048576 holds
 * two rows, the second 16,384 positions wide). `maxCells` is one budget of
 * those positions for the whole workbook: a sheet needing more than the
 * sheets before it left fails with a DocumentParseError, so many sheets (or one sheet
 * referenced many times) cannot add up to an unbounded allocation.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { sniffOpc } from "../shared/sniff.ts";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  Attributes,
  type CellComment,
  Document,
  worksheetFromRows,
  withSheetComments,
  rowIndexes,
  type SheetVisibility,
  Worksheet,
  type WorksheetRow,
} from "../../schema/index.ts";
import { type Doc, trustAs } from "../../profile/index.ts";
import {
  type Content,
  contentToBytes,
  logDiagnostic,
  logDiagnostics,
  DocumentParseError,
  SourcePosition,
  makeReader,
  type Reader,
  type Sniffer,
  markTruncated,
} from "../../io/index.ts";
import type { SharedString } from "./cellText.ts";
import { sharedStringOf } from "./richText.ts";
import {
  OpcError,
  OpcLimits,
  OpcReader,
  ooxmlParseError,
  readPackageMeta,
} from "../shared/index.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";
import { parseWithScannedContent } from "../shared/xml.ts";
import {
  parseWorksheetRows,
  type RowProps,
  textRowProps,
  treeRowProps,
  withRowProps,
  type WorksheetRows,
} from "./rows.ts";
import { scanSheetData } from "./sheetData.ts";
import { withLayoutOf } from "./layout.ts";
import { type CellStyles, cellStyles } from "./styles.ts";
import { readHyperlinks, unlinkedDiagnostic, withHyperlinks } from "./hyperlinks.ts";
import {
  type CommentSources,
  commentsDiagnostic,
  readPersons,
  readSheetComments,
  REL_PERSONS,
} from "./comments.ts";

import { XlsxRead, type XlsxReadFeature } from "./profile.ts";
import { checked, limitSetting, optionOf, setting, settingOr } from "../../io/settings.ts";

/**
 * The XLSX reader's features under their old name.
 *
 * @deprecated The reader's features are now {@link XlsxReadFeature}.
 */
export type SpreadsheetFeature = XlsxReadFeature;

const REL_OFFICE_DOCUMENT_SUFFIX = "/officeDocument";
const REL_WORKSHEET_SUFFIX = "/worksheet";
/** Sheet kinds without a cell grid, by relationship-type suffix. */
const NON_GRID_SHEET_KINDS: ReadonlyArray<readonly [suffix: string, kind: string]> = [
  ["/chartsheet", "chartsheet"],
  ["/dialogsheet", "dialogsheet"],
  ["/xlMacrosheet", "macrosheet"],
  ["/xlIntlMacrosheet", "macrosheet"],
];
const REL_SHARED_STRINGS_SUFFIX = "/sharedStrings";
const REL_STYLES_SUFFIX = "/styles";
const REL_THEME_SUFFIX = "/theme";

/** Options for the XLSX reader: the cell-count limit and the zip resource limits. */
export const XlsxReaderOptions = Schema.Struct({
  /**
   * The most cell positions (summed over every worksheet) the workbook may
   * hold: each row held costs its width, one past its last cell, as
   * its cells are positional. A sheet needing more than what the sheets
   * before it left fails the read with a DocumentParseError instead of exhausting
   * memory. Rows without a cell are not kept, so they cost nothing.
   * Defaults to {@link DEFAULT_MAX_CELLS}.
   */
  maxCells: limitSetting,
  /** Zip-bomb limits (entry count, entry size, total size); see `OpcLimits`. */
  limits: setting(OpcLimits),
  /** The password of a protected file. */
  password: setting(Schema.RedactedFromValue(Schema.String)),
  /**
   * A preview read: keep at most this many rows of each worksheet
   * (rows the sheet holds, a header row counting as one). A workbook with a
   * longer sheet is marked truncated in its metadata (`isTruncated`), naming
   * the sheets cut, so a preview never passes for the whole file. The sheet
   * is still parsed whole, within `maxCells`; only the document is bounded.
   * Unset keeps every row.
   */
  maxRows: limitSetting,
  /**
   * Whether cells and columns keep their styles (`true` by default). Without
   * them a sheet's text, numbers and booleans are plain cells, which take less
   * time and memory; dates are read as dates either way.
   */
  cellStyles: setting(Schema.Boolean),
  /**
   * Read each cell as the text Excel displays in it, by its number format
   * (`false` by default): `25.6%` for 0.256, `2 Jan 2024` for a date, a
   * formula's last result. A number displayed as its own digits stays a
   * number. For converting to a format whose readers should see what Excel
   * shows, such as CSV.
   */
  formatted: setting(Schema.Boolean),
  /**
   * Whether a number whose format shows a date reads as a `CellDate` (`true`
   * by default). Otherwise it stays Excel's serial number for the date: days
   * from the end of 1899, in a workbook with the 1904 date system too.
   */
  cellDates: setting(Schema.Boolean),
  /**
   * Whether an empty cell with a style is read, as a `CellBlank` (`false` by
   * default): the borders and fills of empty cells, and the far edges of a
   * merged range, which the cells it covers hold. Such cells count toward
   * `maxCells` and the sheet's extent, and a workbook may have styled far more
   * rows and columns than it uses. Has no effect without `cellStyles`.
   */
  blankCells: setting(Schema.Boolean),
});
export type XlsxReaderOptions = typeof XlsxReaderOptions.Type;

/** Main-part content types of spreadsheet packages (workbook, macro-enabled, template). */
const WORKBOOK_CONTENT_TYPES = [
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
  "application/vnd.ms-excel.template.macroEnabled.main+xml",
];

/** The default {@link XlsxReaderOptions.maxCells}: five million cell positions. */
export const DEFAULT_MAX_CELLS = 5_000_000;

// ============================================================================
// OOXML package navigation
// ============================================================================

/**
 * A required part, parsed; failures keep the part name and XML position.
 * `fastContentOf` names an element whose content is read by the XML layer's
 * fast scanner (a worksheet's `sheetData`).
 */
const parsePart = (
  pkg: OpcReader,
  path: string,
  fastContentOf?: string,
): Effect.Effect<XmlElement, DocumentParseError> =>
  Effect.try({
    try: () => {
      const root = pkg.xml(path, fastContentOf);
      if (Option.isNone(root))
        throw new OpcError("MissingPart", `Missing required package part: ${path}`);
      return root.value;
    },
    catch: (cause) => ooxmlParseError("xlsx", cause),
  });

// ============================================================================
// Sheet parsing
// ============================================================================

const parseSharedStrings = (root: XmlElement): ReadonlyArray<SharedString> =>
  findChildren(root, "si").map(sharedStringOf);

/**
 * A worksheet part's rows: its `sheetData` read straight into rows by
 * {@link scanSheetData} when the scanner can (the rest of the part still
 * parsed and checked), or else the part parsed into a tree and its rows read
 * from that, which every unusual sheet takes.
 */
const readWorksheetRows = (
  pkg: OpcReader,
  target: string,
  sharedStrings: ReadonlyArray<SharedString>,
  maxCells: number,
  styles: CellStyles,
): Effect.Effect<
  { readonly rows: WorksheetRows; readonly root: XmlElement; readonly props: RowProps },
  DocumentParseError
> =>
  Effect.flatMap(
    Effect.try({
      try: () => {
        return Option.flatMap(pkg.text(target), (text) =>
          Option.map(
            Option.filter(
              parseWithScannedContent(text, "sheetData", (xml, from) =>
                scanSheetData(xml, from, sharedStrings, maxCells, styles),
              ),
              // the rows the tree path reads: the root's first sheetData
              ({ root, target: scanned }) => findChild(root, "sheetData") === scanned,
            ),
            ({ value, root }) => ({
              rows: value,
              root,
              props: value.rowProps === true ? textRowProps(text) : [],
            }),
          ),
        );
      },
      catch: (cause) => ooxmlParseError("xlsx", cause),
    }),
    Option.match({
      onSome: (part) => Effect.succeed(part),
      onNone: () =>
        Effect.map(parsePart(pkg, target, "sheetData"), (root) => ({
          rows: parseWorksheetRows(root, sharedStrings, maxCells, styles),
          root,
          props: treeRowProps(root),
        })),
    }),
  );

/**
 * The failure for a sheet that needs more of `maxCells` than the sheets
 * before it left (`remaining`): each row held costs its width, and a row with
 * only a height or a hidden mark costs one.
 */
const tooLarge = (name: string, target: string, remaining: number, maxCells: number) =>
  new DocumentParseError({
    format: "xlsx",
    reason:
      `Worksheet "${name}" holds more than the ${remaining} cells left of the ` +
      `workbook's ${maxCells}-cell limit (maxCells; a row with only a height or a hidden mark counts as a cell)`,
    code: Option.some("LimitExceeded"),
    position: Option.some(
      SourcePosition.make({ sheet: Option.some(name), part: Option.some(target) }),
    ),
  });

/**
 * A sheet's `rows` with the hyperlinks its part (`root`, at `target`) declares
 * set on their cells, and an `xlsx.hyperlinkDropped` diagnostic for the
 * cells that hold no text to link. The rows are returned unchanged for a
 * sheet without hyperlinks.
 */
const sheetHyperlinks = (
  pkg: OpcReader,
  name: string,
  target: string,
  rows: ReadonlyArray<WorksheetRow>,
  root: XmlElement,
): Effect.Effect<ReadonlyArray<WorksheetRow>, DocumentParseError> =>
  Effect.flatMap(
    Effect.try({
      try: () =>
        findChild(root, "hyperlinks") === undefined
          ? { rows, unlinked: [] }
          : withHyperlinks(rows, readHyperlinks(root, pkg.rels(target))),
      catch: (cause) => ooxmlParseError("xlsx", cause),
    }),
    ({ rows: linked, unlinked }) =>
      Array.isReadonlyArrayEmpty(unlinked)
        ? Effect.succeed(linked)
        : Effect.as(logDiagnostic(unlinkedDiagnostic(name, unlinked)), linked),
  );

/**
 * The person lookup comment threads need: the workbook's `person.xml`,
 * read the first time a thread asks and not at all for a workbook without
 * threaded comments.
 */
const commentSources = (
  pkg: OpcReader,
  workbookRels: ReadonlyArray<{ readonly type: string; readonly target: string }>,
): CommentSources => {
  // read on first use: a one-element memo
  const memo: Array<Readonly<Record<string, string>>> = [];
  return {
    pkg,
    persons: () => {
      const hit = memo[0];
      if (hit !== undefined) return hit;
      const rel = workbookRels.find((workbookRel) => workbookRel.type === REL_PERSONS);
      const root = Option.flatMap(Option.fromUndefinedOr(rel), (result) => pkg.xml(result.target));
      const people = Option.match(root, { onNone: () => ({}), onSome: readPersons });
      memo.push(people);
      return people;
    },
  };
};

/**
 * `sheet` with the comments its part's relationships lead to, read after
 * the rows and layout and only when the sheet has any: legacy notes and
 * threaded comments (see `comments.ts`). A malformed comments part fails the
 * read as a bad merge `ref` does, positioned at the sheet and part; a comment
 * that can't be placed is left out with an `xlsx.commentDropped` diagnostic.
 * A preview read (`truncated`) keeps the comments on the rows it kept.
 */
const sheetWithComments = (
  sources: CommentSources,
  name: string,
  target: string,
  sheet: Worksheet,
  truncated: boolean,
): Effect.Effect<Worksheet, DocumentParseError> =>
  Effect.flatMap(
    Effect.try({
      try: () => readSheetComments(sources, sources.pkg.rels(target)),
      catch: (cause) => inSheet(ooxmlParseError("xlsx", cause), name),
    }),
    ({ comments, notes }) => {
      const kept = truncated ? onKeptRows(comments, sheet) : comments;
      const commented = withSheetComments(sheet, kept);
      return Array.isReadonlyArrayEmpty(notes)
        ? Effect.succeed(commented)
        : Effect.as(logDiagnostic(commentsDiagnostic(name, notes)), commented);
    },
  );

/** The comments on the rows `sheet` kept: its last row's index is looked up only when there are comments to cut. */
const onKeptRows = (
  comments: ReadonlyArray<CellComment>,
  sheet: Worksheet,
): ReadonlyArray<CellComment> => {
  if (Array.isReadonlyArrayEmpty(comments)) return comments;
  const lastRow = rowIndexes(sheet).at(-1) ?? -1;
  return comments.filter((comment) => comment.row <= lastRow);
};

/** `error` positioned at the sheet it was read from, besides the part it names. */
const inSheet = (error: DocumentParseError, sheet: string): DocumentParseError =>
  new DocumentParseError({
    format: error.format,
    reason: error.reason,
    code: error.code,
    position: Option.some(
      SourcePosition.make({
        ...Option.getOrElse(error.position, () => SourcePosition.make({})),
        sheet: Option.some(sheet),
      }),
    ),
    cause: error.cause,
  });

/**
 * The rows a read keeps of a sheet's: all of them, or the first `maxRows`
 * for a preview read, saying whether any were cut.
 */
const previewRows = (
  rows: ReadonlyArray<WorksheetRow>,
  maxRows: Option.Option<number>,
): { readonly rows: ReadonlyArray<WorksheetRow>; readonly truncated: boolean } =>
  Option.isSome(maxRows) && rows.length > maxRows.value
    ? { rows: rows.slice(0, Math.max(0, Math.floor(maxRows.value))), truncated: true }
    : { rows, truncated: false };

/**
 * A sheet with no cell grid, keeping its place and name in the workbook,
 * tagged with what it is (`attr.data.kind`): a chartsheet, a dialogsheet, a
 * macrosheet, or a sheet the workbook links no part to (`"unlinked"`).
 */
const emptySheet = (
  name: string,
  kind: string,
  visibility: Option.Option<SheetVisibility>,
): Worksheet =>
  new Worksheet({
    attr: Option.some(Attributes.make({ data: Option.some({ kind }) })),
    name,
    columns: [],
    rows: [],
    merges: [],
    visibility,
  });

/** A `<sheet>`'s visibility from its `state`: hidden, very hidden, or shown (none). */
const visibilityOf = (sheetEl: XmlElement): Option.Option<SheetVisibility> => {
  const state = getAttr(sheetEl, "state");
  return state === "hidden" || state === "veryHidden" ? Option.some(state) : Option.none();
};

// ============================================================================
// Reader
// ============================================================================

/** Create an XLSX Reader with the given options baked in. */
export const makeXlsxReader = (given: XlsxReaderOptions = {}): Reader<XlsxReadFeature> => {
  const options = checked(XlsxReaderOptions, given);
  const maxCells = settingOr(options.maxCells, DEFAULT_MAX_CELLS);
  const maxRows = optionOf(options.maxRows);
  const keep = {
    styles: settingOr(options.cellStyles, true),
    formatted: settingOr(options.formatted, false),
    dates: settingOr(options.cellDates, true),
    blanks: settingOr(options.blankCells, false),
  };

  const read = (input: Content): Effect.Effect<Doc<XlsxReadFeature>, DocumentParseError> =>
    Effect.gen(function* () {
      const { pkg, workbookPath, relationships } = yield* Effect.try({
        try: () => {
          const opened = new OpcReader(
            contentToBytes(input),
            settingOr(options.limits, {}),
            optionOf(options.password),
          );
          if (Option.isNone(opened.text("_rels/.rels")))
            throw new OpcError("MissingPart", "Missing required package part: _rels/.rels");
          const mainPath = opened.rootTarget(REL_OFFICE_DOCUMENT_SUFFIX, "xl/workbook.xml");
          opened.expectMainPart(mainPath, "xlsx", WORKBOOK_CONTENT_TYPES);
          return {
            pkg: opened,
            workbookPath: mainPath,
            relationships: opened.rels(mainPath).filter((rel) => !rel.external),
          };
        },
        catch: (cause) => ooxmlParseError("xlsx", cause),
      });

      const sharedStringsRel = relationships.find((rel) =>
        rel.type.endsWith(REL_SHARED_STRINGS_SUFFIX),
      );
      const sharedStrings: ReadonlyArray<SharedString> =
        sharedStringsRel === undefined
          ? []
          : parseSharedStrings(yield* parsePart(pkg, sharedStringsRel.target));

      const sources = commentSources(pkg, relationships);
      const workbookRoot = yield* parsePart(pkg, workbookPath);
      const partOf = (suffix: string): Option.Option<XmlElement> =>
        Option.flatMap(
          Option.fromUndefinedOr(relationships.find((rel) => rel.type.endsWith(suffix))),
          (rel) => pkg.xml(rel.target),
        );
      const styles = yield* Effect.try({
        try: () =>
          cellStyles(
            partOf(REL_STYLES_SUFFIX),
            keep.styles ? partOf(REL_THEME_SUFFIX) : Option.none(),
            workbookRoot,
            keep,
          ),
        catch: (cause) => ooxmlParseError("xlsx", cause),
      });
      const sheetsEl = findChild(workbookRoot, "sheets");
      const sheetEntries = sheetsEl === undefined ? [] : findChildren(sheetsEl, "sheet");

      if (Array.isReadonlyArrayEmpty(sheetEntries)) {
        return yield* new DocumentParseError({
          format: "xlsx",
          reason: "Workbook contains no sheets",
          code: Option.some("MissingPart"),
        });
      }

      // The cells every sheet read so far has allocated (sheets are read in
      // order, one at a time), so maxCells bounds the workbook as a whole.
      let allocated = 0;
      // the sheets a preview read cut short
      const cut: Array<string> = [];

      const worksheets = yield* Effect.forEach(
        sheetEntries,
        (sheetEl, index) =>
          Effect.gen(function* () {
            const name = getAttr(sheetEl, "name") ?? `Sheet${index + 1}`;
            const visibility = visibilityOf(sheetEl);
            const relId = getAttr(sheetEl, "id");
            const rel = relationships.find((relationship) => relationship.id === relId);

            if (rel !== undefined && !rel.type.endsWith(REL_WORKSHEET_SUFFIX)) {
              // Chartsheets, dialogsheets and macrosheets have no cell grid: keep
              // their place and name as an empty sheet tagged with its kind.
              const kind = NON_GRID_SHEET_KINDS.find(([suffix]) => rel.type.endsWith(suffix))?.[1];
              if (kind !== undefined) return emptySheet(name, kind, visibility);
            }

            if (relId === undefined || relId === "") {
              // The workbook lists the sheet but links no part to it (a VBA
              // module LibreOffice left behind, Apache POI bug 60825): there
              // is nothing to read, so keep its place and name as an empty
              // sheet tagged as unlinked, rather than failing the workbook.
              return emptySheet(name, "unlinked", visibility);
            }

            const target =
              rel !== undefined && rel.type.endsWith(REL_WORKSHEET_SUFFIX) ? rel.target : undefined;
            if (target === undefined) {
              return yield* new DocumentParseError({
                format: "xlsx",
                reason: `Cannot resolve worksheet part for sheet "${name}" (relationship "${relId}")`,
                code: Option.some("MissingPart"),
                position: Option.some(SourcePosition.make({ sheet: Option.some(name) })),
              });
            }

            const remaining = maxCells - allocated;
            const part = yield* readWorksheetRows(pkg, target, sharedStrings, remaining, styles);
            const parsed = part.rows;
            if (Predicate.isTagged(parsed, "TooLarge"))
              return yield* tooLarge(name, target, remaining, maxCells);
            const sized = withRowProps(parsed.rows, part.props);
            if (parsed.cells + sized.added > remaining)
              return yield* tooLarge(name, target, remaining, maxCells);
            allocated += parsed.cells + sized.added;
            const preview = previewRows(sized.rows, maxRows);
            if (preview.truncated) cut.push(name);
            const linked = yield* sheetHyperlinks(pkg, name, target, preview.rows, part.root);
            const laidOut = withLayoutOf(
              worksheetFromRows(name, linked),
              part.root,
              preview.truncated,
              visibility,
              styles,
            );
            if (Result.isFailure(laidOut))
              return yield* new DocumentParseError({
                format: "xlsx",
                reason: `Worksheet "${name}" has ${laidOut.failure}`,
                code: Option.some("MalformedXml"),
                position: Option.some(
                  SourcePosition.make({ sheet: Option.some(name), part: Option.some(target) }),
                ),
              });
            return yield* sheetWithComments(
              sources,
              name,
              target,
              laidOut.success,
              preview.truncated,
            );
          }),
        { concurrency: 1 },
      );

      const { meta, diagnostics } = readPackageMeta(pkg, "xlsx");
      yield* logDiagnostics(diagnostics);

      const doc = trustAs<XlsxReadFeature>(
        new Document({ meta, blocks: worksheets, font: styles.font }),
      );
      return Option.isSome(maxRows) && Array.isReadonlyArrayNonEmpty(cut)
        ? markTruncated(doc, { maxRows: maxRows.value, sheets: cut })
        : doc;
    });

  return makeReader({ format: "xlsx", profile: XlsxRead, read, readStream: Option.none() });
};

/**
 * The XLSX sniffer, for `detect`: a zip whose main part (found as
 * the reader finds it) is declared a SpreadsheetML main part, which is what
 * the reader requires.
 */
export const sniffXlsx: Sniffer = (content) =>
  sniffOpc(content, {
    name: "SpreadsheetML",
    fallback: "xl/workbook.xml",
    contentTypes: WORKBOOK_CONTENT_TYPES,
  });

/** An XLSX reader, as a service: a program that depends on it can have one provided. */
export class XlsxReader extends Context.Service<XlsxReader, Reader<XlsxReadFeature>>()(
  "@thomasfosterau/effect-document/XlsxReader",
) {
  /** The XLSX reader with its default options. */
  static readonly layer = Layer.sync(XlsxReader, () => makeXlsxReader());

  /** An XLSX reader with `options`. */
  static readonly layerWith = (options: XlsxReaderOptions): Layer.Layer<XlsxReader> =>
    Layer.sync(XlsxReader, () => makeXlsxReader(options));
}
