/**
 * The low-level CSV scanner: text -> rows of raw string fields.
 *
 * Handles quoting, escaped quotes, quoted line breaks, comments, row skipping,
 * whitespace trimming, and column-count validation, parameterized by dialect.
 * The grammar is built with `@thomasfosterau/effect-parse`, so the same parser
 * scans a whole string ({@link scanCsv}) or a stream of chunks as they arrive
 * ({@link scanCsvStream}).
 */

import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import {
  Compiler,
  Input,
  ParseError as SyntaxError,
  ParserStream,
  Parser,
  Token,
} from "@thomasfosterau/effect-parse";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { pipe } from "effect/Function";
import { DocumentParseError, SourcePosition } from "../index.ts";
import { NonNegative, optionOf, setting, settingOr } from "../io/settings.ts";
import { StandardDialect, type CsvDialect } from "./dialect.ts";
import { fastPlan, fastPrefix, fastScan, type RecordPrefix } from "./fast.ts";

/** How the scanner splits CSV text into rows: headers, row limits and the like (shared by the reader). */
export const CsvScanOptions = Schema.Struct({
  /**
   * Treat the first row as column headers. If `providedHeaders` is also set,
   * the first row is dropped and `providedHeaders` replace it. The scanners
   * see only raw strings, so unset means no header row here; the CSV reader
   * instead sniffs one from the inferred types (see `CsvReaderOptions`).
   */
  treatFirstRowAsHeader: setting(Schema.Boolean),
  /** Supply custom column headers. */
  providedHeaders: setting(Schema.Array(Schema.String)),
  /**
   * Fail with a DocumentParseError when the headers (from the first row or
   * `providedHeaders`) contain an empty or whitespace-only name, or the same
   * name twice. Off by default: such headers are common (pandas writes an
   * unnamed index column) and are kept as they are.
   */
  validateHeaders: setting(Schema.Boolean),
  /**
   * Physical lines to skip before scanning. Lines end at CRLF, LF or a bare CR,
   * and are counted without regard to quoting, so the skipped lines need not be
   * valid CSV.
   */
  skipRows: setting(NonNegative),
  filterEmpty: setting(Schema.Boolean),
  /** Trim whitespace around fields. Whitespace inside quotes is kept. */
  trimWhitespace: setting(Schema.Boolean),
  /**
   * Allow rows of different widths. Otherwise every row must be as wide as the
   * headers, or as the first row when there are none.
   */
  allowVariableColumns: setting(Schema.Boolean),
  lineCommentMarker: setting(Schema.String),
  /**
   * Let quoted segments start anywhere in a field, so `a"b,c"d` reads as
   * `ab,cd`. By default a field is quoted only if it starts with the wrapper,
   * and a wrapper anywhere else is a literal character: `12" pizza` stays
   * `12" pizza`.
   */
  quoteAnywhere: setting(Schema.Boolean),
});
export type CsvScanOptions = typeof CsvScanOptions.Type;

/** {@link CsvScanOptions} with every default filled in, resolved once per scan. */
export interface ScanSettings {
  readonly treatFirstRowAsHeader: boolean;
  readonly providedHeaders: Option.Option<ReadonlyArray<string>>;
  readonly validateHeaders: boolean;
  readonly skipRows: number;
  readonly filterEmpty: boolean;
  readonly trimWhitespace: boolean;
  readonly allowVariableColumns: boolean;
  /** The comment marker; an empty one is none. */
  readonly lineCommentMarker: Option.Option<string>;
  readonly quoteAnywhere: boolean;
}

/** The result of scanning CSV text: the headers, if any, and the raw string rows. */
export interface ScannedTable {
  readonly headers: Option.Option<ReadonlyArray<string>>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}

/** Resolve scan options to {@link ScanSettings}. */
export const scanSettings = (options: CsvScanOptions = {}): ScanSettings => ({
  treatFirstRowAsHeader: settingOr(options.treatFirstRowAsHeader, false),
  providedHeaders: optionOf(options.providedHeaders),
  validateHeaders: settingOr(options.validateHeaders, false),
  skipRows: settingOr(options.skipRows, 0),
  filterEmpty: settingOr(options.filterEmpty, true),
  trimWhitespace: settingOr(options.trimWhitespace, false),
  allowVariableColumns: settingOr(options.allowVariableColumns, false),
  lineCommentMarker: Option.filter(
    optionOf(options.lineCommentMarker),
    (message) => message !== "",
  ),
  quoteAnywhere: settingOr(options.quoteAnywhere, false),
});

// ============================================================================
// Grammar
// ============================================================================

/** A record terminator: CRLF, LF, or a bare CR. */
const lineEnding = Parser.alt(Token.literal("\r\n"), Token.literal("\n"), Token.literal("\r"));
const endOfLine = Parser.alt(Parser.asVoid(lineEnding), Parser.eof);
/** Horizontal whitespace, for blank and comment lines. */
const concat = <E, R>(part: Parser.Parser<string, E, R>): Parser.Parser<string, E, R> =>
  Parser.fold(part, { init: () => "", f: (acc, text) => acc + text });

/**
 * A non-empty piece of text before the next separator or line break, also
 * stopping at any of `stops`. Multi-character separators are matched whole, so
 * a field may contain their characters.
 */
const makeTextPart = (separator: string, stops: string): Parser.Parser<string> => {
  const head = separator[0] ?? "";
  const run = Token.takeTill(head + "\r\n" + stops, { min: 1 });
  return separator.length > 1
    ? Parser.alt(run, Parser.preceded(Parser.not(Token.literal(separator)), Token.oneOf(head)))
    : run;
};

/**
 * Text up to the next separator or line break, possibly empty. With a
 * one-character separator that is a single run (no fold over pieces).
 */
const makeText = (separator: string): Parser.Parser<string> =>
  separator.length > 1 ? concat(makeTextPart(separator, "")) : Token.takeTill(separator + "\r\n");

/**
 * A quoted segment, without its wrappers. Inside quotes, `doubleWrapper` stands
 * for a literal wrapper and line breaks are part of the field. An unclosed
 * quote is a syntax error.
 */
const makeQuoted = ({ wrapper, doubleWrapper }: CsvDialect): Parser.Parser<string> => {
  const quote = Token.literal(wrapper);
  const run = Token.takeTill(wrapper[0]! + (doubleWrapper[0] ?? ""), { min: 1 });
  // a lone first character of a multi-character wrapper or escape
  const lone = Parser.preceded(Parser.not(quote), Token.any);
  const content =
    doubleWrapper === ""
      ? concat(Parser.alt(run, lone))
      : wrapper.length === 1 && doubleWrapper === wrapper + wrapper
        ? // The common case (RFC 4180's `""`): the content is one slice of the
          // text, with each doubled wrapper then halved.
          Parser.map(
            Parser.taken(
              Parser.repeat(
                Parser.alt(Token.takeTill(wrapper, { min: 1 }), Token.literal(doubleWrapper)),
              ),
            ),
            (raw) => raw.replaceAll(doubleWrapper, wrapper),
          )
        : concat(Parser.alt(Parser.as(Token.literal(doubleWrapper), wrapper), run, lone));
  return Parser.preceded(
    quote,
    Parser.cut(
      Parser.terminated(
        content,
        Parser.alt(quote, Parser.failMessage("Unclosed quoted field: expected a closing quote")),
      ),
    ),
  ).pipe(Parser.context("quoted field"));
};

/** Whitespace that may be trimmed before a quoted field (or fill a blank line). */
const leadingSpace = (separator: string): Parser.Parser<string> =>
  Token.takeWhile(
    globalThis.Array.from(" \t\f\v")
      .filter((character) => !separator.includes(character))
      .join(""),
  );

/**
 * One field. A field that starts with the wrapper is quoted, and any text after
 * the closing quote is kept literally (`"a"b` reads as `ab`). Anywhere else the
 * wrapper is an ordinary character, unless `quoteAnywhere` is set. An empty
 * `wrapper` turns quoting off.
 */
const makeField = (dialect: CsvDialect, options: ScanSettings): Parser.Parser<string> => {
  const { separator, wrapper } = dialect;
  const trim = options.trimWhitespace;
  const trimmed = (field: Parser.Parser<string>) =>
    trim ? Parser.map(field, (value) => value.trim()) : field;
  if (wrapper === "") return trimmed(makeText(separator));
  const quoted = makeQuoted(dialect);
  if (options.quoteAnywhere) {
    // quoted and unquoted segments mix freely
    const unquoted = Parser.alt(
      makeTextPart(separator, wrapper[0]!),
      Parser.preceded(Parser.not(Token.literal(wrapper)), Token.oneOf(wrapper[0]!)),
    );
    return trimmed(concat(Parser.alt(quoted, unquoted)));
  }
  const text = makeText(separator);
  const quotedField = Parser.map(
    Parser.seq(quoted, text),
    ([value, rest]) => value + (trim ? rest.trimEnd() : rest),
  );
  if (!trim) return Parser.alt(quotedField, text);
  return Parser.preceded(leadingSpace(separator), Parser.alt(quotedField, trimmed(text)));
};

/** A scanned row: a record's fields, or `null` for a skipped blank or comment line. */
// oxlint-disable-next-line effect/prefer-option-over-null -- one per line of the file: the measured hot path (bench/csv.bench.ts)
type ScannedRow = ReadonlyArray<string> | null;

/**
 * One physical-or-logical row: a record (an array of fields) or `null` for a
 * skipped blank or comment line, followed by its line ending. Never matches at
 * the end of input, so it can be repeated or streamed.
 */
const makeRow = (dialect: CsvDialect, options: ScanSettings): Parser.Parser<ScannedRow> => {
  const record: Parser.Parser<ScannedRow> = Parser.separated(
    makeField(dialect, options),
    Token.literal(dialect.separator),
  );
  // A blank line's whitespace leaves out the separator's own characters: a TSV
  // line of tabs is a row of empty fields, not a blank line.
  const blanks = leadingSpace(dialect.separator);
  const skipped: Array<Parser.Parser<null>> = [];
  if (options.filterEmpty) {
    skipped.push(Parser.as(Parser.terminated(blanks, Parser.peek(endOfLine)), null));
  }
  if (Option.isSome(options.lineCommentMarker)) {
    skipped.push(
      Parser.as(
        Parser.seq(blanks, Token.literal(options.lineCommentMarker.value), Token.takeTill("\r\n")),
        null,
      ),
    );
  }
  return Parser.preceded(
    Parser.not(Parser.eof),
    Parser.terminated(Parser.alt(...skipped, record), endOfLine),
  );
};

/** Skip `count` physical lines, each ended by CRLF, LF or a bare CR. */
const skipLines = (count: number): Parser.Parser<unknown> =>
  Parser.repeat(Parser.seq(Token.takeTill("\r\n"), endOfLine), count);

/** A 0-based row and column in the source text. */
interface TextPosition {
  readonly row: number;
  readonly column: number;
}

/** The 0-based row and column of `offset`, counting CRLF, LF and bare CR as line breaks. */
const positionAt = (text: string, offset: number): TextPosition => {
  let row = 0;
  let lineStart = 0;
  for (let index = 0; index < offset; index++) {
    const code = text.charCodeAt(index);
    if (code === 10 || (code === 13 && text.charCodeAt(index + 1) !== 10)) {
      row++;
      lineStart = index + 1;
    }
  }
  return { row, column: offset - lineStart };
};

/** Line breaks in a field (CRLF, LF or a bare CR); most fields have none, so they are checked for first. */
const breaksIn = (field: string): number => {
  if (!field.includes("\n") && !field.includes("\r")) return 0;
  let count = 0;
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, of the rare field that holds a line break
  for (let index = 0; index < field.length; index++) {
    const code = field.charCodeAt(index);
    if (code === 10 || (code === 13 && field.charCodeAt(index + 1) !== 10)) count++;
  }
  return count;
};

/** Physical lines taken by a scanned row: one, plus any quoted line breaks. */
const linesIn = (row: ScannedRow): number => {
  let count = 1;
  if (row !== null) {
    for (const field of row) count += breaksIn(field);
  }
  return count;
};

/**
 * Convert a grammar error. `firstRow` is the source row its input starts on:
 * stream errors are positioned within the buffer of unconsumed input, which
 * always starts at a row boundary.
 */
const fromSyntaxError = (error: SyntaxError.ParseError, firstRow: number): DocumentParseError => {
  // every CSV grammar runs on string input, so its errors carry a string
  const { row, column } = positionAt(
    Option.getOrElse(Option.filter(error.input, Predicate.isString), () => ""),
    error.offset,
  );
  return new DocumentParseError({
    format: "csv",
    reason: Option.getOrElse(
      error.description,
      () => `expected ${SyntaxError.formatExpected(error.expected)}`,
    ),
    code: Option.some("MalformedText"),
    position: Option.some(
      SourcePosition.make({ row: Option.some(firstRow + row), column: Option.some(column) }),
    ),
    cause: error,
  });
};

const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

// ============================================================================
// Headers and column validation
// ============================================================================

/** A scanned record and the source row it starts on. */
interface Located {
  readonly row: number;
  readonly fields: ReadonlyArray<string>;
}

const columnCountError = (row: number, actual: number, expected: number): DocumentParseError =>
  new DocumentParseError({
    format: "csv",
    reason: `Row ${row} has ${actual} columns, expected ${expected}`,
    code: Option.some("MalformedText"),
    position: Option.some(SourcePosition.make({ row: Option.some(row) })),
  });

/**
 * Fail on the first empty (or whitespace-only) or repeated header name, at its
 * column; `row` is the header row's source row, when the headers came from one.
 */
const headerError = (
  headers: ReadonlyArray<string>,
  row: Option.Option<number>,
): Option.Option<DocumentParseError> =>
  Option.map(
    Array.findFirstWithIndex(headers, (name, index): Option.Option<string> => {
      if (name.trim() === "") return Option.some(`Header ${index + 1} is empty`);
      const first = headers.indexOf(name);
      return first < index
        ? Option.some(`Header "${name}" appears in columns ${first + 1} and ${index + 1}`)
        : Option.none();
    }),
    ([reason, column]) =>
      new DocumentParseError({
        format: "csv",
        reason,
        code: Option.some("MalformedText"),
        position: Option.some(SourcePosition.make({ row, column: Option.some(column) })),
      }),
  );

/** Fail with a header check's error, if it found one. */
const checkHeaders = (
  error: Option.Option<DocumentParseError>,
): Effect.Effect<void, DocumentParseError> =>
  Option.match(error, { onNone: () => Effect.void, onSome: Effect.fail });

/**
 * Scanned records, their fields in `fields` and, for record `i`, the source
 * row it starts on as `rowOf(i)` (read only to report an error: `scanCsv`
 * computes it from the source text).
 */
interface Records {
  readonly fields: ReadonlyArray<ReadonlyArray<string>>;
  readonly rowOf: (i: number) => number;
  /**
   * The first record, when the scan held it apart (it is the header, and
   * `fields` the records after it): so the data rows need no copy without it.
   */
  readonly first: Option.Option<ReadonlyArray<string>>;
}

const splitHeaders = (
  { fields, rowOf, first }: Records,
  options: ScanSettings,
): Effect.Effect<ScannedTable, DocumentParseError> =>
  Option.match(first, {
    onNone: () => splitAll(fields, rowOf, options),
    onSome: (header) => splitAfterHeader(header, fields, rowOf, options),
  });

/** The source row the headers came from, when they were read rather than `provided`. */
const headerRow = (
  provided: Option.Option<ReadonlyArray<string>>,
  rowOf: (i: number) => number,
): Option.Option<number> => (Option.isSome(provided) ? Option.none() : Option.some(rowOf(0)));

/** {@link splitHeaders} of the records after a header row the scan held apart. */
const splitAfterHeader = (
  header: ReadonlyArray<string>,
  fields: ReadonlyArray<ReadonlyArray<string>>,
  rowOf: (i: number) => number,
  options: ScanSettings,
): Effect.Effect<ScannedTable, DocumentParseError> => {
  const headers = Option.getOrElse(options.providedHeaders, () => header);
  const validated = options.validateHeaders
    ? checkHeaders(headerError(headers, headerRow(options.providedHeaders, rowOf)))
    : Effect.void;
  // record `i` of `fields` is record `i + 1` of the text
  return Effect.flatMap(validated, () =>
    splitRows(Option.some(headers), fields, 0, (index) => rowOf(index + 1), options),
  );
};

/** {@link splitHeaders} of every record, the header (if any) among them. */
const splitAll = (
  fields: ReadonlyArray<ReadonlyArray<string>>,
  rowOf: (i: number) => number,
  options: ScanSettings,
): Effect.Effect<ScannedTable, DocumentParseError> => {
  if (Array.isReadonlyArrayEmpty(fields))
    return Effect.succeed({ headers: Option.none(), rows: [] });
  const dropFirst = options.treatFirstRowAsHeader;
  const headers = Option.orElse(options.providedHeaders, () =>
    dropFirst ? Array.head(fields) : Option.none(),
  );
  const skip = dropFirst ? 1 : 0;
  const validated =
    options.validateHeaders && Option.isSome(headers)
      ? checkHeaders(headerError(headers.value, headerRow(options.providedHeaders, rowOf)))
      : Effect.void;
  return Effect.flatMap(validated, () => splitRows(headers, fields, skip, rowOf, options));
};

const splitRows = (
  headers: Option.Option<ReadonlyArray<string>>,
  fields: ReadonlyArray<ReadonlyArray<string>>,
  skip: number,
  rowOf: (i: number) => number,
  options: ScanSettings,
): Effect.Effect<ScannedTable, DocumentParseError> => {
  if (!options.allowVariableColumns) {
    const width = Option.match(headers, {
      onNone: () => fields[skip]?.length ?? 0,
      onSome: (names) => names.length,
    });
    const bad = fields.findIndex((record, index) => index >= skip && record.length !== width);
    if (bad !== -1)
      return Effect.fail(columnCountError(rowOf(bad), fields[bad]?.length ?? 0, width));
  }
  return Effect.succeed({ headers, rows: skip === 0 ? fields : fields.slice(skip) });
};

// ============================================================================
// Scanning
// ============================================================================

type TableParser = Parser.Parser<ReadonlyArray<ScannedRow>>;
type LocatedTableParser = Parser.Parser<ReadonlyArray<readonly [number, ScannedRow]>>;
type RowParser = ReturnType<typeof makeRow>;

const maxCachedParsers = 32;

/**
 * Everything that shapes the row grammar, as a cache key. NUL never appears in
 * a dialect character or a comment marker, so joining on it keys every
 * distinct option set apart.
 */
const rowKey = (dialect: CsvDialect, options: ScanSettings): string =>
  [
    dialect.separator,
    dialect.wrapper,
    dialect.doubleWrapper,
    options.filterEmpty,
    options.trimWhitespace,
    Option.getOrElse(options.lineCommentMarker, () => ""),
    options.quoteAnywhere,
  ].join("\u0000");

/**
 * Memoize a compiled grammar per `key`: the returned function builds it on a
 * miss and keeps at most {@link maxCachedParsers}, dropping the least recently
 * used.
 */
const memoized = <P>(
  key: (dialect: CsvDialect, options: ScanSettings) => string,
  build: (dialect: CsvDialect, options: ScanSettings) => P,
): ((dialect: CsvDialect, options: ScanSettings) => P) => {
  // least recently used first
  const cache = new Map<string, P>();
  return (dialect, options) => {
    const keyText = key(dialect, options);
    let parser = cache.get(keyText);
    if (parser === undefined) {
      parser = build(dialect, options);
      if (cache.size >= maxCachedParsers) cache.delete(cache.keys().next().value!);
    } else {
      cache.delete(keyText);
    }
    cache.set(keyText, parser);
    return parser;
  };
};

const tableKey = (dialect: CsvDialect, options: ScanSettings): string =>
  `${options.skipRows}\u0000${rowKey(dialect, options)}`;

/**
 * The compiled whole-text grammar, memoized by everything that shapes it. It
 * records no positions, so a row costs only its fields; a failure that needs
 * one re-scans with {@link locatedTableParser}.
 */
const tableParser: (dialect: CsvDialect, options: ScanSettings) => TableParser =
  /*#__PURE__*/ memoized(tableKey, (dialect, options) =>
    Compiler.jit(
      Parser.preceded(skipLines(options.skipRows), Parser.repeat(makeRow(dialect, options))),
    ),
  );

/** {@link tableParser} with each row's start offset, for error positions. */
const locatedTableParser: (dialect: CsvDialect, options: ScanSettings) => LocatedTableParser =
  /*#__PURE__*/ memoized(tableKey, (dialect, options) =>
    Parser.preceded(
      skipLines(options.skipRows),
      Parser.repeat(Parser.seq(Parser.location, makeRow(dialect, options))),
    ),
  );

/**
 * The source row of each record (blank and comment lines left out) in
 * `source`, which `tableParser` has already scanned without error.
 */
const recordRows = (
  source: string,
  dialect: CsvDialect,
  options: ScanSettings,
): ReadonlyArray<number> => {
  const located = Parser.parse(locatedTableParser(dialect, options), source);
  // the same grammar accepted this text, so the located one does too
  const rows: Array<number> = [];
  if (Result.isFailure(located)) return rows;
  // offsets ascend, so one walk over the text counts the line breaks before
  // each (CRLF, LF and a bare CR, as `positionAt` does)
  let row = 0;
  let index = 0;
  // oxlint-disable-next-line effect/imperative-loops -- one walk over the text, as `positionAt` makes for one offset
  for (const [offset, record] of located.success) {
    // oxlint-disable-next-line effect/imperative-loops -- as above
    for (; index < offset; index++) {
      const code = source.charCodeAt(index);
      if (code === 10 || (code === 13 && source.charCodeAt(index + 1) !== 10)) row++;
    }
    if (record !== null) rows.push(row);
  }
  return rows;
};

/**
 * The compiled streaming row grammar, memoized like {@link tableParser} but
 * without `skipRows` (the stream drops skipped lines before parsing).
 * `ParserStream.parseMany` runs a compiled parser compiled and re-runs a row
 * that fails interpreted, so errors are the interpreter's.
 */
const rowParser: (dialect: CsvDialect, options: ScanSettings) => RowParser = /*#__PURE__*/ memoized(
  rowKey,
  (dialect, options) => Compiler.jit(makeRow(dialect, options)),
);

/**
 * Scan CSV text into headers and raw string rows. A leading byte order mark is
 * ignored.
 */
export const scanCsv = (
  text: string,
  dialect: CsvDialect = StandardDialect,
  options?: CsvScanOptions,
): Effect.Effect<ScannedTable, DocumentParseError> =>
  scanWith(text, dialect, scanSettings(options));

/** {@link scanCsv} under resolved options. */
export const scanWith = (
  text: string,
  dialect: CsvDialect,
  opts: ScanSettings,
): Effect.Effect<ScannedTable, DocumentParseError> => {
  const source = stripBom(text);
  // the hand-written scan for the common dialects (fast.ts), else the grammar
  // a header row is held apart as it is scanned, so the data rows need no copy
  const holdFirst = opts.treatFirstRowAsHeader;
  const fast = Option.flatMap(fastPlan(dialect, opts), (plan) => fastScan(source, plan, holdFirst));
  if (Option.isSome(fast)) {
    const { first, rows } = fast.value;
    return splitHeaders({ fields: rows, rowOf: rowsOf(source, dialect, opts), first }, opts);
  }
  const result = Parser.parse(tableParser(dialect, opts), source);
  if (Result.isFailure(result)) return Effect.fail(fromSyntaxError(result.failure, 0));
  const parsed = result.success;
  // blank and comment lines scan as null
  const fields = parsed.filter((record): record is ReadonlyArray<string> => record !== null);
  return splitHeaders({ fields, rowOf: rowsOf(source, dialect, opts), first: Option.none() }, opts);
};

/** The first characters of a text, and whether they are all of it. */
export interface TextWindow {
  readonly text: string;
  readonly whole: boolean;
}

/** The start of a CSV text holding its first records, and whether another record follows. */
export interface CsvPrefix {
  readonly text: string;
  readonly more: boolean;
}

/** How much of the text {@link csvPrefix} looks at first, in characters; it grows fourfold from there. */
const PREFIX_WINDOW = 64 * 1024;

/**
 * {@link fastPrefix} by the row grammar, after `skipRows` lines. `text` is
 * the `whole` input or a window of it, whose end may cut a line short: a last
 * line that reads as a record there may be the start of a comment marker, so it
 * doesn't count as more.
 */
const grammarPrefix = (
  text: string,
  dialect: CsvDialect,
  options: ScanSettings,
  records: number,
  whole: boolean,
): Option.Option<RecordPrefix> => {
  const state = new Input.State(text);
  if (Parser.run(skipLines(options.skipRows), state) === Input.Fail) return Option.none();
  const row = rowParser(dialect, options);
  let seen = 0;
  let end = state.pos;
  // oxlint-disable-next-line effect/imperative-loops -- once per record, over one parser state
  while (state.pos < text.length) {
    const record = Parser.run(row, state.reset(state.pos));
    if (record === Input.Fail)
      return seen < records ? Option.none() : Option.some({ end, more: true });
    if (record === null) continue;
    if (seen >= records) return Option.some({ end, more: whole || state.pos < text.length });
    seen++;
    end = state.pos;
  }
  return Option.some({ end, more: false });
};

/**
 * The start of a CSV text holding its first `records` records (after
 * `skipRows`), and whether another record follows. Records are found by the
 * scanners themselves, so scanning the result gives the first `records` rows
 * of a scan of the whole text.
 *
 * `window` gives the text's first characters, about as many as asked for (all
 * of them, and `whole`, when there are no more), so only what the records
 * need is looked at. When one of them is malformed the text comes back whole,
 * for the scan to report.
 */
export const csvPrefix = (
  window: (size: number) => TextWindow,
  dialect: CsvDialect,
  opts: ScanSettings,
  records: number,
): CsvPrefix => {
  const plan = fastPlan(dialect, opts);
  // oxlint-disable-next-line effect/imperative-loops -- a window grown until the records fit, a handful of turns at most
  for (let size = PREFIX_WINDOW; ; size *= 4) {
    const { text, whole } = window(size);
    const source = stripBom(text);
    const found = Option.match(plan, {
      onNone: () => grammarPrefix(source, dialect, opts, records, whole),
      onSome: (fast) => fastPrefix(source, fast, records),
    });
    // Within a window, only a prefix with more after it is certain: anything
    // else (an open quote, a last line, a CR whose LF is cut off) may read on.
    const cut = Option.filter(found, ({ more }) => whole || more);
    if (Option.isSome(cut)) {
      const { end, more } = cut.value;
      return { text: text.slice(0, text.length - source.length + end), more };
    }
    if (whole) return { text, more: false };
  }
};

/**
 * Record `i`'s source row, for an error. Positions are needed only to report
 * one, so they are found then, by scanning again with offsets.
 */
const rowsOf = (
  source: string,
  dialect: CsvDialect,
  opts: ScanSettings,
): ((i: number) => number) => {
  let rows = Option.none<ReadonlyArray<number>>();
  return (index) => {
    const known = Option.getOrElse(rows, () => recordRows(source, dialect, opts));
    rows = Option.some(known);
    return known[index] ?? 0;
  };
};

/**
 * The stream's header and column-count checks, row by row: the header row
 * (with `treatFirstRowAsHeader`) is consumed, and every data row must be as
 * wide as the headers, or as the first data row without them.
 */
class RowChecks {
  /** Records seen so far, including the header row. */
  private index = 0;
  private headers: Option.Option<ReadonlyArray<string>>;
  /** The width every data row must have, or -1 until it is known. */
  private width: number;

  private readonly opts: ScanSettings;

  constructor(opts: ScanSettings) {
    this.opts = opts;
    this.headers = opts.providedHeaders;
    this.width = Option.match(this.headers, { onNone: () => -1, onSome: (names) => names.length });
  }

  /** `"header"` for a header row, else the failure the row hits, if any. */
  next({ row, fields }: Located): "header" | Option.Option<DocumentParseError> {
    if (this.opts.treatFirstRowAsHeader && this.index === 0) {
      this.index = 1;
      const named = Option.getOrElse(this.headers, () => fields);
      const failure = this.opts.validateHeaders
        ? headerError(
            named,
            headerRow(this.headers, () => row),
          )
        : Option.none();
      this.headers = Option.some(named);
      this.width = named.length;
      return Option.isSome(failure) ? failure : "header";
    }
    this.index++;
    if (this.width === -1) this.width = fields.length;
    return !this.opts.allowVariableColumns && fields.length !== this.width
      ? Option.some(columnCountError(row, fields.length, this.width))
      : Option.none();
  }
}

/** Marks where a scanned stream stops at a failure (see `scanCsvStream`). */
interface Halt {
  readonly halt: true;
}
const halt: Halt = { halt: true };

/** Drop a leading byte order mark from a stream of text chunks. */
const dropBom = <E, R>(chunks: Stream.Stream<string, E, R>): Stream.Stream<string, E, R> =>
  Stream.mapAccum(
    chunks,
    () => true,
    (first, chunk) =>
      !first || chunk === "" ? ([first, [chunk]] as const) : ([false, [stripBom(chunk)]] as const),
  );

/**
 * Drop the first `n` physical lines (ended by CRLF, LF or a bare CR) from a
 * stream of text chunks. A CRLF may be split across chunks.
 */
const dropLines =
  <E, R>(count: number) =>
  (chunks: Stream.Stream<string, E, R>): Stream.Stream<string, E, R> =>
    count <= 0
      ? chunks
      : Stream.mapAccum(
          chunks,
          () => ({ remaining: count, afterCr: false }),
          (state, chunk) => {
            if (state.remaining === 0 && !state.afterCr) return [state, [chunk]] as const;
            if (chunk === "") return [state, []] as const;
            let remaining = state.remaining;
            let afterCr = false;
            // an LF just after a CR belongs to the same line break
            let index = state.afterCr && chunk.charCodeAt(0) === 10 ? 1 : 0;
            while (remaining > 0 && index < chunk.length) {
              const code = chunk.charCodeAt(index++);
              if (code === 10) {
                remaining--;
              } else if (code === 13) {
                remaining--;
                if (index === chunk.length) afterCr = true;
                else if (chunk.charCodeAt(index) === 10) index++;
              }
            }
            const rest = remaining > 0 ? "" : chunk.slice(index);
            return [{ remaining, afterCr }, rest === "" ? [] : [rest]] as const;
          },
        );

/**
 * Scan a stream of CSV text chunks into data rows, emitting each row as soon as
 * it is complete. Chunks may split fields, quotes and line endings anywhere.
 * With `treatFirstRowAsHeader`, the header row is used for column validation
 * and not emitted. A leading byte order mark is ignored.
 */
export const scanCsvStream = <E, R>(
  chunks: Stream.Stream<string, E, R>,
  dialect: CsvDialect = StandardDialect,
  options?: CsvScanOptions,
): Stream.Stream<ReadonlyArray<string>, E | DocumentParseError, R> =>
  scanStreamWith(chunks, dialect, scanSettings(options));

/** {@link scanCsvStream} under resolved options. */
export const scanStreamWith = <E, R>(
  chunks: Stream.Stream<string, E, R>,
  dialect: CsvDialect,
  opts: ScanSettings,
): Stream.Stream<ReadonlyArray<string>, E | DocumentParseError, R> =>
  Stream.suspend(() => {
    const validated =
      opts.validateHeaders && Option.isSome(opts.providedHeaders)
        ? checkHeaders(headerError(opts.providedHeaders.value, Option.none()))
        : Effect.void;
    // the source row the next scanned row starts on
    let nextRow = opts.skipRows;
    // a header or column-count failure, raised after the rows before it
    let failure = Option.none<DocumentParseError>();
    const rows = pipe(
      chunks,
      dropBom,
      dropLines(opts.skipRows),
      ParserStream.parseMany(rowParser(dialect, opts)),
      Stream.map((fields) => {
        const row = nextRow;
        nextRow += linesIn(fields);
        return { row, fields };
      }),
      Stream.mapError((entry) => {
        if (SyntaxError.isParseError(entry)) {
          // a grammar failure from this stream's own string parser
          return fromSyntaxError(entry, nextRow);
        }
        if (entry instanceof ParserStream.BufferLimitError) {
          return new DocumentParseError({
            format: "csv",
            reason: `a row starting on row ${nextRow} exceeds ${entry.limit} characters`,
            code: Option.some("LimitExceeded"),
            position: Option.some(SourcePosition.make({ row: Option.some(nextRow) })),
            cause: entry,
          });
        }
        if (entry instanceof ParserStream.ChunkKindError) {
          // only an untyped caller can mix strings with other chunks
          return new DocumentParseError({
            format: "csv",
            reason: entry.message,
            code: Option.some("MalformedText"),
            position: Option.some(SourcePosition.make({ row: Option.some(nextRow) })),
            cause: entry,
          });
        }
        // anything else is the input stream's own failure, `E`
        return entry;
      }),
      Stream.filter((result): result is Located => result.fields !== null),
      // A chunk at a time (the scan emits every row of an input chunk at
      // once), as pure code: a row that fails ends its chunk with `halt`,
      // after the rows before it, and the failure is raised after them.
      Stream.mapAccumArray(
        () => new RowChecks(opts),
        (checks, chunk): readonly [RowChecks, ReadonlyArray<ReadonlyArray<string> | Halt>] => {
          const out: Array<ReadonlyArray<string> | Halt> = [];
          // oxlint-disable-next-line effect/imperative-loops -- once per row of the stream, where an Effect per row was most of its time (bench/csv.bench.ts)
          for (const located of chunk) {
            const checked = checks.next(located);
            if (checked === "header") continue;
            if (Option.isSome(checked)) {
              failure = checked;
              out.push(halt);
              break;
            }
            out.push(located.fields);
          }
          return [checks, out];
        },
      ),
      // ends the stream (and stops reading its input) at a failure
      Stream.takeWhile((result): result is ReadonlyArray<string> => result !== halt),
      Stream.concat(
        Stream.suspend(() =>
          Option.match(failure, { onNone: () => Stream.empty, onSome: Stream.fail }),
        ),
      ),
    );
    return Stream.concat(Stream.fromEffectDrain(validated), rows);
  });
