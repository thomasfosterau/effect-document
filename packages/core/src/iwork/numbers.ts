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
import * as Result from "effect/Result";
import * as Struct from "effect/Struct";
import {
  type Content,
  defineProfile,
  type Doc,
  document,
  type FeaturesOf,
  type Format,
  logDiagnostic,
  type LossSeverity,
  makeReaderTag,
  type ParseError,
  type Reader,
  trustAs,
  Worksheet,
} from "../index.ts";
import { isIworkError, withLocation } from "./errors.ts";
import { decodeUtf8, getBytes, parseMessage } from "./protobuf.ts";
import {
  eachComponent,
  type IworkReaderOptions,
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
  TN_SHEET_NAME_FIELD,
} from "./registry.ts";
import { referencesAt } from "./resolver.ts";
import {
  makeTableReader,
  noLosses,
  type NumbersTable,
  type Objects,
  TABLE_TYPES,
  type TableLosses,
} from "./tables.ts";
import { settingOr } from "../io/settings.ts";

export type { IworkReaderOptions } from "./read.ts";

/** The features the Numbers profile allows, as a list. */
export const numbersFeatures = [
  "sheet.worksheet",
  "sheet.multiple",
  "sheet.merges",
  "cell.text",
  "cell.number",
  "cell.boolean",
  "cell.date",
  "cell.error",
  "cell.blank",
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
}

/** The message types the reader keeps. */
const WANTED: ReadonlySet<number> = new Set([
  TN_DOCUMENT_ARCHIVE,
  TN_SHEET_ARCHIVE,
  ...TABLE_TYPES,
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

/** How a loss count is reported. */
const LOSSES = {
  formulas: ["numbers.formulasFlattened", "converted", "formula(s) read as their last result"],
  durations: ["numbers.durationsConverted", "converted", "duration(s) read as a number of days"],
  richText: [
    "numbers.richTextFlattened",
    "dropped-formatting",
    "rich text cell(s) read as plain text",
  ],
  comments: ["numbers.commentsSkipped", "dropped-content", "cell comment(s) not read"],
  unknownCells: [
    "numbers.cellsSkipped",
    "dropped-content",
    "cell(s) of an unknown kind left empty",
  ],
  oldTables: [
    "numbers.tablesSkipped",
    "dropped-content",
    "table(s) saved by Numbers before version 5 left empty",
  ],
  drawables: [
    "numbers.drawablesSkipped",
    "dropped-content",
    "chart(s), image(s), shape(s) or text box(es) not read",
  ],
} as const satisfies Record<
  keyof TableLosses | "drawables",
  readonly [code: string, severity: LossSeverity, detail: string]
>;

/** Report what was read but left out, a diagnostic for each kind. */
const reportLosses = (losses: TableLosses & { readonly drawables: number }) =>
  Effect.forEach(
    Struct.keys(LOSSES).filter((kind) => losses[kind] > 0),
    (kind) => {
      const [code, severity, detail] = LOSSES[kind];
      return logDiagnostic({
        format: "numbers",
        stage: "read",
        code,
        severity,
        path: [],
        detail: `${losses[kind]} ${detail}`,
      });
    },
    { concurrency: 1, discard: true },
  );

/**
 * Create a Numbers Reader. Each table is a worksheet, named after its sheet,
 * or `Sheet::Table` when the sheet holds several; a sheet without tables is an
 * empty worksheet. A component or table that fails to decode fails the read
 * unless `lenient`.
 */
export const makeNumbersReader = (options: IworkReaderOptions = {}): Reader<NumbersFeature> => {
  /** Table `id`, or none when it isn't a table (or is malformed, and `lenient`). */
  const tableAt = (readTable: ReturnType<typeof makeTableReader>, id: bigint) => {
    const table = Result.try({ try: () => readTable(id), catch: (e) => e });
    if (Result.isSuccess(table)) return Effect.succeed(table.success);
    // only codec failures are expected here; anything else is a bug (a defect)
    if (!isIworkError(table.failure)) throw table.failure;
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
          Option.some<NumbersTable>({ name: "", rows: [], merges: [] }),
        )
      : Effect.fail(toParseError("numbers", failure));
  };

  const read = (input: Content): Effect.Effect<Doc<NumbersFeature>, ParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("numbers", input, options);
      yield* reportFormatVersion("numbers", bundle);
      const decoded = yield* eachComponent(
        "numbers",
        bundle,
        Object.keys(bundle.components),
        options,
        (obj) => (obj.messages.some((m) => WANTED.has(m.type)) ? [obj] : []),
      );
      const objects: Objects = new Map(
        decoded.flatMap(({ items }) => items.map((o) => [o.identifier, o] as const)),
      );
      const losses = noLosses();
      const readTable = makeTableReader(objects, losses);
      const sheets = sheetsOf(objects);
      const worksheets = yield* Effect.forEach(
        sheets,
        (sheet, i) =>
          Effect.gen(function* () {
            const tables = (yield* Effect.forEach(sheet.drawables, (id) => tableAt(readTable, id), {
              concurrency: 1,
            })).flatMap(Option.toArray);
            const name = Option.getOrElse(sheet.name, () => `Sheet${i + 1}`);
            const found = Arr.isReadonlyArrayEmpty(tables)
              ? [{ name: "", rows: [], merges: [] }]
              : tables;
            return {
              drawables: sheet.drawables.length - tables.length,
              worksheets: found.map(
                (table) =>
                  new Worksheet({
                    name: found.length > 1 ? `${name}::${table.name}` : name,
                    columns: [],
                    rows: table.rows,
                    merges: table.merges,
                  }),
              ),
            };
          }),
        { concurrency: 1 },
      );
      yield* reportLosses({
        ...losses,
        drawables: worksheets.reduce((n, sheet) => n + sheet.drawables, 0),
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
