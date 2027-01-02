/**
 * The CSV Writer: a CSV-profile document -> CSV text.
 *
 * The input type (`Doc<CsvFeature>`) already guarantees a single worksheet of
 * representable cells. The writer fails only when the options forbid quoting
 * and a field cannot be written without it.
 *
 * Rows end with the dialect's `linebreak`, which is LF in `StandardDialect`.
 * Use `Rfc4180Dialect` for the CRLF line endings RFC 4180 specifies.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  type RowCell,
  type SheetCell,
  cellToText,
  DEFAULT_MAX_DENSE_CELLS,
  denseSize,
  type SheetRow,
  rowCellsOf,
  rowIndexes,
  sheetExtent,
  type Worksheet,
} from "../schema/index.ts";
import { type Doc, type FeaturesOf } from "../profile/index.ts";
import { type Content, makeWriter, text, DocumentWriteError, type Writer } from "../io/index.ts";
import { Csv } from "../profile/profiles.ts";
import { checked, limitSetting, optionOf, setting, settingOr } from "../io/settings.ts";
import { StandardDialect, CsvDialect } from "./dialect.ts";

type CsvFeature = FeaturesOf<typeof Csv>;

/**
 * When to quote fields, after Python's `csv.QUOTE_*`:
 * - `minimal`: only fields that need it (the default).
 * - `all`: every field.
 * - `nonNumeric`: every field except number cells.
 * - `none`: never. Writing fails if a field cannot be read back without quotes.
 */
export const CsvQuoting = Schema.Literals(["minimal", "all", "nonNumeric", "none"]);
export type CsvQuoting = typeof CsvQuoting.Type;

const isNumberFormatter = (value: unknown): value is (value: number) => string =>
  Predicate.isFunction(value);

/** Options for the CSV writer. */
export const CsvWriterOptions = Schema.Struct({
  /** The CSV dialect to render with (defaults to StandardDialect). */
  dialect: setting(CsvDialect),
  /** When to quote fields (defaults to `minimal`). */
  quoting: setting(CsvQuoting),
  /** Render number cells (defaults to {@link formatCsvNumber}). */
  formatNumber: setting(Schema.declare(isNumberFormatter)),
  /**
   * Escape a wrapper inside a quoted field with this character instead of
   * doubling it, as Python's `escapechar` with `doublequote=False` does:
   * `"say \"hi\""`. Unset (the default), the wrapper is doubled as RFC 4180
   * specifies.
   *
   * It fails closed: a field that holds the escape character itself fails
   * the write, since readers disagree on what it means there, and
   * `quoting: "none"` still fails on a field that needs quotes rather than
   * escaping its separators or line breaks (which a reader without the
   * escape character would split into new fields or rows). It must be one
   * character other than the separator, the wrapper or a line break; anything
   * else fails the write. The CSV reader has no escape-character option yet.
   */
  escapeChar: setting(Schema.String),
  /**
   * Quote fields that start with this marker, so a reader with the same
   * `lineCommentMarker` doesn't skip their row as a comment.
   */
  lineCommentMarker: setting(Schema.String),
  /**
   * Guard against CSV (formula) injection: prefix `'` to non-number fields that
   * start with `=`, `+`, `-`, `@`, a tab or a CR, and quote them. Spreadsheet
   * apps run such fields as formulas when the file is opened (for example
   * `=HYPERLINK(...)`), so this is on by default for data that people will open
   * in Excel, Numbers or Google Sheets. It changes the values, so set
   * `Option.some(false)` for files that programs read back verbatim, such as
   * raw round-tripping.
   */
  escapeFormulae: setting(Schema.Boolean),
  /** Start the output with a byte order mark, which Excel needs to detect UTF-8. */
  bom: setting(Schema.Boolean),
  /** A header row to write before the worksheet's rows. */
  headers: setting(Schema.Array(Schema.String)),
  /**
   * Pad short rows with empty fields. A table is padded to its widest row; a
   * stream to the header row, or to its first row without headers.
   */
  padRows: setting(Schema.Boolean),
  /**
   * The most fields (counting one per line) a worksheet may expand to. A
   * worksheet is sparse and CSV is not: every gap between cells is written as
   * an empty field and every row the sheet does not hold as an empty line, so
   * one cell far out is a huge file. Past this the write fails with a
   * DocumentWriteError before rendering anything; a streamed row fails past it on its
   * own. Defaults to {@link DEFAULT_MAX_FIELDS}.
   */
  maxFields: limitSetting,
});
export type CsvWriterOptions = typeof CsvWriterOptions.Type;

/** {@link CsvWriterOptions} with every default filled in, resolved once per writer. */
interface WriterSettings {
  readonly dialect: CsvDialect;
  readonly quoting: CsvQuoting;
  readonly formatNumber: (value: number) => string;
  readonly escapeChar: Option.Option<string>;
  /** The comment marker; an empty one is none. */
  readonly lineCommentMarker: Option.Option<string>;
  readonly escapeFormulae: boolean;
  readonly bom: boolean;
  readonly headers: Option.Option<ReadonlyArray<string>>;
  readonly padRows: boolean;
  readonly maxFields: number;
}

/** The default {@link CsvWriterOptions.maxFields}: core's dense-grid budget, five million. */
export const DEFAULT_MAX_FIELDS = DEFAULT_MAX_DENSE_CELLS;

// ============================================================================
// Field rendering
// ============================================================================

/**
 * Render a number as its shortest round-trip decimal, never in exponent form:
 * `1e21` renders as `1000000000000000000000`. `NaN` and the infinities render
 * as `String` does (`NaN`, `Infinity`, `-Infinity`), as pandas writes them;
 * they read back as text.
 */
export const formatCsvNumber = (value: number): string => {
  const stringText = String(value);
  const found = stringText.indexOf("e");
  if (found === -1) return stringText;
  const sign = value < 0 ? "-" : "";
  const [int = "", frac = ""] = stringText.slice(sign.length, found).split(".");
  const digits = int + frac;
  // where the decimal point falls within `digits`
  const point = int.length + Number(stringText.slice(found + 1));
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
};

/** Resolve writer options to {@link WriterSettings}. */
const writerSettings = (options: CsvWriterOptions): WriterSettings => ({
  dialect: settingOr(options.dialect, StandardDialect),
  quoting: settingOr(options.quoting, "minimal"),
  formatNumber: settingOr(options.formatNumber, formatCsvNumber),
  escapeChar: optionOf(options.escapeChar),
  lineCommentMarker: Option.filter(
    optionOf(options.lineCommentMarker),
    (message) => message !== "",
  ),
  escapeFormulae: settingOr(options.escapeFormulae, true),
  bom: settingOr(options.bom, false),
  headers: optionOf(options.headers),
  padRows: settingOr(options.padRows, false),
  maxFields: settingOr(options.maxFields, DEFAULT_MAX_FIELDS),
});

/** Whether a character code is one `\s` matches in a regular expression. */
const isSpace = (code: number): boolean =>
  code === 32 ||
  (code >= 9 && code <= 13) ||
  (code >= 0xa0 &&
    (code === 0xa0 ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000 ||
      code === 0xfeff));

/** Whether a field starts or ends with whitespace (`/^\s|\s$/`), which a trimming reader drops. */
const hasEdgeSpace = (value: string): boolean =>
  value !== "" && (isSpace(value.charCodeAt(0)) || isSpace(value.charCodeAt(value.length - 1)));

/** Whether a field starts as a formula does (`=`, `+`, `-`, `@`, a tab or a CR). */
const startsFormula = (value: string): boolean => {
  const code = value.charCodeAt(0);
  return code === 61 || code === 43 || code === 45 || code === 64 || code === 9 || code === 13;
};

/** Fields that can't be read back at all without quotes. */
const breaksSyntax = (value: string, dialect: CsvDialect): boolean =>
  value.includes(dialect.separator) ||
  (dialect.wrapper !== "" && value.includes(dialect.wrapper)) ||
  value.includes("\n") ||
  value.includes("\r");

const escapeRegExp = (state: string): string => state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * {@link breaksSyntax} as one test, for a whole write: a single native scan
 * of each field rather than four. An empty separator is in every field.
 */
const syntaxTest = (dialect: CsvDialect): ((value: string) => boolean) => {
  if (dialect.separator === "") return () => true;
  const pattern = new RegExp(
    [dialect.separator, dialect.wrapper, "\n", "\r"]
      .filter((state) => state !== "")
      .map(escapeRegExp)
      .join("|"),
  );
  return (value) => pattern.test(value);
};

/** Fields that read back changed without quotes, by a reader that trims or skips comments. */
const changesMeaning = (value: string, options: WriterSettings): boolean =>
  hasEdgeSpace(value) ||
  (Option.isSome(options.lineCommentMarker) && value.startsWith(options.lineCommentMarker.value));

/**
 * A field quoted, each wrapper in it doubled. Most quoted fields hold no
 * wrapper (they hold a separator or a line break), so a native search skips
 * the doubling for them; one that does is joined from the slices between its
 * wrappers, about twice as fast as `replaceAll` (bench/csv.bench.ts, every
 * field quoted).
 */
const wrapField = (value: string, dialect: CsvDialect): string => {
  const { wrapper, doubleWrapper } = dialect;
  let at = wrapper === "" ? -1 : value.indexOf(wrapper);
  if (at === -1) return wrapper + value + wrapper;
  let out = wrapper;
  let from = 0;
  // oxlint-disable-next-line effect/imperative-loops -- one native search per wrapper in the field
  while (at !== -1) {
    out += value.slice(from, at) + doubleWrapper;
    from = at + wrapper.length;
    at = value.indexOf(wrapper, from);
  }
  return out + value.slice(from) + wrapper;
};

/**
 * Quote a field, escaping the wrapper with `escape` if set, else doubling it.
 * The field never holds `escape` itself (`renderRow` rejects that).
 */
const quoteField = (value: string, dialect: CsvDialect, escape: Option.Option<string>): string =>
  Option.match(escape, {
    onNone: () => wrapField(value, dialect),
    onSome: (entry) =>
      dialect.wrapper +
      value.replaceAll(dialect.wrapper, entry + dialect.wrapper) +
      dialect.wrapper,
  });

/** Why `escapeChar` can't be used with this dialect, if it can't. */
const badEscape = (escape: string, dialect: CsvDialect): Option.Option<string> =>
  globalThis.Array.from(escape).length !== 1
    ? Option.some("must be exactly one character")
    : escape === dialect.separator ||
        escape === dialect.wrapper ||
        escape === "\n" ||
        escape === "\r"
      ? Option.some("must differ from the separator, the wrapper and line breaks")
      : Option.none();

/** Render a single field, quoting it if necessary (as the `minimal` mode does). */
export const renderField = (value: string, dialect: CsvDialect): string =>
  breaksSyntax(value, dialect) || hasEdgeSpace(value) ? wrapField(value, dialect) : value;

const unquotable = (row: number, reason: string): DocumentWriteError =>
  new DocumentWriteError({
    format: "csv",
    reason: `Row ${row} ${reason} and cannot be written without quoting`,
  });

/**
 * Everything that shapes how a field is rendered, resolved once per write
 * rather than once per field.
 */
interface RowContext {
  readonly dialect: CsvDialect;
  /** {@link breaksSyntax} for `dialect`. */
  readonly breaks: (value: string) => boolean;
  /**
   * The plain options: `minimal` quoting, no escape character, no formula
   * escaping and no comment marker, under which a field can never fail and
   * its quoting depends on its text alone (the fast path of `renderSheetRow`).
   */
  readonly plain: boolean;
  readonly options: WriterSettings;
}

const rowContext = (options: WriterSettings): RowContext => ({
  dialect: options.dialect,
  breaks: syntaxTest(options.dialect),
  options,
  plain:
    options.quoting === "minimal" &&
    Option.isNone(options.escapeChar) &&
    !options.escapeFormulae &&
    Option.isNone(options.lineCommentMarker),
});

/**
 * A field under the `minimal` quoting the plain options use: quoted only if
 * it would not read back without (see {@link renderOneField}, which agrees
 * for those options).
 */
const minimalField = (value: string, ctx: RowContext): string =>
  ctx.breaks(value) || hasEdgeSpace(value) ? wrapField(value, ctx.dialect) : value;

/** Whether a field must be quoted under a quoting mode other than `none`. */
const needsQuotes = (
  value: string,
  numeric: boolean,
  formula: boolean,
  { breaks, options }: RowContext,
): boolean =>
  options.quoting === "all" ||
  (options.quoting === "nonNumeric" && !numeric) ||
  formula ||
  breaks(value) ||
  changesMeaning(value, options);

/**
 * Render one field of row `index`, or the error that stops the row. A plain
 * string or a `DocumentWriteError`, so the common case allocates nothing but the
 * field.
 */
const renderOneField = (
  raw: string,
  numeric: boolean,
  index: number,
  ctx: RowContext,
): string | DocumentWriteError => {
  const { dialect, options, breaks } = ctx;
  const { escapeChar } = options;
  const formula = options.escapeFormulae && !numeric && startsFormula(raw);
  const value = formula ? `'${raw}` : raw;
  if (Option.isSome(escapeChar) && value.includes(escapeChar.value))
    return new DocumentWriteError({
      format: "csv",
      reason: `Row ${index} has a field holding the escape character, which cannot be written unambiguously`,
    });
  if (options.quoting === "none")
    return breaks(value) ? unquotable(index, "has a field that needs quotes") : value;
  return needsQuotes(value, numeric, formula, ctx) ? quoteField(value, dialect, escapeChar) : value;
};

/** A row of exactly one empty field, which unquoted would be an empty line readers skip. */
const loneEmptyField = (index: number, ctx: RowContext): string | DocumentWriteError =>
  ctx.options.quoting === "none"
    ? unquotable(index, "is a single empty field")
    : wrapField("", ctx.dialect);

/**
 * Render row `index` from header strings, without its line break, padded
 * with empty fields to `width`.
 */
const renderTextRow = (
  values: ReadonlyArray<string>,
  index: number,
  width: number,
  ctx: RowContext,
): string | DocumentWriteError => {
  const largest = Math.max(values.length, width);
  if (largest === 1 && (values[0] ?? "") === "") return loneEmptyField(index, ctx);
  let line = "";
  // oxlint-disable-next-line effect/imperative-loops -- once per field written, as in `renderSheetRow`
  for (let col = 0; col < largest; col++) {
    const field = renderOneField(values[col] ?? "", false, index, ctx);
    if (!Predicate.isString(field)) return field;
    line = col === 0 ? field : line + ctx.dialect.separator + field;
  }
  return line;
};

/** One past a row's last cell's column: the number of fields it is written as. */
const rowWidth = (cells: ReadonlyArray<RowCell>): number => cells.length;

/**
 * Render row `index` from a sparse sheet row's cells (none, for a row the
 * sheet does not hold), without its line break: a field per column from 0 to
 * its last cell, each gap an empty field, then empty fields to `width`.
 */
const renderSheetRow = (
  cells: ReadonlyArray<RowCell>,
  index: number,
  width: number,
  ctx: RowContext,
): string | DocumentWriteError => {
  const largest = Math.max(rowWidth(cells), width);
  const only = cells[0];
  if (largest === 1 && (only === undefined || cellField(only, ctx) === "")) {
    return loneEmptyField(index, ctx);
  }
  if (ctx.plain) return renderPlainRow(cells, largest, ctx);
  let line = "";
  // oxlint-disable-next-line effect/imperative-loops -- once per field written: the measured hot path (bench/csv.bench.ts), where a Field object and a Result per field cost most of the write
  for (let col = 0; col < largest; col++) {
    const held = cells[col];
    const field =
      held === undefined
        ? renderOneField("", false, index, ctx)
        : renderOneField(cellField(held, ctx), isNumberCell(held), index, ctx);
    if (!Predicate.isString(field)) return field;
    line = col === 0 ? field : line + ctx.dialect.separator + field;
  }
  return line;
};

/** {@link renderSheetRow} under the plain options: every field quoted as `minimal` does, joined. */
const renderPlainRow = (cells: ReadonlyArray<RowCell>, count: number, ctx: RowContext): string => {
  const fields: Array<string> = [];
  // oxlint-disable-next-line effect/imperative-loops -- once per field written, as in `renderSheetRow`
  for (let col = 0; col < count; col++) {
    const held = cells[col];
    fields.push(held === undefined ? "" : minimalField(cellField(held, ctx), ctx));
  }
  return fields.join(ctx.dialect.separator);
};

/** Whether a row position is a number: a plain one or a `CellNumber`. */
const isNumberCell = (current: Exclude<RowCell, undefined>): boolean =>
  Predicate.isNumber(current) || Predicate.isTagged(current, "CellNumber");

/** A cell's field before quoting: a number in the write's number format, anything else its text. */
const cellField = (current: Exclude<RowCell, undefined>, ctx: RowContext): string =>
  // plain text first: the most common cell a reader writes
  Predicate.isString(current)
    ? current
    : Predicate.isNumber(current)
      ? ctx.options.formatNumber(current)
      : Predicate.isBoolean(current)
        ? String(current)
        : nodeField(current, ctx);

/** {@link cellField} of a node: a number in the write's number format, anything else its text. */
const nodeField = (sheetCell: SheetCell, ctx: RowContext): string =>
  Predicate.isTagged(sheetCell, "CellText")
    ? sheetCell.value
    : Predicate.isTagged(sheetCell, "CellNumber")
      ? ctx.options.formatNumber(sheetCell.value)
      : cellToText(sheetCell);

const tooManyFields = (fields: number, max: number) =>
  new DocumentWriteError({
    format: "csv",
    reason:
      `the worksheet expands to ${fields} fields with its gaps written out, ` +
      `more than the ${max}-field limit (maxFields)`,
  });

/** Fail when the options can't be used with the dialect. */
const checkOptions = ({
  escapeChar,
  dialect,
}: WriterSettings): Effect.Effect<void, DocumentWriteError> => {
  const reason = Option.flatMap(escapeChar, (entry) => badEscape(entry, dialect));
  return Option.match(reason, {
    onNone: () => Effect.void,
    onSome: (raw) =>
      Effect.fail(new DocumentWriteError({ format: "csv", reason: `escapeChar ${raw}` })),
  });
};

/**
 * Render a worksheet's rows, one line per row from 0 to its last (a row it
 * does not hold is an empty line), onto `lines`, numbered from `first`:
 * `lines`, or the first row's failure.
 */
const renderRows = (
  sheet: Worksheet,
  first: number,
  width: number,
  ctx: RowContext,
  lines: Array<string>,
): Array<string> | DocumentWriteError => {
  const count = sheetExtent(sheet).rows;
  // the rows are in ascending index order, so one cursor walks them
  const indexes = rowIndexes(sheet);
  let next = 0;
  // oxlint-disable-next-line effect/imperative-loops -- once per row written, beside the field loop in `renderSheetRow`; it stops at the first row that fails
  for (let index = 0; index < count; index++) {
    const row = indexes[next] === index ? sheet.rows[next] : undefined;
    if (row !== undefined) next++;
    const line = renderSheetRow(
      row === undefined ? [] : rowCellsOf(row),
      first + index,
      width,
      ctx,
    );
    if (!Predicate.isString(line)) return line;
    lines.push(line);
  }
  return lines;
};

/** How many columns the header row has: none without one. */
const headerWidth = Option.match<number, ReadonlyArray<string>, number>({
  onNone: () => 0,
  onSome: (names) => names.length,
});

/**
 * Render a worksheet (or none) to CSV text: one line per row from 0 to its
 * last, after the BOM and header row the options ask for, within the field
 * budget.
 */
const renderSheet = (
  ws: Option.Option<Worksheet>,
  options: WriterSettings,
): Effect.Effect<string, DocumentWriteError> =>
  Effect.suspend(() => {
    const ctx = rowContext(options);
    const { dialect, headers, maxFields: max, padRows } = options;
    const fields = Option.match(ws, {
      onNone: () => 0,
      onSome: (sheet) => denseSize(sheet, { rectangular: Option.some(padRows) }),
    });
    if (fields > max) return Effect.fail(tooManyFields(fields, max));
    return Effect.flatMap(checkOptions(options), () => {
      const rows = Option.match(ws, { onNone: () => [], onSome: (sheet) => sheet.rows });
      // a loop, not `Math.max(...widths)`: a spread of every row overflows
      // the stack on a large sheet
      let width = 0;
      if (padRows) {
        width = headerWidth(headers);
        width = rows.reduce((total, row) => Math.max(total, rowWidth(rowCellsOf(row))), width);
      }
      const lines: Array<string> = [];
      if (Option.isSome(headers)) {
        const line = renderTextRow(headers.value, 0, width, ctx);
        if (!Predicate.isString(line)) return Effect.fail(line);
        lines.push(line);
      }
      const failed = Option.match(ws, {
        onNone: () => lines,
        onSome: (sheet) => renderRows(sheet, lines.length, width, ctx, lines),
      });
      if (failed instanceof DocumentWriteError) return Effect.fail(failed);
      const body = Array.isReadonlyArrayNonEmpty(lines)
        ? lines.join(dialect.linebreak) + dialect.linebreak
        : "";
      return Effect.succeed((options.bom ? "\ufeff" : "") + body);
    });
  });

/** Render rows of string fields to CSV text (with trailing newline). */
export const renderTable = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  dialect: CsvDialect = StandardDialect,
): string => {
  const breaks = syntaxTest(dialect);
  const field = (value: string): string =>
    breaks(value) || hasEdgeSpace(value) ? wrapField(value, dialect) : value;
  const lines = rows.map((row) =>
    row.length === 1 && row[0] === ""
      ? wrapField("", dialect)
      : row.map(field).join(dialect.separator),
  );
  return Array.isReadonlyArrayNonEmpty(rows)
    ? lines.join(dialect.linebreak) + dialect.linebreak
    : "";
};

/** Where a streamed render is: the next row's index and the width rows are padded to. */
interface RowState {
  readonly index: number;
  readonly width: Option.Option<number>;
}

/**
 * Render a stream of worksheet rows to CSV text, one chunk per row (the BOM
 * and header row, if any, come first). Each row is written from column 0 to
 * its last cell, each gap an empty field (a row wider than `maxFields` fails); rows go out in stream order, so a row's `index` is not
 * read and no line is written for a row the stream skips. Chunks concatenate
 * to what `write` produces for the same consecutive rows, except that
 * `padRows` pads each row to the header row, or to the first row without
 * headers.
 */
export const renderCsvStream = <E, R>(
  rows: Stream.Stream<SheetRow, E, R>,
  options: CsvWriterOptions = {},
): Stream.Stream<string, E | DocumentWriteError, R> => {
  const settings = writerSettings(options);
  const ctx = rowContext(settings);
  const { dialect, headers, maxFields: max, padRows } = settings;
  const body = Stream.mapAccumEffect(
    rows,
    (): RowState => ({
      index: Option.isSome(headers) ? 1 : 0,
      width: Option.map(headers, (names) => names.length),
    }),
    (state, row) => {
      const fields = rowWidth(row.cells);
      if (fields > max) return Effect.fail(tooManyFields(fields, max));
      const width = Option.getOrElse(state.width, () => fields);
      const line = renderSheetRow(row.cells, state.index, padRows ? width : 0, ctx);
      return Predicate.isString(line)
        ? Effect.succeed([
            { index: state.index + 1, width: Option.some(width) },
            [line + dialect.linebreak],
          ] as const)
        : Effect.fail(line);
    },
  );
  const head = Option.match(headers, {
    onNone: () => Stream.empty,
    onSome: (names) =>
      Stream.fromEffect(
        Effect.suspend(() => {
          const line = renderTextRow(names, 0, 0, ctx);
          return Predicate.isString(line)
            ? Effect.succeed(line + dialect.linebreak)
            : Effect.fail(line);
        }),
      ),
  });
  const all = Stream.concat(settings.bom ? Stream.concat(Stream.make("\ufeff"), head) : head, body);
  // invalid options fail the stream before its first chunk
  return Stream.unwrap(Effect.as(checkOptions(settings), all));
};

// ============================================================================
// Writer
// ============================================================================

/** Create a CSV Writer with the given options baked in. */
export const makeCsvWriter = (given: CsvWriterOptions = {}): Writer<CsvFeature> => {
  const options = checked(CsvWriterOptions, given);
  const settings = writerSettings(options);

  const write = (doc: Doc<CsvFeature>): Effect.Effect<Content, DocumentWriteError> =>
    Effect.suspend(() => {
      const ws = doc.blocks.find((block): block is Worksheet =>
        Predicate.isTagged(block, "Worksheet"),
      );
      // one line per row from the first to the last, each up to its own last
      // cell; a row the sheet does not hold is an empty line
      return Effect.map(renderSheet(Option.fromNullishOr(ws), settings), text);
    });

  return makeWriter("csv", Csv, write);
};

/** A CSV writer, as a service: a program that depends on it can have one provided. */
export class CsvWriter extends Context.Service<CsvWriter, Writer<CsvFeature>>()(
  "@thomasfosterau/effect-document/CsvWriter",
) {
  /** The CSV writer with its default options. */
  static readonly layer = Layer.sync(CsvWriter, () => makeCsvWriter());

  /** A CSV writer with `options`. */
  static readonly layerWith = (options: CsvWriterOptions): Layer.Layer<CsvWriter> =>
    Layer.sync(CsvWriter, () => makeCsvWriter(options));
}
