/**
 * effect-document: numbers (read-only, experimental)
 *
 * Reads the tables of Apple Numbers (.numbers) spreadsheets, sheets in the
 * order of the `TN.DocumentArchive`'s list. A Numbers sheet is a canvas that
 * can hold several tables, so each table becomes a worksheet.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import { document, Worksheet } from "../schema/index.ts";
import { defineProfile, type Doc, type FeaturesOf, trustAs } from "../profile/index.ts";
import {
  type Content,
  type Format,
  logDiagnostic,
  type DocumentParseError,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { BODY_TYPES, makeBodyReader } from "./body.ts";
import { withLocation } from "./errors.ts";
import { decodeUtf8, getBytes, parseMessage } from "./protobuf.ts";
import {
  attempt,
  IworkReaderOptions,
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
  reportTableLosses,
  TABLE_TYPES,
} from "./tables.ts";
import { isVarint } from "./varint.ts";
import { checked, setting, settingOr } from "../io/settings.ts";
import { makeRowReader } from "./rows.ts";

export { IworkReaderOptions } from "./read.ts";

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
  "cell.formula",
  "cell.richText",
  "cell.style",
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

/** Options of the Numbers reader. */
export const NumbersReaderOptions = Schema.Struct({
  ...IworkReaderOptions.fields,
  /**
   * Whether cells keep their number formats, as styles (`true` by default).
   * Without them most cells are plain values, which take less memory.
   */
  cellStyles: setting(Schema.Boolean),
});
export type NumbersReaderOptions = typeof NumbersReaderOptions.Type;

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
  globalThis.Array.from(objects.values()).flatMap((iworkObject) =>
    iworkObject.messages.flatMap((message) =>
      message.type === type
        ? [{ id: iworkObject.identifier, fields: parseMessage(message.payload) }]
        : [],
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
  const rank = new Map(order.map((id, index) => [id, index]));
  return Array.sort(
    sheets.map((sheet, index) => ({ sheet, key: rank.get(sheet.id) ?? order.length + index })),
    Order.mapInput(Order.Number, (state: { readonly key: number }) => state.key),
  ).map(({ sheet }) => sheet);
};

/**
 * Create a Numbers Reader. Each table is a worksheet, named after its sheet,
 * or `Sheet::Table` when the sheet holds several; a sheet without tables is an
 * empty worksheet. A component or table that fails to decode fails the read
 * unless `lenient`.
 */
export const makeNumbersReader = (given: NumbersReaderOptions = {}): Reader<NumbersFeature> => {
  const options = checked(NumbersReaderOptions, given);
  /** What `decode` makes of table `id`; `fallback` when the table is malformed, and `lenient`. */
  const decodeTable = <A>(
    id: bigint,
    decode: () => A,
    fallback: A,
  ): Effect.Effect<A, DocumentParseError> => {
    const table = attempt(decode);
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
          fallback,
        )
      : Effect.fail(toParseError("numbers", failure));
  };

  const read = (input: Content): Effect.Effect<Doc<NumbersFeature>, DocumentParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("numbers", input, options);
      yield* reportFormatVersion("numbers", bundle);
      const objects = yield* loadObjects("numbers", bundle, options, WANTED);
      const losses = noLosses();
      const tableOf = makeTableReader(objects, losses, settingOr(options.cellStyles, true));
      const body = makeBodyReader({ objects, readTable: Option.none, images: new Map() });
      // every table is read before any is made a worksheet: formulas name the others
      const sheets = yield* Effect.forEach(
        sheetsOf(objects),
        (sheet, index) =>
          Effect.gen(function* () {
            const tables = (yield* Effect.forEach(
              sheet.drawables,
              (id) =>
                Effect.map(
                  decodeTable(id, () => tableOf(id), Option.some(EMPTY_TABLE)),
                  Option.map((table) => ({ id, table })),
                ),
              { concurrency: 1 },
            )).flatMap(Option.toArray);

            const name = Option.getOrElse(sheet.name, () => `Sheet${index + 1}`);
            const found = Array.isReadonlyArrayEmpty(tables)
              ? [{ id: sheet.id, table: EMPTY_TABLE }]
              : tables;
            return {
              skipped: sheet.drawables.length - tables.length,
              tables: found.map(({ id, table }) => ({
                id,
                table,
                name: found.length > 1 ? `${name}::${table.name}` : name,
                visibility: sheet.hidden ? Option.some("hidden" as const) : Option.none(),
              })),
            };
          }),
        { concurrency: 1 },
      );
      const tables = sheets.flatMap((sheet) => sheet.tables);
      const rowsOf = makeRowReader(tables, body.cellText, losses);
      const blocks = yield* Effect.forEach(
        tables,
        ({ id, table, name, visibility }) =>
          Effect.map(
            decodeTable(id, () => rowsOf(table), []),
            (rows) =>
              new Worksheet({
                name,
                columns: table.layout.columns,
                rows,
                merges: table.merges,
                visibility,
              }),
          ),
        { concurrency: 1 },
      );
      yield* reportTableLosses("numbers", losses);
      const skipped = sheets.reduce((total, sheet) => total + sheet.skipped, body.skipped());
      if (skipped > 0)
        yield* logDiagnostic({
          format: "numbers",
          stage: "read",
          code: "numbers.drawablesSkipped",
          severity: "dropped-content",
          path: [],
          detail: `${skipped} chart(s), image(s), shape(s) or text box(es) not read`,
        });

      return trustAs<NumbersFeature>(
        document(
          Array.isReadonlyArrayEmpty(blocks)
            ? [new Worksheet({ name: "Sheet1", columns: [], rows: [], merges: [] })]
            : blocks,
        ),
      );
    });
  return makeReader({ format: "numbers", profile: Numbers, read, readStream: Option.none() });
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

/** A Numbers reader, as a service: a program that depends on it can have one provided. */
export class NumbersReader extends Context.Service<NumbersReader, Reader<NumbersFeature>>()(
  "@thomasfosterau/effect-document/NumbersReader",
) {
  /** The Numbers reader with its default options. */
  static readonly layer = Layer.sync(NumbersReader, () => makeNumbersReader());

  /** A Numbers reader with `options`. */
  static readonly layerWith = (options: NumbersReaderOptions): Layer.Layer<NumbersReader> =>
    Layer.sync(NumbersReader, () => makeNumbersReader(options));
}
