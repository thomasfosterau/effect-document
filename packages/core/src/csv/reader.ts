/**
 * The CSV Reader: CSV text -> a single-worksheet document in the CSV profile.
 *
 * Optional type inference turns raw strings into number/boolean/blank cells;
 * with inference off, every value stays a text cell so cell *values* are
 * preserved exactly (note: the scanner drops blank lines and the writer
 * normalizes the trailing newline, so text is not necessarily byte-identical).
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { pipe } from "effect/Function";
import {
  type RowCell,
  cell,
  document,
  type SheetCell,
  type PlainRow,
  worksheetOfTrustedRows,
} from "../schema/index.ts";
import { type Doc, type FeaturesOf, trustAs } from "../profile/index.ts";
import {
  type Content,
  logDiagnostics,
  markTruncated,
  text as textContent,
  type DocumentParseError,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { Csv } from "../profile/profiles.ts";
import { checked, limitSetting, optionOf, setting, settingOr } from "../io/settings.ts";
import { undecodable, withText } from "../io/decode.ts";
import { textEncodingOf } from "../io/textEncoding.ts";
import { StandardDialect, CsvDialect } from "./dialect.ts";
import {
  csvPrefix,
  scanSettings,
  scanStreamWith,
  scanWith,
  CsvScanOptions,
  type ScannedTable,
  type ScanSettings,
  type TextWindow,
} from "./scanner.ts";
import { decimalAt, decimalInText, exactDigits } from "./decimal.ts";
import { fastPlan, type FastPlan } from "./fast.ts";
import {
  asCells,
  asValues,
  type Build,
  type ColumnKind,
  type FusedOptions,
  fusedRows,
  fusedValues,
  type Typing,
} from "./fused.ts";

/** The features the CSV profile allows, as a type: the phantom of its documents. */
export type CsvFeature = FeaturesOf<typeof Csv>;

/** How raw strings become typed values. The option names follow CSVW where it has one. */
export const CsvInferenceOptions = Schema.Struct({
  /**
   * `column` (the default): a column is numeric only if every non-null value
   * in it is a number, and boolean only if every one is a boolean; otherwise
   * the whole column is text, so a stray code such as `007` keeps its column's
   * other values as written too. `cell`: each value is inferred on its own, so
   * a column may mix types. A header row is left out of inference (see
   * `treatFirstRowAsHeader` on the reader options for how it is found).
   */
  inference: setting(Schema.Literals(["column", "cell"])),
  /**
   * The spellings of true and false, matched case-insensitively unless
   * `booleansCaseSensitive` is set (defaults to `["true", "false"]`). `false`
   * turns boolean inference off.
   */
  booleans: setting(
    Schema.Union([Schema.Tuple([Schema.String, Schema.String]), Schema.Literal(false)]),
  ),
  booleansCaseSensitive: setting(Schema.Boolean),
  /** The decimal separator of numbers (defaults to "."). */
  decimalChar: setting(Schema.String),
  /**
   * The digit-group separator of numbers, such as "," for `1,234.56` (none by
   * default). Groups must be three digits; ungrouped numbers still parse.
   */
  groupChar: setting(Schema.String),
  /** Read a trailing `%` as a percentage: `12%` becomes 0.12. Off by default. */
  percent: setting(Schema.Boolean),
  /** Values read as blank cells, matched exactly (defaults to `[""]`). */
  nullValues: setting(Schema.Array(Schema.String)),
  /**
   * Whether a number must hold the digits it is written with (the default,
   * `true`): a decimal a double cannot hold, such as a 20-digit ID or
   * `0.10000000000000001`, stays text rather than silently changing. `false`
   * reads every value the number grammar matches as `Number` of it, whatever
   * its digits, as d3-dsv's `autoType` and uDSV do: faster on full-precision
   * floats, which then need no check, and lossy for digits past a double's.
   */
  exactNumbers: setting(Schema.Boolean),
});
export type CsvInferenceOptions = typeof CsvInferenceOptions.Type;

/** Options for the CSV reader: the dialect, the scan options and type inference. */
export const CsvReaderOptions = Schema.Struct({
  ...CsvScanOptions.fields,
  ...CsvInferenceOptions.fields,
  /**
   * Whether the first row is the header. Unset (the default), the reader
   * sniffs it, as Python's `csv.Sniffer.has_header` does: the first row is the
   * header when there are at least two rows, every first-row value is
   * non-empty text, and at least one column's other values all infer as
   * numbers or booleans. `true` or `false` overrides the sniff, so a file
   * whose columns are all text needs `true` for its header row to be one. The
   * header row is read as text cells and left out of inference. (`readStream`
   * does not infer types, so it does not sniff: unset means no header there.)
   */
  treatFirstRowAsHeader: setting(Schema.Boolean),
  /** The CSV dialect to parse with (defaults to StandardDialect). */
  dialect: setting(CsvDialect),
  /**
   * Infer cell types from string values: numbers, booleans and null values
   * (-> blank cells), shaped by the {@link CsvInferenceOptions}. Set to false to
   * keep every value as a text cell, preserving values exactly. Defaults to
   * true.
   *
   * Inference is convenient but lossy. Only plain decimals are read as numbers
   * (`-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?`) whose digits a double holds exactly,
   * so codes such as `007`, `0x1F`, `+1` and 20-digit IDs stay text. Numbers
   * still lose their written form: `1.10` reads as 1.1 and `1e3` as 1000.
   * With `treatFirstRowAsHeader: false`, a numeric first row is read as numbers.
   */
  inferTypes: setting(Schema.Boolean),
  /** Name of the produced worksheet (defaults to "Sheet1"). */
  sheetName: setting(Schema.String),
  /**
   * A preview read: read at most this many records after `skipRows`,
   * a header row counting as one, and none of the rest of the input. When
   * the input had more, the document's metadata says so (`truncated`, see
   * `isTruncated`), so a preview never passes for the whole file. Types are
   * inferred, and the header sniffed, from the rows read. Unset reads all.
   */
  maxRows: limitSetting,
});
export type CsvReaderOptions = typeof CsvReaderOptions.Type;

/** {@link CsvInferenceOptions} with every default filled in. */
interface InferenceSettings {
  /** Whether each value is inferred on its own, rather than by column. */
  readonly byCell: boolean;
  /** The spellings of true and false, or none when booleans are not inferred. */
  readonly booleans: Option.Option<readonly [truthy: string, falsy: string]>;
  readonly booleansCaseSensitive: boolean;
  readonly decimalChar: string;
  /** The digit-group separator; an empty one is none. */
  readonly groupChar: Option.Option<string>;
  readonly percent: boolean;
  readonly nullValues: ReadonlyArray<string>;
  readonly exactNumbers: boolean;
}

/** Resolve inference options to {@link InferenceSettings}. */
const inferenceSettings = (options: CsvInferenceOptions): InferenceSettings => ({
  byCell: settingOr(options.inference, "column") === "cell",
  booleans: Option.liftPredicate(
    settingOr<readonly [string, string] | false>(options.booleans, ["true", "false"]),
    (other): other is readonly [string, string] => other !== false,
  ),
  booleansCaseSensitive: settingOr(options.booleansCaseSensitive, false),
  decimalChar: settingOr(options.decimalChar, "."),
  groupChar: Option.filter(optionOf(options.groupChar), (text) => text !== ""),
  percent: settingOr(options.percent, false),
  nullValues: settingOr(options.nullValues, [""]),
  exactNumbers: settingOr(options.exactNumbers, true),
});

/** {@link CsvReaderOptions} with every default filled in, resolved once per reader. */
interface ReaderSettings extends ScanSettings, InferenceSettings {
  readonly dialect: CsvDialect;
  /** How the header is found: sniffed when the options neither say nor provide one. */
  readonly header: FusedOptions["header"];
  readonly inferTypes: boolean;
}

/** Resolve reader options to {@link ReaderSettings}. */
const readerSettings = (options: CsvReaderOptions): ReaderSettings => {
  const scan = scanSettings(options);
  return {
    ...scan,
    ...inferenceSettings(options),
    dialect: settingOr(options.dialect, StandardDialect),
    header: Option.match(optionOf(options.treatFirstRowAsHeader), {
      onNone: () => (Option.isSome(scan.providedHeaders) ? "data" : "sniff"),
      onSome: (first) => (first ? "first" : "data"),
    }),
    inferTypes: settingOr(options.inferTypes, true),
  };
};

/**
 * The first characters of `input`, about `size` of them. Bytes are decoded only
 * that far, a character split at the end held back.
 */
const windowOf =
  (input: Content) =>
  (size: number): TextWindow => {
    if (Predicate.isTagged(input, "Text"))
      return { text: input.text.slice(0, size), whole: size >= input.text.length };
    const whole = size >= input.bytes.length;
    const decoder = new TextDecoder(textEncodingOf(input.bytes));
    return { text: decoder.decode(input.bytes.subarray(0, size), { stream: !whole }), whole };
  };

// ============================================================================
// Inference
// ============================================================================

/** A raw value's inferred type: a number, a boolean, `null` for blank, or `undefined` for text. */
// oxlint-disable-next-line effect/prefer-option-over-null -- one per cell of the file: the measured hot path (bench/csv.bench.ts)
type Inferred = number | boolean | null | undefined;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Significant digits: from the first non-zero digit to the last. */
const significantDigits = (digits: string): string => digits.replace(/^0+/, "").replace(/0+$/, "");

/**
 * Whether a double holds exactly the written digits: its shortest decimal
 * form has the same significant digits. `0.30000000000000004` does; a 20-digit
 * ID or 2^53 + 1 does not, and stays text rather than silently changing.
 */
const holdsDigits = (value: number, digits: string): boolean =>
  significantDigits(Math.abs(value).toExponential().replace(/e.*$/, "").replace(".", "")) ===
  significantDigits(digits);

const isDigit = (code: number): boolean => code >= 48 && code <= 57;

/** {@link plainDigits}: the value matched but has an exponent, so take the general path. */
const WITH_EXPONENT = -2;

/** The index past the run of digits in `raw` from `index`. */
const skipDigits = (raw: string, index: number): number => {
  let innerIndex = index;
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, run on every value that may be a number
  while (innerIndex < raw.length && isDigit(raw.charCodeAt(innerIndex))) innerIndex++;
  return innerIndex;
};

/** The index past an integer part (`0|[1-9]\d*`) at `i`, or -1 if there is none. */
const integerEnd = (raw: string, index: number): number => {
  const lead = raw.charCodeAt(index);
  if (lead === 48) return index + 1;
  return lead >= 49 && lead <= 57 ? skipDigits(raw, index) : -1;
};

/** Whether an exponent (`[eE][+-]?\d+`) runs from `index` to the end of `raw`. */
const isExponent = (raw: string, index: number): boolean => {
  const code = raw.charCodeAt(index);
  if (code !== 101 && code !== 69) return false;
  const sign = raw.charCodeAt(index + 1);
  const start = sign === 43 || sign === 45 ? index + 2 : index + 1;
  const end = skipDigits(raw, start);
  return end > start && end === raw.length;
};

/**
 * Match `raw` against the default number syntax,
 * `-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?`, without a regular expression:
 * the count of its integer and fraction digits, `-1` if it does not match, or
 * {@link WITH_EXPONENT} if it matches with an exponent.
 */
const plainDigits = (raw: string): number => {
  const sign = raw.charCodeAt(0) === 45 ? 1 : 0;
  let index = integerEnd(raw, sign);
  if (index === -1) return -1;
  let digits = index - sign;
  if (raw.charCodeAt(index) === 46) {
    const end = skipDigits(raw, index + 1);
    if (end === index + 1) return -1;
    digits += end - index - 1;
    index = end;
  }
  if (index === raw.length) return digits;
  return isExponent(raw, index) ? WITH_EXPONENT : -1;
};

/** A set of inference options, resolved: the value classifier and its null test. */
interface Classifier extends NumberTest {
  readonly classify: (raw: string) => Inferred;
  /** A value's kind (`blank` for a null spelling), without building its value. */
  readonly kind: (raw: string) => ColumnKind;
  /** Whether a value is one of the null spellings. */
  readonly isNull: (raw: string) => boolean;
  /** The boolean a (non-null) value spells, if any. */
  // oxlint-disable-next-line effect/prefer-option-over-null -- called per cell of the file (bench/csv.bench.ts)
  readonly asBoolean: (raw: string) => boolean | undefined;
}

/** The null test for a set of inference options. */
const makeNullTest = (options: InferenceSettings): ((raw: string) => boolean) => {
  const nulls = new Set(options.nullValues);
  // A set lookup hashes the string, and each scanned value is a fresh one:
  // look up only a value as long as some null spelling.
  const nullLengths = globalThis.Array.from(nulls, (name) => name.length);
  return (raw) => nullLengths.includes(raw.length) && nulls.has(raw);
};

/** The boolean a value spells, or `undefined` for any other value. */
// oxlint-disable-next-line effect/prefer-option-over-null -- called per cell of the file (bench/csv.bench.ts)
const makeBooleanTest = (options: InferenceSettings): ((raw: string) => boolean | undefined) => {
  const caseSensitive = options.booleansCaseSensitive;
  const fold = (text: string) => (caseSensitive ? text : text.toLowerCase());
  const [truthy, falsy] = Option.match(options.booleans, {
    onNone: (): ReadonlyArray<string> => [],
    onSome: (spellings) => spellings.map(fold),
  });
  // only a value as long as a spelling can be one, so most skip the fold
  const truthyLength = truthy?.length ?? -1;
  const falsyLength = falsy?.length ?? -1;
  return (raw) => {
    if (raw.length !== truthyLength && raw.length !== falsyLength) return undefined;
    const folded = fold(raw);
    return folded === truthy ? true : folded === falsy ? false : undefined;
  };
};

/** How a set of inference options reads numbers. */
interface NumberTest {
  /** Whether a value spells a number, without building the number when it can tell. */
  readonly isNumber: (raw: string) => boolean;
  /** The number a value known to spell one spells (see {@link isNumber}). */
  readonly numberOf: (raw: string) => number;
  /** The number a value spells, or `NaN` if it spells none (no value spells `NaN`). */
  readonly numberValue: (raw: string) => number;
  /** The plain decimal the text from `start` to `end` spells, read in place, else `NaN`. */
  readonly numberAt: (text: string, start: number, end: number) => number;
}

/** Whether a value can be a number: it starts with a digit or a minus sign. */
const mayBeNumber = (raw: string): boolean => {
  const first = raw.charCodeAt(0);
  return first === 45 || (first >= 48 && first <= 57);
};

/** How a set of inference options reads numbers. */
const makeNumberTest = (options: InferenceSettings): NumberTest => {
  const { decimalChar, exactNumbers } = options;
  const group = Option.map(options.groupChar, escapeRegExp);
  const integer = Option.match(group, {
    onNone: () => "0|[1-9]\\d*",
    onSome: (text) => `0|[1-9]\\d{0,2}(?:${text}\\d{3})+|[1-9]\\d*`,
  });
  const number = new RegExp(
    `^(-?)(${integer})(?:${escapeRegExp(decimalChar)}(\\d+))?(?:[eE]([+-]?\\d+))?${options.percent ? "(%?)" : "()"}$`,
  );
  const ungroup = Option.match(group, {
    onNone: () => (digits: string) => digits,
    onSome: (text) => {
      const groups = new RegExp(text, "g");
      return (digits: string) => digits.replace(groups, "");
    },
  });
  // Without a group or decimal character of its own or a percent sign, a
  // matched value is a JavaScript numeric literal, so `Number` reads it as is.
  const plain = Option.isNone(group) && decimalChar === ".";
  const fast = plain && !options.percent;
  /** The general path: the grammar as a regular expression, then the digits check. */
  // oxlint-disable-next-line effect/prefer-option-over-null -- called per cell under any non-default number option (bench/csv.bench.ts)
  const general = (raw: string): number | undefined => {
    const match = number.exec(raw);
    if (match === null) return undefined;
    const [, sign, grouped = "", frac = "", exp, pct] = match;
    const int = ungroup(grouped);
    // a percentage shifts the exponent, so `7%` parses exactly as 0.07
    const value =
      plain && !pct
        ? Number(raw)
        : Number(`${sign}${int}.${frac || "0"}e${Number(exp ?? "0") - (pct ? 2 : 0)}`);
    const exact = exp === undefined && int.length + frac.length <= exactDigits;
    return !exactNumbers || exact || holdsDigits(value, int + frac) ? value : undefined;
  };
  // In the common case a plain decimal of at most `exactDigits` digits is a
  // number with no need to build it, and a value known to be one is
  // `Number(raw)` (what `general` computes for it too).
  const isNumber = (raw: string): boolean => {
    if (!mayBeNumber(raw)) return false;
    if (!fast) return general(raw) !== undefined;
    const digits = plainDigits(raw);
    if (digits === -1) return false;
    if (digits === WITH_EXPONENT) return general(raw) !== undefined;
    // a longer decimal that a double prints back as written (a computed
    // float, say) holds its digits: the general check would agree
    return (
      digits <= exactDigits ||
      !exactNumbers ||
      !Number.isNaN(decimalAt(raw, 0, raw.length)) ||
      general(raw) !== undefined
    );
  };
  const numberOf = (raw: string): number => (fast ? Number(raw) : (general(raw) ?? Number.NaN));
  const numberValue = (raw: string): number => {
    if (fast) {
      const quick = decimalAt(raw, 0, raw.length, exactNumbers);
      if (!Number.isNaN(quick)) return quick;
    }
    return isNumber(raw) ? numberOf(raw) : Number.NaN;
  };
  const numberAt = !fast
    ? () => Number.NaN
    : exactNumbers
      ? decimalInText
      : (text: string, start: number, end: number) => decimalInText(text, start, end, false);
  return { isNumber, numberOf, numberValue, numberAt };
};

/** Build the value classifier for a set of inference options. */
const makeClassifier = (options: InferenceSettings): Classifier => {
  const isNull = makeNullTest(options);
  const asBoolean = makeBooleanTest(options);
  const numbers = makeNumberTest(options);
  const classify = (raw: string): Inferred => {
    if (isNull(raw)) return null;
    const bool = asBoolean(raw);
    if (bool !== undefined) return bool;
    const value = numbers.numberValue(raw);
    return Number.isNaN(value) ? undefined : value;
  };
  const kind = (raw: string): ColumnKind =>
    isNull(raw)
      ? "blank"
      : asBoolean(raw) !== undefined
        ? "boolean"
        : numbers.isNumber(raw)
          ? "number"
          : "text";
  // a number read in place must not be a null or boolean spelling, which
  // take precedence; with digits among those, every value goes by its string
  const spellings = [
    ...options.nullValues,
    ...Option.getOrElse(options.booleans, (): ReadonlyArray<string> => []),
  ];
  const numberAt = spellings.every((spelling) =>
    Number.isNaN(decimalAt(spelling, 0, spelling.length)),
  )
    ? numbers.numberAt
    : () => Number.NaN;
  return { ...numbers, numberAt, classify, kind, isNull, asBoolean };
};

const toCell = (raw: string, value: Inferred): SheetCell =>
  value === null
    ? cell.blank()
    : value === undefined
      ? cell.text(raw)
      : Predicate.isNumber(value)
        ? cell.number(value)
        : cell.boolean(value);

/** A value typed on its own as a row's cell: {@link toCell}'s, a plain cell where one stands for it. */
const toRowCell = (raw: string, value: Inferred): RowCell =>
  value === null
    ? cell.blank()
    : value === undefined
      ? raw
      : Predicate.isNumber(value)
        ? asCells.number(value)
        : value;

/** A value typed on its own: what {@link toCell}'s cell holds (`null` for a blank, the text for text). */
const valueOf = (raw: string, value: Inferred): CsvValue => (value === undefined ? raw : value);

const defaultClassifier = makeClassifier(inferenceSettings({}));

/** Infer a typed cell from a raw CSV string value, on its own. */
export const inferCell = (raw: string, options?: CsvInferenceOptions): SheetCell =>
  toCell(
    raw,
    (options === undefined
      ? defaultClassifier
      : makeClassifier(inferenceSettings(options))
    ).classify(raw),
  );

/**
 * Whether the first row looks like a header: at least two rows, every
 * first-row value non-empty text, and some column whose other values are all
 * typed (numbers or booleans, blanks aside).
 */
const sniffHeader = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  classify: (raw: string) => Inferred,
): boolean => {
  const [first, ...rest] = rows;
  if (first === undefined || !Array.isReadonlyArrayNonEmpty(rest)) return false;
  if (!first.every((raw) => raw.trim() !== "" && classify(raw) === undefined)) return false;
  return first.some((_, index) => {
    // a short row's missing value counts as blank
    const values = Array.filter(
      rest.map((row) => {
        const raw = row[index];
        return raw === undefined ? null : classify(raw);
      }),
      (value) => value !== null,
    );
    return Array.isReadonlyArrayNonEmpty(values) && values.every((value) => value !== undefined);
  });
};

/**
 * Type rows of raw values, by column or by cell.
 *
 * By column, a value in a column already known to be text is only checked for
 * being null (it is text either way), so a text column costs one set lookup
 * per value after its first text value.
 */
/**
 * The rows of typed cells, as plain worksheet rows (a row's cells
 * alone, standing for the row after the one before it). Each row is typed
 * whole as soon as its cells are, so the strings it came from die young (and
 * cost the collector nothing) instead of living until every row is typed.
 */
const plainRows = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  cellAt: (raw: string, col: number) => RowCell,
): Array<PlainRow> => rows.map((row) => row.map(cellAt));

/** How each value becomes a cell: typed by column or by cell, or (off) text as written. */
const cellMaker = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: ReaderSettings,
  classifier: Classifier,
): ((raw: string, col: number) => RowCell) => {
  if (!options.inferTypes) return (raw) => raw;
  const { classify } = classifier;
  if (options.byCell) return (raw) => toRowCell(raw, classify(raw));
  // By column: a first pass finds each column's kind, and a value's cell then
  // follows from its column's kind alone (a null spelling is blank, anything
  // else is read as its column's type), so no value is kept between passes.
  const kinds = columnKinds(rows, classifier);
  const cellOf = kinds.map((kind) => columnOf(kind, classifier, asCells));
  const asText = columnOf("text", classifier, asCells);
  return (raw, code) => (cellOf[code] ?? asText)(raw);
};

/** Each column's kind: the type every non-null value in it has, else text. */
const columnKinds = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  { kind }: Classifier,
): ReadonlyArray<ColumnKind> => {
  const columns: Array<ColumnKind> = [];
  // oxlint-disable-next-line effect/imperative-loops -- once per row of the file, beside the per-value loop in `classifyRow`
  for (const row of rows) classifyRow(row, kind, columns);
  return columns;
};

/** Merge one row's values into each column's kind. */
const classifyRow = (
  row: ReadonlyArray<string>,
  kindOfValue: (raw: string) => ColumnKind,
  columns: Array<ColumnKind>,
): void => {
  // oxlint-disable-next-line effect/imperative-loops -- once per value of the file: the measured hot path (bench/csv.bench.ts), where a callback per value costs
  for (let code = 0; code < row.length; code++) {
    const column = columns[code] ?? "blank";
    // a text column stays text whatever follows
    if (column === "text") continue;
    const kind = kindOfValue(row[code] ?? "");
    if (kind !== "blank") columns[code] = merge(column, kind);
  }
};

/**
 * The cell for a value of a column of `kind`: blank for a null spelling, else
 * the column's type (every non-null value of a number or boolean column is
 * one, so the reading is defined). (Sharing one cell per distinct value was
 * measured: the string hashing a lookup needs costs more than the cells it
 * saves.)
 */
const columnOf = <A>(
  kind: ColumnKind,
  { isNull, asBoolean, numberOf }: Classifier,
  build: Build<A>,
): ((raw: string) => A) => {
  const typed =
    kind === "number"
      ? (raw: string) => build.number(numberOf(raw))
      : kind === "boolean"
        ? (raw: string) => build.boolean(asBoolean(raw) ?? false)
        : build.text;
  return (raw) => (isNull(raw) ? build.blank() : typed(raw));
};

/** A column's kind once it also holds a value of `kind`. */
const merge = (column: ColumnKind, kind: ColumnKind): ColumnKind =>
  column === "blank" || column === kind ? kind : "text";

// ============================================================================
// Reader
// ============================================================================

const stripBom = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/**
 * The reader's one-pass read for these options (`fused.ts`), or none when
 * they need the general path: a dialect or option the fast scanner leaves to
 * the grammar, provided headers, or header validation.
 */
const fusedRead = <A>(
  options: ReaderSettings,
  classifier: Classifier,
  pass: (text: string, plan: FastPlan, options: FusedOptions, typing: Typing) => Option.Option<A>,
): Option.Option<(text: string) => Option.Option<A>> => {
  if (Option.isSome(options.providedHeaders) || options.validateHeaders) return Option.none();
  const fusedOptions: FusedOptions = {
    header: options.header,
    inferTypes: options.inferTypes,
    byCell: options.byCell,
    checkWidths: !options.allowVariableColumns,
  };
  const typing: Typing = {
    ...classifier,
    cellOf: (raw) => toRowCell(raw, classifier.classify(raw)),
    valueOf: (raw) => valueOf(raw, classifier.classify(raw)),
    booleanOf: (raw) => classifier.asBoolean(raw) ?? false,
    isBoolean: (raw) => classifier.asBoolean(raw) !== undefined,
  };
  return Option.map(
    fastPlan(options.dialect, options),
    (plan) => (text: string) => pass(text, plan, fusedOptions, typing),
  );
};

/**
 * Scan the whole text, then find its header: the scan's (`treatFirstRowAsHeader`,
 * `providedHeaders`), or, with neither set, the first row when it sniffs as one.
 */
const scanTable = (
  text: string,
  options: ReaderSettings,
  classifier: Classifier,
): Effect.Effect<ScannedTable, DocumentParseError> =>
  // a header to sniff: scan headerless, then sniff from the types
  Effect.map(scanWith(text, options.dialect, options), (scanned) => {
    const first = scanned.rows[0];
    // the rest copied out only when the sniff takes the first row
    return options.header === "sniff" &&
      first !== undefined &&
      sniffHeader(scanned.rows, classifier.classify)
      ? { headers: Option.some(first), rows: scanned.rows.slice(1) }
      : scanned;
  });

/** Create a CSV Reader with the given options baked in. */
export const makeCsvReader = (given: CsvReaderOptions = {}): Reader<CsvFeature> => {
  const options = checked(CsvReaderOptions, given);
  const settings = readerSettings(options);
  const sheetName = settingOr(options.sheetName, "Sheet1");
  const classifier = makeClassifier(settings);

  // the one-pass read (fused.ts), for the options it covers
  const fused = fusedRead(settings, classifier, fusedRows);
  // the reader typed every cell itself (plain cells, finite numbers, blanks
  // as nodes): its rows are taken unchecked, as its profile is by `trustAs`
  const asDocument = (rows: ReadonlyArray<PlainRow>): Doc<CsvFeature> =>
    trustAs<CsvFeature>(document([worksheetOfTrustedRows(sheetName, rows)]));

  /** A preview read: the first `maxRows` records only, the document marked when more followed. */
  const readFirst = (
    input: Content,
    maxRows: number,
  ): Effect.Effect<Doc<CsvFeature>, DocumentParseError> =>
    Effect.suspend(() => {
      const records = Math.max(0, Math.floor(maxRows));
      const prefix = csvPrefix(windowOf(input), settings.dialect, settings, records);
      const doc = Effect.map(readAll(textContent(prefix.text)), (whole) =>
        prefix.more ? markTruncated(whole, { maxRows, sheets: [sheetName] }) : whole,
      );
      const diagnostics = Option.toArray(undecodable("csv", input, prefix.text));
      return Effect.andThen(logDiagnostics(diagnostics), doc);
    });

  const read = (input: Content): Effect.Effect<Doc<CsvFeature>, DocumentParseError> =>
    Option.match(optionOf(options.maxRows), {
      onNone: () => readAll(input),
      onSome: (maxRows) => readFirst(input, maxRows),
    });

  const readAll = (input: Content): Effect.Effect<Doc<CsvFeature>, DocumentParseError> =>
    withText("csv", input, (source) =>
      Option.match(
        Option.flatMap(fused, (one) => one(stripBom(source))),
        {
          onSome: (rows) => Effect.succeed(asDocument(rows)),
          onNone: () => generalRead(source),
        },
      ),
    );

  /** The general path: scan, then type by column, then build. */
  const generalRead = (source: string): Effect.Effect<Doc<CsvFeature>, DocumentParseError> =>
    pipe(
      scanTable(source, settings, classifier),
      Effect.map(({ headers, rows }) => {
        const body = plainRows(rows, cellMaker(rows, settings, classifier));
        return asDocument(
          Option.match(headers, {
            onNone: () => body,
            onSome: (names) => [names.slice(), ...body],
          }),
        );
      }),
    );

  const readStream = (input: Content): Stream.Stream<ReadonlyArray<string>, DocumentParseError> =>
    Stream.unwrap(
      withText("csv", input, (source) =>
        Effect.succeed(scanStreamWith(Stream.make(source), settings.dialect, settings)),
      ),
    );

  return makeReader({ format: "csv", profile: Csv, read, readStream: Option.some(readStream) });
};

/** A typed CSV value, as {@link readCsvRows} returns it: `null` for a null spelling. */
// oxlint-disable-next-line effect/prefer-option-over-null -- one per cell of the file, and the plain value a caller asks for: an `Option` each would cost more than the read (bench/csv.bench.ts)
export type CsvValue = string | number | boolean | null;

/** A CSV table of typed values: its header row, if it has one, and its data rows. */
export interface CsvRows {
  readonly headers: Option.Option<ReadonlyArray<string>>;
  readonly rows: ReadonlyArray<ReadonlyArray<CsvValue>>;
}

/**
 * Read CSV text into rows of typed values: the table `read` builds a
 * document of, as plain values (strings, numbers, booleans, `null` for a
 * null spelling) for code that wants rows rather than a document, the way
 * d3-dsv's `autoType` or Papa Parse's `dynamicTyping` return them. It takes
 * the reader's options and finds the header and every value's type as `read`
 * does (a value here is the `value` of the cell `read` gives, `null` for a
 * blank and the text itself for a text cell); `inferTypes: false` keeps every
 * value a string. Fails with the reader's `DocumentParseError`s.
 *
 * @example
 * ```ts
 * import { readCsvRows } from "@thomasfosterau/effect-document/Csv"
 * import * as Effect from "effect/Effect"
 *
 * Effect.runSync(readCsvRows("name,age\nada,36\n"))
 * // { headers: Option.some(["name", "age"]), rows: [["ada", 36]] }
 * ```
 */
export const readCsvRows = (
  text: string,
  options: CsvReaderOptions = {},
): Effect.Effect<CsvRows, DocumentParseError> =>
  Effect.suspend(() => {
    const settings = readerSettings(options);
    const classifier = makeClassifier(settings);
    const source = stripBom(text);
    return Option.match(
      Option.flatMap(fusedRead(settings, classifier, fusedValues), (one) => one(source)),
      {
        onSome: (table) => Effect.succeed(table),
        onNone: () => generalRows(source, settings, classifier),
      },
    );
  });

/** {@link readCsvRows} by the general path: scan, find the header and column kinds, then type. */
const generalRows = (
  text: string,
  options: ReaderSettings,
  classifier: Classifier,
): Effect.Effect<CsvRows, DocumentParseError> =>
  Effect.map(scanTable(text, options, classifier), ({ headers, rows }) => ({
    headers,
    rows: typedValues(rows, options, classifier),
  }));

/** The rows' values typed as the reader types its cells. */
const typedValues = (
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: ReaderSettings,
  classifier: Classifier,
): ReadonlyArray<ReadonlyArray<CsvValue>> => {
  if (!options.inferTypes) return rows;
  const { classify } = classifier;
  if (options.byCell) return rows.map((row) => row.map((raw) => valueOf(raw, classify(raw))));
  const kinds = columnKinds(rows, classifier);
  const columnValue = kinds.map((kind) => columnOf(kind, classifier, asValues));
  const asText = columnOf("text", classifier, asValues);
  return rows.map((row) => row.map((raw, index) => (columnValue[index] ?? asText)(raw)));
};

/** A CSV reader, as a service: a program that depends on it can have one provided. */
export class CsvReader extends Context.Service<CsvReader, Reader<CsvFeature>>()(
  "@thomasfosterau/effect-document/CsvReader",
) {
  /** The CSV reader with its default options. */
  static readonly layer = Layer.sync(CsvReader, () => makeCsvReader());

  /** A CSV reader with `options`. */
  static readonly layerWith = (options: CsvReaderOptions): Layer.Layer<CsvReader> =>
    Layer.sync(CsvReader, () => makeCsvReader(options));
}
