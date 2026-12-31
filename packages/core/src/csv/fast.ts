/**
 * The whole-text scanner's fast path: the row grammar of `scanner.ts`,
 * written out by hand for the dialects and options almost every file uses.
 *
 * `scanCsv` parses with the effect-parse grammar, compiled. For a
 * one-character separator, a one-character wrapper escaped by doubling (or
 * none), and none of the options that reshape fields (`trimWhitespace`,
 * `lineCommentMarker`, `quoteAnywhere`, `skipRows`), this module does the
 * same scan in plain loops: no backtracking, no per-row blank-line probe
 * through the grammar, and quoted fields found with `indexOf` (a native,
 * vectorised search) rather than a character at a time. It returns exactly
 * the rows the grammar returns, blank lines left out; on input the grammar
 * rejects (an unclosed quote) it returns none, and `scanCsv` runs the
 * grammar for its error. `test/csv.test.ts` checks the two against each other
 * on generated input.
 *
 * @internal
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { CsvDialect } from "./dialect.ts";
import type { ScanSettings } from "./scanner.ts";
import { copyRow } from "./row.ts";

/** What the fast path needs of a dialect, resolved to character codes. */
export interface FastPlan {
  readonly separator: number;
  readonly separatorChar: string;
  /** The wrapper, or "" when quoting is off. */
  readonly wrapper: string;
  /** The wrapper doubled: how it is written inside a quoted field. */
  readonly doubledWrapper: string;
  readonly quote: number;
  readonly filterEmpty: boolean;
}

const CR = 13;
const LF = 10;

/**
 * The fast path's plan for a dialect and options, or none when they
 * need the grammar: a separator or wrapper of more than one character, an
 * escape other than a doubled wrapper, or an option that reshapes fields.
 */
export const fastPlan = (dialect: CsvDialect, options: ScanSettings): Option.Option<FastPlan> => {
  const { separator, wrapper, doubleWrapper } = dialect;
  const simple =
    separator.length === 1 &&
    separator !== "\r" &&
    separator !== "\n" &&
    separator !== wrapper &&
    wrapper.length <= 1 &&
    (wrapper === "" || doubleWrapper === wrapper + wrapper);
  const plain =
    !options.trimWhitespace &&
    Option.isNone(options.lineCommentMarker) &&
    !options.quoteAnywhere &&
    options.skipRows === 0;
  if (!simple || !plain) return Option.none();
  return Option.some({
    separator: separator.charCodeAt(0),
    separatorChar: separator,
    wrapper,
    doubledWrapper: wrapper + wrapper,
    quote: wrapper === "" ? -1 : wrapper.charCodeAt(0),
    filterEmpty: options.filterEmpty,
  });
};

/** Whether a character is the whitespace a blank line may hold (` \t\f\v`, less the separator). */
const isBlank = (code: number, plan: FastPlan): boolean =>
  code !== plan.separator && (code === 32 || code === 9 || code === 12 || code === 11);

/** The index of the line break (or the end) ending a blank line at `position`, else -1. */
const blankLineEnd = (text: string, position: number, plan: FastPlan): number => {
  // a line starting past the space character is no blank line: almost every one
  if (text.charCodeAt(position) > 32) return -1;
  let quotient = position;
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, once per line
  while (quotient < text.length && isBlank(text.charCodeAt(quotient), plan)) quotient++;
  const code = text.charCodeAt(quotient);
  return quotient === text.length || code === LF || code === CR ? quotient : -1;
};

/** The index past the line break at `position` (CRLF, LF or a bare CR), or `position` at the end. */
const afterLineBreak = (text: string, position: number): number => {
  const code = text.charCodeAt(position);
  if (code === CR) return text.charCodeAt(position + 1) === LF ? position + 2 : position + 1;
  return code === LF ? position + 1 : position;
};

/** The index of the separator or line break (or the end) after text at `position`, a character at a time. */
const textEnd = (text: string, position: number, separator: number): number => {
  let quotient = position;
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, of the text after a closing wrapper (almost always none)
  for (; quotient < text.length; quotient++) {
    const code = text.charCodeAt(quotient);
    if (code === separator || code === LF || code === CR) break;
  }
  return quotient;
};

/**
 * The scan's state between fields: where the next separator, LF and CR are
 * (each found with `indexOf`, a native search, and searched for again only
 * once the scan has passed it: one search per field for the separator, one
 * per line for the line break, and for a file without CRs one in all), and
 * the scratch arrays each record's fields are read into before the record
 * is copied out by a literal of its width (`row.ts`).
 */
interface Scan<T> {
  separator: number;
  lf: number;
  cr: number;
  /** The array a record's fields are read into, reused from record to record. */
  scratch: Array<T>;
  /**
   * The scratch for records of numbers, while rows keep being all numbers:
   * a packed array of doubles in V8, each number held unboxed, so the row
   * copied from it is one too (8 bytes a number, no heap number for the
   * collector to copy), where {@link scratch} boxes every number that is not
   * a small integer (bench/csv.bench.ts, a table of numbers).
   */
  numbers: Option.Option<Array<T>>;
  /** Whether the record being read is in the number scratch. */
  doubles: boolean;
  /** Whether the quoted field just read holds a doubled wrapper. */
  doubled: boolean;
  /** The value of the quoted field just read. */
  quoted: string;
  /** The field just read, as the reader makes it. */
  field: T;
}

/** The index of `character` at or after `position` in `text`, or its length if there is none. */
const find = (text: string, character: string, position: number): number => {
  const found = text.indexOf(character, position);
  return found === -1 ? text.length : found;
};

/** The end of unquoted text at `position`: the next separator or line break, or the end. */
const unquotedEnd = (
  text: string,
  position: number,
  plan: FastPlan,
  scan: Scan<unknown>,
): number => {
  if (scan.separator < position) scan.separator = find(text, plan.separatorChar, position);
  if (scan.lf < position) scan.lf = find(text, "\n", position);
  if (scan.cr < position) scan.cr = find(text, "\r", position);
  const end = scan.separator < scan.lf ? scan.separator : scan.lf;
  return scan.cr < end ? scan.cr : end;
};

/**
 * The index of the wrapper closing a quoted field whose content starts at
 * `from`: the first one not doubled. -1 if the field is never closed.
 */
const closingWrapper = (
  text: string,
  from: number,
  plan: FastPlan,
  scan: Scan<unknown>,
): number => {
  let found = text.indexOf(plan.wrapper, from);
  scan.doubled = false;
  // oxlint-disable-next-line effect/imperative-loops -- one native search per wrapper in the field
  while (found !== -1 && text.charCodeAt(found + 1) === plan.quote) {
    scan.doubled = true;
    found = text.indexOf(plan.wrapper, found + 2);
  }
  return found;
};

/**
 * A quoted field's value: its content, each doubled wrapper halved if it has
 * any. The halved value is joined from the slices between the doubled
 * wrappers (a native search each), about twice as fast as `replaceAll` over
 * the content's slice (bench/csv.bench.ts, every field quoted). Every
 * doubled wrapper before `close` is an escape: `close` is the first wrapper
 * not doubled.
 */
const unquote = (
  text: string,
  start: number,
  close: number,
  plan: FastPlan,
  doubled: boolean,
): string => {
  if (!doubled) return text.slice(start, close);
  let value = "";
  let from = start;
  let at = text.indexOf(plan.doubledWrapper, from);
  // oxlint-disable-next-line effect/imperative-loops -- one native search per doubled wrapper in the field
  while (at !== -1 && at < close) {
    value += text.slice(from, at + 1);
    from = at + 2;
    at = text.indexOf(plan.doubledWrapper, from);
  }
  return value + text.slice(from, close);
};

/**
 * Read the quoted field at `position` into `scan.quoted`: its content, doubled
 * wrappers halved, then any text after the closing wrapper as written. The
 * index past it, or -1 if it is never closed.
 */
const readQuoted = (
  text: string,
  position: number,
  plan: FastPlan,
  scan: Scan<unknown>,
): number => {
  const close = closingWrapper(text, position + 1, plan, scan);
  if (close === -1) return -1;
  const value = unquote(text, position + 1, close, plan, scan.doubled);
  const end = textEnd(text, close + 1, plan.separator);
  scan.quoted = end === close + 1 ? value : value + text.slice(close + 1, end);
  return end;
};

/**
 * How a scan makes its fields: from the text an unquoted field spans, or from
 * a quoted field's value, each given its index in the record. The string
 * scan slices; a typed one can read a number from the text it spans without
 * making the string first.
 */
export interface FieldReader<T> {
  /**
   * Whether {@link unquoted} reads a field from the text it spans; otherwise
   * an unquoted field is sliced and given to {@link quoted}, which keeps the
   * string scan's call sites to one target each.
   */
  readonly inPlace: boolean;
  readonly unquoted: (text: string, start: number, end: number, n: number) => T;
  readonly quoted: (value: string, n: number) => T;
  /** A placeholder field: the scan's field before the first is read. */
  readonly fill: T;
}

/** The string scan's fields: the text each spans. */
const STRINGS: FieldReader<string> = {
  inPlace: false,
  unquoted: (text, start, end) => text.slice(start, end),
  quoted: (value) => value,
  fill: "",
};

/**
 * Read field `count` at `position` into `scan.field`, quoted or not: the index past it,
 * or {@link UNCLOSED} on an unclosed quote.
 */
const readField = <T>(
  text: string,
  position: number,
  plan: FastPlan,
  scan: Scan<T>,
  reader: FieldReader<T>,
  count: number,
): number => {
  if (text.charCodeAt(position) === plan.quote) {
    const next = readQuoted(text, position, plan, scan);
    if (next !== -1) scan.field = reader.quoted(scan.quoted, count);
    return next === -1 ? UNCLOSED : next;
  }
  const end = unquotedEnd(text, position, plan, scan);
  scan.field = reader.inPlace
    ? reader.unquoted(text, position, end, count)
    : reader.quoted(text.slice(position, end), count);
  return end;
};

/**
 * Read the record at `p` and hand it to `onRow`, as the grammar reads it:
 * fields up to the line break, a quoted one with any text after its closing
 * wrapper kept as written. The index past its line break, {@link UNCLOSED}
 * on an unclosed quote, or {@link STOPPED} when `onRow` returns false.
 */
/**
 * A reader of the record at `start`: hands its fields to `onRow`, and
 * returns the index past its line break, {@link UNCLOSED} or {@link STOPPED}.
 */
type RecordReader = <T>(
  text: string,
  start: number,
  plan: FastPlan,
  scan: Scan<T>,
  reader: FieldReader<T>,
  onRow: (fields: Array<T>, numbers: boolean) => boolean,
) => number;

const readRecord: RecordReader = (text, start, plan, scan, reader, onRow) => {
  const fields = startRecord(scan);
  let currentStart = start;
  let count = 0;
  // only a reader that reads fields in place makes numbers: the string scan
  // skips the tracking (6 of its 40 ms on bench/csv.bench.ts's floats table)
  let allNumbers = reader.inPlace;
  // oxlint-disable-next-line effect/imperative-loops -- once per field of the file: the measured hot path (bench/csv.bench.ts)
  for (;;) {
    currentStart = readField(text, currentStart, plan, scan, reader, count);
    if (currentStart === UNCLOSED) return UNCLOSED;
    const number = place(scan, fields, count, scan.field);
    if (allNumbers) allNumbers = number;
    count++;
    if (text.charCodeAt(currentStart) !== plan.separator) break;
    currentStart++;
  }
  return endRecord(text, currentStart, scan, fields, count, allNumbers, onRow);
};

/**
 * The scratch array a record's fields are read into: the number scratch
 * while rows are all numbers (so it holds doubles), else the scratch. A
 * branch, not `Option.getOrElse`: its thunk would be a closure a row.
 */
const startRecord = <T>(scan: Scan<T>): Array<T> => {
  const numbers = scan.numbers;
  scan.doubles = Option.isSome(numbers);
  return Option.isSome(numbers) ? numbers.value : scan.scratch;
};

/** Put field `count` of a record (see {@link storeNumber}): whether it is a number. */
const place = <T>(scan: Scan<T>, fields: Array<T>, count: number, value: T): boolean => {
  const number = Predicate.isNumber(value);
  if (number && scan.doubles) storeNumber(fields, count, value);
  else store(fields, count, value);
  return number;
};

/**
 * Finish a record of `count` fields ending at `position` (its line break): copy it out
 * of the scratch (see `row.ts`), keep or drop the number scratch, hand the
 * row to `onRow` (with whether it is a row of numbers copied from the number
 * scratch, an array of doubles), and return the index past its line break, or
 * {@link STOPPED}.
 */
const endRecord = <T>(
  text: string,
  position: number,
  scan: Scan<T>,
  fields: Array<T>,
  count: number,
  allNumbers: boolean,
  onRow: (fields: Array<T>, numbers: boolean) => boolean,
): number => {
  const numbers = allNumbers && scan.doubles;
  const row = copyRow(fields, count, numbers);
  keepNumbers(scan, fields, count, allNumbers);
  return onRow(row, numbers) ? afterLineBreak(text, position) : STOPPED;
};

/** Set field `count` of a record's array (growing it by one when `count` is its length). */
const store = <T>(fields: Array<T>, count: number, value: T): void => {
  if (count < fields.length) fields[count] = value;
  else fields.push(value);
};

/**
 * {@link store} for a number into the number scratch:
 * a store site of its own, which only ever meets arrays of doubles and
 * numbers, so V8 keeps it storing doubles. Shared with the generic store, it
 * learns from generic arrays and turns these to generic ones too.
 */
const storeNumber = <T>(fields: Array<T>, count: number, value: T): void => {
  if (count < fields.length) fields[count] = value;
  else fields.push(value);
};

/**
 * Keep or drop the number scratch after a row: dropped when the row held
 * anything but numbers (it may then hold other values), made from the row
 * when it held only numbers and there was none.
 */
const keepNumbers = <T>(
  scan: Scan<T>,
  fields: Array<T>,
  count: number,
  allNumbers: boolean,
): void => {
  const doubles = Option.isSome(scan.numbers);
  if (!allNumbers) {
    if (doubles) scan.numbers = Option.none();
  }
  // a scratch of doubles, not of the row's own values: a row of small
  // integers would give an array of small integers, which each later row
  // leaves (`map` builds its array by kind; `slice` would copy a generic one)
  else if (!doubles) scan.numbers = Option.some(fields.slice(0, count).map(doubleFill));
};

/**
 * A placeholder the number scratch is filled with: a double that is not a
 * small integer, so the scratch's array holds doubles.
 */
const doubleFill = <T>(value: T): T =>
  // SAFETY: only a value that is a number is replaced, so T holds numbers; the placeholder is overwritten before the row is read
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: as above
  Predicate.isNumber(value) ? (0.5 as T & number) : value;

/**
 * {@link readRecord} for text with no wrapper in it (quoting off): no field
 * is tested for a quote, and each is read by the reader in place. A loop of
 * its own, as the string scan's is: the general one's per-field branches and
 * calls cost a fifth of a scan of short fields (bench/csv.bench.ts).
 */
const plainRecord: RecordReader = (text, start, plan, scan, reader, onRow) => {
  const fields = startRecord(scan);
  let allNumbers = true;
  let currentStart = start;
  let count = 0;
  // oxlint-disable-next-line effect/imperative-loops -- once per field of the file: the measured hot path (bench/csv.bench.ts)
  for (;;) {
    const end = unquotedEnd(text, currentStart, plan, scan);
    const number = place(scan, fields, count, reader.unquoted(text, currentStart, end, count));
    if (allNumbers) allNumbers = number;
    count++;
    currentStart = end;
    if (text.charCodeAt(end) !== plan.separator) break;
    currentStart++;
  }
  return endRecord(text, currentStart, scan, fields, count, allNumbers, onRow);
};

/**
 * The string scan's record of text with no wrapper in it: each field the
 * slice it spans, with no reader between (the indirection alone cost the
 * scan a fifth on short fields: bench/csv.bench.ts, level with uDSV without).
 */
const stringRecord = (
  text: string,
  start: number,
  plan: FastPlan,
  scan: Scan<string>,
  onRow: (fields: Array<string>) => boolean,
): number => {
  const fields = scan.scratch;
  const separator = plan.separatorChar;
  // the next separator, LF and CR as locals for the record (written back
  // after it): a field costs one comparison of each, not a property load and
  // store, and a field ending at the separator needs no character read
  let sep = scan.separator;
  let lf = scan.lf;
  let cr = scan.cr;
  let currentStart = start;
  let count = 0;
  // oxlint-disable-next-line effect/imperative-loops -- once per field of the file: the measured hot path (bench/csv.bench.ts)
  for (;;) {
    if (sep < currentStart) sep = find(text, separator, currentStart);
    if (lf < currentStart) lf = find(text, "\n", currentStart);
    if (cr < currentStart) cr = find(text, "\r", currentStart);
    const lineEnd = cr < lf ? cr : lf;
    const end = sep < lineEnd ? sep : lineEnd;
    store(fields, count, text.slice(currentStart, end));
    count++;
    // at the end of the text every search gives its length: no separator
    if (end !== sep || end === text.length) {
      currentStart = end;
      break;
    }
    currentStart = end + 1;
  }
  scan.separator = sep;
  scan.lf = lf;
  scan.cr = cr;
  return onRow(copyRow(fields, count, false)) ? afterLineBreak(text, currentStart) : STOPPED;
};

/** A fresh scan state, its fields placeholders `fill`. */
const newScan = <T>(fill: T): Scan<T> => ({
  separator: -1,
  lf: -1,
  cr: -1,
  scratch: [],
  numbers: Option.none(),
  doubles: false,
  doubled: false,
  quoted: "",
  field: fill,
});

/** {@link readRecord}: a quoted field is never closed. */
const UNCLOSED = -1;
/** {@link readRecord}: the row callback stopped the scan. */
const STOPPED = -2;

/**
 * The plan for `text`: quoting off when the text holds no wrapper at all, so
 * no field is tested for one (one native search a file; most files of
 * numbers quote nothing).
 */
const unquotedPlan = (text: string, plan: FastPlan): FastPlan =>
  plan.quote === -1 || text.includes(plan.wrapper) ? plan : { ...plan, quote: -1 };

/** How a {@link fastEachRow} scan ended. */
export type FastScanEnd = "done" | "unclosed" | "stopped";

/**
 * Scan `text` as the row grammar does under `plan`, handing each record to
 * `onRow` as soon as it is read (blank lines left out when `filterEmpty` is
 * set), so a caller can build from a row and let it go. `onRow` returns
 * false to stop. `"unclosed"` if a quoted field is never closed (the grammar
 * reports where).
 */
const fastEachRow = (
  text: string,
  given: FastPlan,
  onRow: (fields: Array<string>) => boolean,
): FastScanEnd => {
  const plan = unquotedPlan(text, given);
  if (plan.quote !== -1) return fastEachRecord(text, plan, STRINGS, onRow);
  const scan = newScan("");
  return eachLine(text, plan, (position) => stringRecord(text, position, plan, scan, onRow));
};

/**
 * Read `text` line by line, each record with `record` (the index past it,
 * or {@link UNCLOSED} or {@link STOPPED}), blank lines skipped when
 * `filterEmpty` is set.
 */
const eachLine = (text: string, plan: FastPlan, record: (p: number) => number): FastScanEnd => {
  let position = 0;
  // oxlint-disable-next-line effect/imperative-loops -- once per line of the file
  while (position < text.length) {
    const blank = plan.filterEmpty ? blankLineEnd(text, position, plan) : -1;
    position = blank !== -1 ? afterLineBreak(text, blank) : record(position);
    if (position === UNCLOSED) return "unclosed";
    if (position === STOPPED) return "stopped";
  }
  return "done";
};

/** {@link fastEachRow}, each field made by `reader`. */
export const fastEachRecord = <T>(
  text: string,
  given: FastPlan,
  reader: FieldReader<T>,
  onRow: (fields: Array<T>, numbers: boolean) => boolean,
): FastScanEnd => {
  const plan = unquotedPlan(text, given);
  const plain = plan.quote === -1 && reader.inPlace;
  const scan = newScan(reader.fill);
  return eachLine(
    text,
    plan,
    plain
      ? (position) => plainRecord(text, position, plan, scan, reader, onRow)
      : (position) => readRecord(text, position, plan, scan, reader, onRow),
  );
};

/**
 * Scan `text` as the row grammar does under `plan`: its records, blank lines
 * left out when `filterEmpty` is set, the first held apart when `holdFirst`
 * is set (a header row); none if a quoted field is never closed (the grammar
 * reports where). `text` has no byte order mark.
 */
export const fastScan = (
  text: string,
  plan: FastPlan,
  holdFirst: boolean,
): Option.Option<FastTable> => {
  const rows: Array<ReadonlyArray<string>> = [];
  let first = Option.none<ReadonlyArray<string>>();
  let hold = holdFirst;
  const end = fastEachRow(text, plan, (fields) => {
    if (hold) {
      first = Option.some(fields);
      hold = false;
    } else rows.push(fields);
    return true;
  });
  return end === "done" ? Option.some({ first, rows }) : Option.none();
};

/** Where a text's first records end, and whether another record follows them. */
export interface RecordPrefix {
  /** The index past the last record's line break. */
  readonly end: number;
  readonly more: boolean;
}

/**
 * The end of the first `records` records of `text` under `plan`, found
 * without reading past the start of the next one; none if one of them holds
 * a quoted field that is never closed.
 */
export const fastPrefix = (
  text: string,
  plan: FastPlan,
  records: number,
): Option.Option<RecordPrefix> => {
  const scan = newScan("");
  let seen = 0;
  let end = 0;
  const scanned = eachLine(text, plan, (position) => {
    if (seen >= records) return STOPPED;
    seen++;
    end = readRecord(text, position, plan, scan, STRINGS, () => true);
    return end;
  });
  return scanned === "unclosed" ? Option.none() : Option.some({ end, more: scanned === "stopped" });
};

/** {@link fastScan}'s records: the first held apart (when asked and there is one), then the rest. */
export interface FastTable {
  readonly first: Option.Option<ReadonlyArray<string>>;
  readonly rows: Array<ReadonlyArray<string>>;
}
