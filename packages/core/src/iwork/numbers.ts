/**
 * effect-document: numbers (read-only, experimental)
 *
 * Reads the tables of Apple Numbers (.numbers) spreadsheets, sheets in the
 * order of the `TN.DocumentArchive`'s list. A Numbers sheet is a canvas that
 * can hold several tables, so each table becomes a worksheet.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import {
  CellRichText,
  type Content,
  defineProfile,
  type Doc,
  document,
  type FeaturesOf,
  type Format,
  type Inline,
  logDiagnostic,
  makeReaderTag,
  type ParseError,
  type Reader,
  SheetRow,
  trustAs,
  Worksheet,
} from "../index.ts";
import { BODY_TYPES, type BodyReader, makeBodyReader } from "./body.ts";
import { withLocation } from "./errors.ts";
import { decodeUtf8, getBytes, parseMessage } from "./protobuf.ts";
import {
  attempt,
  type IworkReaderOptions,
  loadObjects,
  openInput,
  reportFormatVersion,
  toParseError,
} from "./read.ts";
import { sniffNumbers } from "./sniff.ts";

export { sniffNumbers } from "./sniff.ts";
import {
  TN_DOCUMENT_ARCHIVE,
  TN_DOCUMENT_SHEETS_FIELD,
  TN_SHEET_ARCHIVE,
  TN_SHEET_DRAWABLES_FIELD,
  TN_SHEET_HIDDEN_FIELD,
  TN_SHEET_NAME_FIELD,
} from "./registry.ts";
import { referencesAt } from "./resolver.ts";
import type { Objects } from "./objects.ts";
import {
  EMPTY_TABLE,
  makeTableReader,
  noLosses,
  type NumbersTable,
  reportTableLosses,
  type TableLosses,
  TABLE_TYPES,
} from "./tables.ts";
import { isVarint } from "./varint.ts";
import { settingOr } from "../io/settings.ts";

export type { IworkReaderOptions } from "./read.ts";

/** The features the Numbers profile allows, as a list. */
export const numbersFeatures = [
  "sheet.worksheet",
  "sheet.multiple",
  "sheet.merges",
  "sheet.columns",
  "sheet.hidden",
  "cell.text",
  "cell.number",
  "cell.boolean",
  "cell.date",
  "cell.error",
  "cell.blank",
  "cell.richText",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.emph",
  "inline.strong",
  "inline.underline",
  "inline.strikeout",
  "inline.superscript",
  "inline.subscript",
  "inline.smallCaps",
  "inline.link",
] as const;

/** The Numbers (read) profile. */
export const Numbers = defineProfile("numbers", numbersFeatures);
/** The features the Numbers profile allows, as a type: the phantom of its documents. */
export type NumbersFeature = FeaturesOf<typeof Numbers>;

/** A sheet: its name and the objects on it. */
interface Sheet {
  readonly id: bigint;
  readonly name: Option.Option<string>;
  readonly drawables: ReadonlyArray<bigint>;
  readonly hidden: boolean;
}

/** The message types the reader keeps. */
const WANTED: ReadonlySet<number> = new Set([
  TN_DOCUMENT_ARCHIVE,
  TN_SHEET_ARCHIVE,
  ...TABLE_TYPES,
  ...BODY_TYPES,
]);

/** The fields of every kept message of `type`, with its object's identifier. */
const messagesOf = (objects: Objects, type: number) =>
  Array.from(objects.values()).flatMap((o) =>
    o.messages.flatMap((m) =>
      m.type === type ? [{ id: o.identifier, fields: parseMessage(m.payload) }] : [],
    ),
  );

/**
 * The sheets in the document's order. A sheet the document doesn't list keeps
 * its place after the listed ones, in component order.
 */
const sheetsOf = (objects: Objects): ReadonlyArray<Sheet> => {
  const sheets = messagesOf(objects, TN_SHEET_ARCHIVE).map(({ id, fields }): Sheet => {
    return {
      id,
      name: Option.map(getBytes(fields, TN_SHEET_NAME_FIELD), decodeUtf8),
      drawables: referencesAt(fields, TN_SHEET_DRAWABLES_FIELD),
      hidden: isVarint(fields, TN_SHEET_HIDDEN_FIELD, 1),
    };
  });
  const order = messagesOf(objects, TN_DOCUMENT_ARCHIVE).flatMap(({ fields }) =>
    referencesAt(fields, TN_DOCUMENT_SHEETS_FIELD),
  );
  const rank = new Map(order.map((id, i) => [id, i]));
  return Arr.sort(
    sheets.map((sheet, i) => ({ sheet, key: rank.get(sheet.id) ?? order.length + i })),
    Order.mapInput(Order.Number, (s: { readonly key: number }) => s.key),
  ).map(({ sheet }) => sheet);
};

/** Whether text is worth a rich text cell: it has more than characters and line breaks. */
const isRich = (runs: ReadonlyArray<Inline>): boolean =>
  runs.some((run) => !Predicate.isTagged(run, "Str") && !Predicate.isTagged(run, "SoftBreak"));

/** A table's rows with their heights, hidden rows and rich text. */
const sheetRows = (
  table: NumbersTable,
  cellText: BodyReader["cellText"],
  losses: TableLosses,
): ReadonlyArray<SheetRow> => {
  const richRows = new Set(
    Array.from(table.richText.keys(), (position) => Number.parseInt(position, 10)),
  );
  const richCell = (row: number, col: number): Option.Option<CellRichText> => {
    const storage = Option.fromUndefinedOr(table.richText.get(`${row}:${col}`));
    const text = Option.map(storage, cellText);
    if (Option.exists(text, (t) => t.labelled)) losses.richText++;
    return Option.map(
      Option.filter(text, (t) => isRich(t.runs)),
      ({ runs }) => new CellRichText({ runs }),
    );
  };
  const rows = new Map(table.rows.map((row) => [row.index, row]));
  const changed = new Set([...table.layout.rows.keys(), ...richRows]);
  for (const index of changed) {
    const cells = rows.get(index)?.cells ?? [];
    const line = table.layout.rows.get(index);
    rows.set(
      index,
      new SheetRow({
        index,
        cells: richRows.has(index)
          ? Array.from(cells, (c, col) => Option.getOrElse(richCell(index, col), () => c))
          : cells,
        height: line?.size ?? Option.none(),
        hidden: line?.hidden === true ? Option.some(true) : Option.none(),
      }),
    );
  }
  return Arr.sort(
    Array.from(rows.values()),
    Order.mapInput(Order.Number, (row: SheetRow) => row.index),
  );
};

/**
 * Create a Numbers Reader. Each table is a worksheet, named after its sheet,
 * or `Sheet::Table` when the sheet holds several; a sheet without tables is an
 * empty worksheet. A component or table that fails to decode fails the read
 * unless `lenient`.
 */
export const makeNumbersReader = (options: IworkReaderOptions = {}): Reader<NumbersFeature> => {
  /** Table `id`, or none when it isn't a table (or is malformed, and `lenient`). */
  const tableAt = (readTable: (id: bigint) => Option.Option<NumbersTable>, id: bigint) => {
    const table = attempt(() => readTable(id));
    if (Result.isSuccess(table)) return Effect.succeed(table.success);
    const failure = withLocation(table.failure, { objectId: Option.some(id) });
    return settingOr(options.lenient, false)
      ? Effect.as(
          logDiagnostic({
            format: "numbers",
            stage: "read",
            code: "numbers.tableMalformed",
            severity: "dropped-content",
            path: [],
            detail: `leaving out a table, which failed to decode: ${failure.message}`,
          }),
          Option.some(EMPTY_TABLE),
        )
      : Effect.fail(toParseError("numbers", failure));
  };

  const read = (input: Content): Effect.Effect<Doc<NumbersFeature>, ParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("numbers", input, options);
      yield* reportFormatVersion("numbers", bundle);
      const objects = yield* loadObjects("numbers", bundle, options, WANTED);
      const losses = noLosses();
      const tableOf = makeTableReader(objects, losses);
      const body = makeBodyReader({ objects, readTable: Option.none, images: new Map() });
      const readTable = (id: bigint) =>
        Option.map(tableOf(id), (table) => ({
          ...table,
          rows: sheetRows(table, body.cellText, losses),
        }));
      const sheets = sheetsOf(objects);
      const worksheets = yield* Effect.forEach(
        sheets,
        (sheet, i) =>
          Effect.gen(function* () {
            const tables = (yield* Effect.forEach(sheet.drawables, (id) => tableAt(readTable, id), {
              concurrency: 1,
            })).flatMap(Option.toArray);
            const name = Option.getOrElse(sheet.name, () => `Sheet${i + 1}`);
            const found = Arr.isReadonlyArrayEmpty(tables) ? [EMPTY_TABLE] : tables;
            return {
              drawables: sheet.drawables.length - tables.length,
              worksheets: found.map(
                (table) =>
                  new Worksheet({
                    name: found.length > 1 ? `${name}::${table.name}` : name,
                    columns: table.layout.columns,
                    rows: table.rows,
                    merges: table.merges,
                    visibility: sheet.hidden ? Option.some("hidden") : Option.none(),
                  }),
              ),
            };
          }),
        { concurrency: 1 },
      );
      yield* reportTableLosses("numbers", losses);
      const skipped = worksheets.reduce((n, sheet) => n + sheet.drawables, body.skipped());
      if (skipped > 0)
        yield* logDiagnostic({
          format: "numbers",
          stage: "read",
          code: "numbers.drawablesSkipped",
          severity: "dropped-content",
          path: [],
          detail: `${skipped} chart(s), image(s), shape(s) or text box(es) not read`,
        });
      const blocks = worksheets.flatMap((sheet) => sheet.worksheets);
      return trustAs<NumbersFeature>(
        document(
          Arr.isReadonlyArrayEmpty(blocks)
            ? [new Worksheet({ name: "Sheet1", columns: [], rows: [], merges: [] })]
            : blocks,
        ),
      );
    });
  return { format: "numbers", profile: Numbers, read, readStream: Option.none() };
};

/** The Numbers profile (alias of {@link Numbers}). */
export const profile = Numbers;

/** The Numbers format bundle (read-only) for use with `convert`. */
export const format: Format<NumbersFeature> = {
  id: "numbers",
  sniff: Option.some(sniffNumbers),
  extensions: ["numbers"],
  mimeTypes: ["application/vnd.apple.numbers"],
  readProfile: Numbers,
  writeProfile: Numbers,
  reader: Option.some(makeNumbersReader()),
  writer: Option.none(),
};

/** The Context tag for the Numbers reader, so a program can depend on a Numbers reader and have one provided. */
export const NumbersReaderTag = makeReaderTag<NumbersFeature>("numbers");
/** A Layer providing the default Numbers reader for {@link NumbersReaderTag}. */
export const NumbersReaderLive = Layer.succeed(NumbersReaderTag, makeNumbersReader());
