/**
 * The XLSX Writer: an XLSX-profile document -> .xlsx bytes.
 *
 * Generates a minimal but valid OOXML spreadsheet package (workbook,
 * worksheets, shared strings, content types, relationships) and zips it with
 * fflate. The input type guarantees only worksheet blocks reach the writer.
 */

import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  type SheetRow,
  type CellComment,
  type CellDate,
  rowCellsOf,
  rowEntries,
  isPlainRow,
  rowIndexes,
  type SheetCell,
  sheetExtent,
  type SheetVisibility,
  type Worksheet,
} from "../../schema/index.ts";
import { breaksWhole, type Diagnostic, type Doc, isThreadComment } from "../../profile/index.ts";
import {
  bytes,
  type Content,
  logDiagnostics,
  makeWriter,
  DocumentWriteError,
  type Writer,
} from "../../io/index.ts";
import { metadataDiagnostics } from "../../io/metaDates.ts";
import { dateWidth } from "./dates.ts";
import { type SheetRenames, sheetRenames } from "./formula.ts";
import { Xlsx, type XlsxFeature } from "./profile.ts";
import { toA1 } from "./a1.ts";
import {
  NON_FINITE_CELL,
  type RenderedCell,
  SharedStrings,
  cellToSpreadsheetMl,
  escapeXstring,
} from "./cellTypes.ts";
import { type CellHyperlink, cellHyperlink, hyperlinksXml, REL_HYPERLINK } from "./hyperlinks.ts";
import {
  NS_CONTENT_TYPES,
  NS_PKG_REL,
  NS_REL_DOC,
  PROPS_CONTENT_TYPES,
  propsParts,
  propsRelationships,
  XML_DECL,
} from "../shared/index.ts";
import { zipOf } from "../../zip/archive.ts";
import { escapeAttr } from "../shared/xml.ts";
import { colsXml, mergeCellsXml } from "./layout.ts";
import { MAIN_TYPES } from "./mainPart.ts";
import { cellFormat, StyleSheet } from "./styleSheet.ts";
import {
  commentPeople,
  CT_COMMENTS,
  CT_PERSONS,
  CT_THREADED_COMMENTS,
  CT_VML_DRAWING,
  type CommentsXml,
  commentsXml,
  personsXml,
  REL_COMMENTS,
  REL_PERSONS,
  REL_THREADED_COMMENTS,
  REL_VML_DRAWING,
  reshapedDiagnostic,
  unkeptDiagnostic,
} from "./comments.ts";
import { checked, setting, settingOr } from "../../io/settings.ts";

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

const CT_WORKSHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const CT_SHARED_STRINGS =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml";
const CT_STYLES = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const CT_RELS = "application/vnd.openxmlformats-package.relationships+xml";

const REL_OFFICE_DOCUMENT =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const REL_WORKSHEET =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const REL_STYLES = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";
const REL_SHARED_STRINGS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings";

// ============================================================================
// Sheet names
// ============================================================================

const MAX_SHEET_NAME = 31;

/** Truncate to `max` UTF-16 units without splitting a surrogate pair. */
const truncate = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
};

/** Characters a sheet name may not contain: `[]:*?/\` and the C0 controls. */
// oxlint-disable-next-line eslint/no-control-regex -- the C0 controls are among the characters a sheet name forbids
const SHEET_NAME_FORBIDDEN = /[[\]:*?/\\\u0000-\u001F]/g;

/**
 * Make sheet names Excel accepts, deterministically: `[ ] : * ? / \` and
 * control characters become `_`, leading/trailing apostrophes are dropped, empty names become
 * `Sheet<n>`, the reserved `History` gets a suffix, names are cut to 31
 * characters, and case-insensitive duplicates are numbered ("Data (2)").
 */
export const sanitizeSheetNames = (names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const used = new Set<string>();
  return names.map((raw, index) => {
    let base = raw.replace(SHEET_NAME_FORBIDDEN, "_").replace(/^'+|'+$/g, "");
    if (base === "") base = `Sheet${index + 1}`;
    if (base.toLowerCase() === "history") base = `${base}_`;
    base = truncate(base, MAX_SHEET_NAME);
    let name = base;
    for (let count = 2; used.has(name.toLowerCase()); count++) {
      const suffix = ` (${count})`;
      name = truncate(base, MAX_SHEET_NAME - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
};

/** The diagnostic for a sheet whose name `sanitizeSheetNames` changed. */
const renamedSheets = (
  names: ReadonlyArray<string>,
  written: ReadonlyArray<string>,
): Array<Diagnostic> =>
  names.flatMap((name, index) => {
    const as = written[index] ?? name;
    return as === name
      ? []
      : [
          {
            format: "xlsx",
            stage: "write",
            code: "xlsx.sheetRenamed",
            severity: "converted",
            path: [name],
            detail: `sheet "${name}" written as "${as}", a name Excel accepts`,
          } as const,
        ];
  });

/** The diagnostic for a number cell SpreadsheetML cannot hold, written as `#NUM!`. */
const nonFinite = (sheet: string, address: string, cell: SheetCell): Diagnostic => ({
  format: "xlsx",
  stage: "write",
  code: "xlsx.nonFiniteNumber",
  severity: "converted",
  path: [sheet, address],
  detail: `${Predicate.isTagged(cell, "CellNumber") ? String(cell.value) : "a number"} in ${sheet}!${address} written as #NUM!`,
});

/** The diagnostic for a date SpreadsheetML cannot hold, written as text. */
const undatable = (sheet: string, address: string, { value }: CellDate): Diagnostic => ({
  format: "xlsx",
  stage: "write",
  code: "xlsx.dateOutOfRange",
  severity: "converted",
  path: [sheet, address],
  detail: `${DateTime.formatIso(value)} in ${sheet}!${address} written as text: Excel's dates run from 1900 to 9999`,
});

/** The diagnostic for a cell whose number format shows a date and its value is a number, or the other way round. */
const misformatted = (sheet: string, address: string, cell: SheetCell): Diagnostic => ({
  format: "xlsx",
  stage: "write",
  code: "xlsx.dateFormatMismatch",
  severity: "converted",
  path: [sheet, address],
  detail: Predicate.isTagged(cell, "CellDate")
    ? `the date in ${sheet}!${address} written in a date format, as its own shows no date`
    : `the number in ${sheet}!${address} written as a date, as its number format shows one`,
});

// ============================================================================
// Part generation
// ============================================================================

/**
 * `[Content_Types].xml`: the sheets, and, for the `commentParts` sheets that
 * have comments (numbered from 1), their comments parts and the `vml`
 * extension of the drawings that show them, and, for the `threadedParts`
 * sheets with threads, their threaded comments and the workbook's people.
 */
const contentTypesXml = (
  sheetCount: number,
  commentParts: number,
  threadedParts: number,
  variant: XlsxVariant,
): string => {
  const overrides =
    globalThis.Array.from(
      { length: sheetCount },
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${CT_WORKSHEET}"/>`,
    ).join("") +
    globalThis.Array.from(
      { length: commentParts },
      (_, index) =>
        `<Override PartName="/xl/comments${index + 1}.xml" ContentType="${CT_COMMENTS}"/>`,
    ).join("") +
    globalThis.Array.from(
      { length: threadedParts },
      (_, index) =>
        `<Override PartName="/xl/threadedComments/threadedComment${index + 1}.xml" ContentType="${CT_THREADED_COMMENTS}"/>`,
    ).join("") +
    (threadedParts > 0
      ? `<Override PartName="/xl/persons/person.xml" ContentType="${CT_PERSONS}"/>`
      : "");
  return (
    XML_DECL +
    `<Types xmlns="${NS_CONTENT_TYPES}">` +
    `<Default Extension="rels" ContentType="${CT_RELS}"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    (commentParts > 0 ? `<Default Extension="vml" ContentType="${CT_VML_DRAWING}"/>` : "") +
    `<Override PartName="/xl/workbook.xml" ContentType="${MAIN_TYPES[variant]}"/>` +
    overrides +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="${CT_SHARED_STRINGS}"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="${CT_STYLES}"/>` +
    PROPS_CONTENT_TYPES +
    `</Types>`
  );
};

const rootRelsXml = (): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="xl/workbook.xml"/>` +
  propsRelationships("rId2", "rId3") +
  `</Relationships>`;

/** A workbook's sheet as `<sheets>` lists it: its (sanitized) name and, when hidden, how. */
interface SheetEntry {
  readonly name: string;
  readonly visibility: Option.Option<SheetVisibility>;
}

/**
 * `<bookViews>` opening the workbook on its first shown sheet when the first
 * sheet is hidden (Excel opens on `activeTab`, 0 by default, and a hidden
 * active sheet is shown anyway); nothing otherwise.
 */
const bookViewsXml = (sheets: ReadonlyArray<SheetEntry>): string => {
  const active = sheets.findIndex((sheet) => Option.isNone(sheet.visibility));
  return active <= 0 ? "" : `<bookViews><workbookView activeTab="${active}"/></bookViews>`;
};

const workbookXml = (entries: ReadonlyArray<SheetEntry>, recalculate: boolean): string => {
  const sheets = entries
    .map(
      ({ name, visibility }, index) =>
        `<sheet name="${escapeAttr(name)}" sheetId="${index + 1}"${Option.match(visibility, {
          onNone: () => "",
          onSome: (state) => ` state="${state}"`,
        })} r:id="rId${index + 1}"/>`,
    )
    .join("");
  return (
    XML_DECL +
    `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL_DOC}">` +
    bookViewsXml(entries) +
    `<sheets>${sheets}</sheets>` +
    // Formulas without a cached result would show blank until recalculated.
    (recalculate ? `<calcPr fullCalcOnLoad="1"/>` : "") +
    `</workbook>`
  );
};

const workbookRelsXml = (sheetCount: number, persons: boolean): string => {
  const sheetRels = globalThis.Array.from(
    { length: sheetCount },
    (_, index) =>
      `<Relationship Id="rId${index + 1}" Type="${REL_WORKSHEET}" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  return (
    XML_DECL +
    `<Relationships xmlns="${NS_PKG_REL}">` +
    sheetRels +
    `<Relationship Id="rId${sheetCount + 1}" Type="${REL_SHARED_STRINGS}" Target="sharedStrings.xml"/>` +
    `<Relationship Id="rId${sheetCount + 2}" Type="${REL_STYLES}" Target="styles.xml"/>` +
    (persons
      ? `<Relationship Id="rId${sheetCount + 3}" Type="${REL_PERSONS}" Target="persons/person.xml"/>`
      : "") +
    `</Relationships>`
  );
};

const sharedStringsXml = (table: SharedStrings): string => {
  const strings = table.strings;
  const items = strings
    .map((state) =>
      Predicate.isString(state)
        ? `<si><t xml:space="preserve">${escapeXstring(state)}</t></si>`
        : `<si>${state.runsXml}</si>`,
    )
    .join("");
  return (
    XML_DECL +
    `<sst xmlns="${NS_MAIN}" count="${table.count}" uniqueCount="${strings.length}">` +
    items +
    `</sst>`
  );
};

/** A relationship of a worksheet part: its id, type, target and whether the target is outside the package. */
interface SheetRel {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

/** A worksheet's part, and the relationships it needs: its hyperlinks' and its comments'. */
interface SheetPart {
  readonly xml: string;
  readonly rels: ReadonlyArray<SheetRel>;
}

/** A worksheet part's `_rels` part. */
const sheetRelsXml = (rels: SheetPart["rels"]): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  rels
    .map(
      ({ id, type, target, external }) =>
        `<Relationship Id="${id}" Type="${type}" Target="${escapeAttr(target)}"${external ? ' TargetMode="External"' : ""}/>`,
    )
    .join("") +
  `</Relationships>`;

/**
 * The relationships of a worksheet's comments, numbered after its `taken`
 * hyperlink relationships: the comments part, the VML drawing, the
 * drawing's id being the one `<legacyDrawing>` names, and, for a sheet with
 * threads (`threadedPart`, from 1; 0 for none), its threaded comments.
 */
const commentRels = (part: number, taken: number, threadedPart: number) => ({
  rels: [
    {
      id: `rId${taken + 1}`,
      type: REL_COMMENTS,
      target: `../comments${part}.xml`,
      external: false,
    },
    {
      id: `rId${taken + 2}`,
      type: REL_VML_DRAWING,
      target: `../drawings/vmlDrawing${part}.vml`,
      external: false,
    },
    ...(threadedPart > 0
      ? [
          {
            id: `rId${taken + 3}`,
            type: REL_THREADED_COMMENTS,
            target: `../threadedComments/threadedComment${threadedPart}.xml`,
            external: false,
          },
        ]
      : []),
  ],
  drawingId: `rId${taken + 2}`,
});

/**
 * A worksheet's part. A `NaN` or `±Infinity` number, which SpreadsheetML
 * cannot hold, is written as `#NUM!` and reported in `notes`. A rich
 * cell that breaks the `Xlsx` profile's `whole` rule (a link over only part of
 * it, which a document built through `trustAs` can hold) is listed in
 * `partial` (as `Sheet!A1`), for the writer to refuse rather than widen it
 * silently. A sheet whose comments are written as part `commentPart`
 * (from 1; 0 for none) points its `<legacyDrawing>` at their drawing.
 */
const worksheetXml = (
  ws: Worksheet,
  sharedStrings: SharedStrings,
  styles: StyleSheet,
  merges: string,
  notes: Array<Diagnostic>,
  partial: Array<string>,
  commentPart: number,
  threadedPart: number,
  renames: SheetRenames,
): SheetPart => {
  const links: Array<CellHyperlink> = [];
  // The worksheet is sparse, as SpreadsheetML is: each row and cell goes out
  // at its own index, and blank cells without a style emit no <c>. <dimension> declares the
  // extent of the cells the sheet holds.
  const extent = sheetExtent(ws);
  const dimension =
    extent.rows === 0 || extent.columns === 0
      ? ""
      : `<dimension ref="A1:${toA1(extent.columns - 1, extent.rows - 1)}"/>`;
  const indexes = rowIndexes(ws);
  // the widths the columns' dates need
  const fits = new Map<number, number>();
  // a date is a number, or text where Excel has no such date
  const placeDate = (
    cell: CellDate,
    col: number,
    address: string,
    { type }: RenderedCell,
    code: string,
  ): void => {
    if (Option.isSome(type)) notes.push(undatable(ws.name, address, cell));
    else fits.set(col, Math.max(fits.get(col) ?? 0, dateWidth(code)));
  };
  const rows = ws.rows
    .map((row, position) => {
      const index = indexes[position] ?? position;
      const cells = rowEntries(row).flatMap(([col, cell]) => {
        const rendered = cellToSpreadsheetMl(cell, sharedStrings, renames, styles.font);
        const address = toA1(col, index);
        const { code, mistaken } = cellFormat(cell);
        const style = styles.indexOf(cell.style, code);
        const styleAttr = style === 0 ? "" : ` s="${style}"`;
        // a blank cell is written for its look alone
        if (Option.isNone(rendered)) return style === 0 ? [] : [`<c r="${address}"${styleAttr}/>`];
        const { type, inner } = rendered.value;
        if (rendered.value === NON_FINITE_CELL) notes.push(nonFinite(ws.name, address, cell));
        if (mistaken) notes.push(misformatted(ws.name, address, cell));
        if (Predicate.isTagged(cell, "CellDate"))
          placeDate(cell, col, address, rendered.value, code);
        const link = Predicate.isTagged(cell, "CellRichText")
          ? cellHyperlink(cell, address)
          : Option.none();
        if (Option.isSome(link)) {
          links.push(link.value);
          if (
            Predicate.isTagged(cell, "CellRichText") &&
            Xlsx.whole.some((rule) => breaksWhole(cell.runs, rule))
          )
            partial.push(`${ws.name}!${link.value.ref}`);
        }
        const typeAttr = Option.isNone(type) ? "" : ` t="${type.value}"`;
        return [`<c r="${address}"${styleAttr}${typeAttr}>${inner}</c>`];
      });
      return `<row r="${index + 1}"${isPlainRow(row) ? "" : rowProps(row)}>${cells.join("")}</row>`;
    })
    .join("");
  const hyperlinks = hyperlinksXml(links, escapeAttr);
  const linkRels: ReadonlyArray<SheetRel> = hyperlinks.rels.map(({ id, url }) => ({
    id,
    type: REL_HYPERLINK,
    target: url,
    external: true,
  }));
  const commented =
    commentPart > 0
      ? Option.some(commentRels(commentPart, linkRels.length, threadedPart))
      : Option.none();
  const ns = hyperlinks.xml === "" && Option.isNone(commented) ? "" : ` xmlns:r="${NS_REL_DOC}"`;
  // <legacyDrawing> follows <hyperlinks> in a worksheet's element order
  const legacyDrawing = Option.match(commented, {
    onNone: () => "",
    onSome: ({ drawingId }) => `<legacyDrawing r:id="${drawingId}"/>`,
  });
  return {
    xml:
      XML_DECL +
      `<worksheet xmlns="${NS_MAIN}"${ns}>${dimension}${colsXml(ws.columns, fits, (sheetColumn) => styles.indexOf(sheetColumn.style))}<sheetData>${rows}</sheetData>${merges}${hyperlinks.xml}${legacyDrawing}</worksheet>`,
    rels: [
      ...linkRels,
      ...Option.match(commented, { onNone: () => [], onSome: (current) => current.rels }),
    ],
  };
};

/** A `<row>`'s attributes for its height (a custom one) and whether it is hidden. */
const rowProps = (row: SheetRow): string => {
  const ht = Option.isSome(row.height) ? ` ht="${row.height.value}" customHeight="1"` : "";
  return Option.contains(row.hidden, true) ? `${ht} hidden="1"` : ht;
};

/** Whether a row's height can be written: none, or a finite, non-negative number of points. */
const isRowHeight = (height: Option.Option<number>): boolean =>
  Option.isNone(height) || (Number.isFinite(height.value) && height.value >= 0);

/** A worksheet's comments, empty when it has none. */
const commentsOf = (ws: Worksheet): ReadonlyArray<CellComment> =>
  Option.getOrElse(ws.comments, () => []);

// ============================================================================
// Writer
// ============================================================================

const XlsxVariant = Schema.Literals(["xlsx", "xltx"]);
type XlsxVariant = typeof XlsxVariant.Type;

/** Options for the XLSX writer. */
export const XlsxWriterOptions = Schema.Struct({
  /** Zip compression level 0-9 (defaults to 6). */
  compressionLevel: setting(Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])),
  /** A workbook (`"xlsx"`, the default), or a template that new workbooks start from (`"xltx"`). */
  variant: setting(XlsxVariant),
});
export type XlsxWriterOptions = typeof XlsxWriterOptions.Type;

/** Create an XLSX Writer with the given options baked in. */
export const makeXlsxWriter = (given: XlsxWriterOptions = {}): Writer<XlsxFeature> => {
  const options = checked(XlsxWriterOptions, given);
  const level = settingOr(options.compressionLevel, 6);
  const variant = settingOr(options.variant, "xlsx");

  const write = (doc: Doc<XlsxFeature>): Effect.Effect<Content, DocumentWriteError> => {
    const worksheets = doc.blocks.filter((block): block is Worksheet =>
      Predicate.isTagged(block, "Worksheet"),
    );
    if (Array.isReadonlyArrayEmpty(worksheets))
      return Effect.fail(
        new DocumentWriteError({
          format: "xlsx",
          reason: "document contains no worksheets to write",
        }),
      );
    const badHeight = worksheets.find((ws) =>
      ws.rows.some((row) => !isPlainRow(row) && !isRowHeight(row.height)),
    );
    if (badHeight !== undefined)
      return Effect.fail(
        new DocumentWriteError({
          format: "xlsx",
          reason: `worksheet "${badHeight.name}" has a row height that is not a finite, non-negative number of points`,
        }),
      );
    if (worksheets.every((ws) => Option.isSome(ws.visibility)))
      return Effect.fail(
        new DocumentWriteError({
          format: "xlsx",
          reason: "every worksheet is hidden: a workbook must show at least one",
        }),
      );
    const merges = Result.all(worksheets.map((ws) => mergeCellsXml(ws.merges)));
    if (Result.isFailure(merges))
      return Effect.fail(new DocumentWriteError({ format: "xlsx", reason: merges.failure }));
    // each sheet with comments, numbered from 1 as Excel numbers their parts
    const withComments = worksheets.map((ws) => Array.isReadonlyArrayNonEmpty(commentsOf(ws)));
    const commentPart = withComments.map((has, index) =>
      has ? withComments.slice(0, index + 1).filter(Boolean).length : 0,
    );
    // each sheet with a thread has a threaded comments part too, numbered likewise,
    // and the workbook lists the people who write them
    const withThreads = worksheets.map((ws) =>
      commentsOf(ws).some((cellComment) => isThreadComment(cellComment.comment)),
    );
    const threadedPart = withThreads.map((has, index) =>
      has ? withThreads.slice(0, index + 1).filter(Boolean).length : 0,
    );
    const people = commentPeople(worksheets.map(commentsOf));
    const comments = Result.all(
      worksheets.map((ws, index): Result.Result<Option.Option<CommentsXml>, string> =>
        commentPart[index] === 0
          ? Result.succeed(Option.none())
          : Result.mapBoth(
              commentsXml(commentsOf(ws), commentPart[index] ?? 0, index + 1, people),
              {
                onSuccess: Option.some,
                onFailure: (reason) => `worksheet "${ws.name}": ${reason}`,
              },
            ),
      ),
    );
    if (Result.isFailure(comments))
      return Effect.fail(new DocumentWriteError({ format: "xlsx", reason: comments.failure }));
    return Effect.try({
      try: () => {
        const sharedStrings = new SharedStrings();
        const styles = new StyleSheet(doc.font);
        const names = worksheets.map((worksheet) => worksheet.name);
        const sheetNames = sanitizeSheetNames(names);
        const notes = renamedSheets(names, sheetNames);
        const renames = sheetRenames(names, sheetNames);
        comments.success.forEach((part, index) => {
          if (Option.isSome(part) && Array.isReadonlyArrayNonEmpty(part.value.unkept))
            notes.push(unkeptDiagnostic(names[index] ?? "", part.value.unkept));
          if (Option.isSome(part) && Array.isReadonlyArrayNonEmpty(part.value.reshaped))
            notes.push(reshapedDiagnostic(names[index] ?? "", part.value.reshaped));
        });
        const partial: Array<string> = [];
        const sheetXmls = worksheets.map((ws, index) =>
          worksheetXml(
            ws,
            sharedStrings,
            styles,
            merges.success[index] ?? "",
            notes,
            partial,
            commentPart[index] ?? 0,
            threadedPart[index] ?? 0,
            renames,
          ),
        );

        const recalculate = worksheets.some((ws) =>
          ws.rows.some((row) =>
            rowCellsOf(row).some(
              (cell) => Predicate.isTagged(cell, "CellFormula") && Option.isNone(cell.result),
            ),
          ),
        );

        const files = {
          "[Content_Types].xml": contentTypesXml(
            worksheets.length,
            commentPart.reduce((total, part) => Math.max(total, part), 0),
            threadedPart.reduce((total, part) => Math.max(total, part), 0),
            variant,
          ),
          "_rels/.rels": rootRelsXml(),
          ...propsParts(doc.meta),
          "xl/workbook.xml": workbookXml(
            worksheets.map((ws, index) => ({
              name: sheetNames[index] ?? ws.name,
              visibility: ws.visibility,
            })),
            recalculate,
          ),
          "xl/_rels/workbook.xml.rels": workbookRelsXml(
            worksheets.length,
            withThreads.some(Boolean),
          ),
          "xl/sharedStrings.xml": sharedStringsXml(sharedStrings),
          "xl/styles.xml": XML_DECL + styles.xml(NS_MAIN),
          ...Object.fromEntries([
            ...comments.success.flatMap((part, index) =>
              Option.match(part, {
                onNone: () => [],
                onSome: ({ comments: xml, vml, threaded }) => [
                  [`xl/comments${commentPart[index]}.xml`, XML_DECL + xml] as const,
                  [`xl/drawings/vmlDrawing${commentPart[index]}.vml`, vml] as const,
                  ...Array.fromOption(threaded).map(
                    (text) =>
                      [
                        `xl/threadedComments/threadedComment${threadedPart[index]}.xml`,
                        XML_DECL + text,
                      ] as const,
                  ),
                ],
              }),
            ),
            ...(withThreads.some(Boolean)
              ? [["xl/persons/person.xml", XML_DECL + personsXml(people)] as const]
              : []),
            ...sheetXmls.flatMap((part, index) => {
              const sheet = [`xl/worksheets/sheet${index + 1}.xml`, part.xml] as const;
              return Array.isReadonlyArrayEmpty(part.rels)
                ? [sheet]
                : [
                    sheet,
                    [
                      `xl/worksheets/_rels/sheet${index + 1}.xml.rels`,
                      sheetRelsXml(part.rels),
                    ] as const,
                  ];
            }),
          ]),
        };

        return [
          bytes(zipOf(files, level)),
          [...notes, ...styles.diagnostics, ...metadataDiagnostics("xlsx", doc.meta)],
          partial,
        ] as const;
      },
      catch: (cause) =>
        new DocumentWriteError({
          format: "xlsx",
          reason: `Failed to generate xlsx package: ${String(cause)}`,
          cause,
        }),
    }).pipe(
      Effect.flatMap(([content, notes, partial]) =>
        Array.isReadonlyArrayNonEmpty(partial)
          ? Effect.fail(
              new DocumentWriteError({
                format: "xlsx",
                reason: `${partial.join(", ")} link only part of their text, which SpreadsheetML can't hold: narrow the document to the Xlsx profile first, which widens each link over its cell`,
              }),
            )
          : Effect.as(logDiagnostics(notes), content),
      ),
    );
  };

  return makeWriter("xlsx", Xlsx, write);
};

/** An XLSX writer, as a service: a program that depends on it can have one provided. */
export class XlsxWriter extends Context.Service<XlsxWriter, Writer<XlsxFeature>>()(
  "@thomasfosterau/effect-document/XlsxWriter",
) {
  /** The XLSX writer with its default options. */
  static readonly layer = Layer.sync(XlsxWriter, () => makeXlsxWriter());

  /** An XLSX writer with `options`. */
  static readonly layerWith = (options: XlsxWriterOptions): Layer.Layer<XlsxWriter> =>
    Layer.sync(XlsxWriter, () => makeXlsxWriter(options));
}
