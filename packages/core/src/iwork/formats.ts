/**
 * A Numbers cell's format as an Excel format code, following numbers-parser
 * (MIT). Excel can't say everything Numbers can: a code may depend on the
 * cell's value (Numbers shows as many decimals as it has), and one that shows
 * the value otherwise than Numbers does is marked as such.
 */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import { uuidOf } from "./layout.ts";
import { embedded, embeddedAll, type Objects } from "./objects.ts";
import { decodeUtf8, type Field, getBytes, getDouble, parseMessage } from "./protobuf.ts";
import { FIELDS, TYPE_IDS } from "./schema.generated.ts";
import { isVarint, varintOr0 } from "./varint.ts";

const FORMAT = FIELDS["TSK.FormatStructArchive"];
const CUSTOM = FIELDS["TSK.CustomFormatArchive"];
const CONDITION = FIELDS["TSK.CustomFormatArchive.Condition"];
const CUSTOM_LIST = FIELDS["TSK.CustomFormatListArchive"];

/** The message type of the document's custom formats. */
export const FORMAT_TYPES: ReadonlySet<number> = new Set(TYPE_IDS["TSK.CustomFormatListArchive"]);

/** How a value is shown. */
export interface Shown {
  /** The Excel format code; none for the format Excel gives a value without one. */
  readonly code: Option.Option<string>;
  /** Whether Excel shows with it what Numbers does. */
  readonly exact: boolean;
}

/** How a cell with some format shows a value: a number, a duration in days, or 0 for a date or text. */
export type CellFormat = (value: number) => Shown;

const exactly = (code: string): Shown => ({ code: Option.some(code), exact: true });
const roughly = (code: string): Shown => ({ code: Option.some(code), exact: false });
const UNSHOWN: Shown = { code: Option.none(), exact: false };

const always =
  (shown: Shown): CellFormat =>
  () =>
    shown;

const textAt = (fields: ReadonlyArray<Field>, count: number): string =>
  Option.match(getBytes(fields, count), { onNone: () => "", onSome: decodeUtf8 });

/** Text as a literal of a format code. */
const literal = (text: string): string =>
  text === "" ? "" : `"${text.replaceAll('"', String.raw`"\""`)}"`;

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

/** `decimal_places` from here on are as many as the value has. */
const AUTOMATIC_PLACES = 253;
/** The significant digits Numbers shows at most. */
const PRECISION = 15;
/** The most decimals an Excel format code can have. */
const MAX_PLACES = 30;

/** How many decimals a value has, of its {@link PRECISION} significant digits. */
const placesOf = (value: number): number => {
  if (value === 0 || !Number.isFinite(value)) return 0;
  const places = PRECISION - 1 - Math.floor(Math.log10(Math.abs(value)));
  if (places <= 0) return 0;
  const digits = value.toFixed(Math.min(places, MAX_PLACES));
  return digits.replace(/0+$/, "").length - digits.indexOf(".") - 1;
};

/** `code` with the decimals of a format, or those of `value`. */
const withPlaces = (code: string, format: ReadonlyArray<Field>, value: number): string => {
  const set = varintOr0(format, FORMAT.decimal_places);
  const places = set >= AUTOMATIC_PLACES ? placesOf(value) : Math.min(set, MAX_PLACES);
  return places === 0 ? code : `${code}.${"0".repeat(places)}`;
};

const isAutomatic = (format: ReadonlyArray<Field>): boolean =>
  varintOr0(format, FORMAT.decimal_places) >= AUTOMATIC_PLACES;

/** The sections for positive and negative numbers, by `negative_style`: a minus, red, in parentheses or both. */
const withNegatives = (code: string, style: number, prefix = ""): string =>
  Match.value(style).pipe(
    Match.when(0, () => `${prefix}${code}`),
    Match.when(1, () => `${prefix}${code};[Red]${prefix}${code}`),
    Match.when(2, () => `${prefix}${code};${prefix}(${code})`),
    Match.orElse(() => `${prefix}${code};[Red]${prefix}(${code})`),
  );

const integerCode = (format: ReadonlyArray<Field>): string =>
  isVarint(format, FORMAT.show_thousands_separator, 1) ? "#,##0" : "0";

const decimalFormat = (format: ReadonlyArray<Field>): Option.Option<CellFormat> => {
  const style = varintOr0(format, FORMAT.negative_style);
  const integer = integerCode(format);
  return isAutomatic(format) && style === 0 && integer === "0"
    ? Option.none()
    : Option.some((value) => exactly(withNegatives(withPlaces(integer, format, value), style)));
};

const percentFormat =
  (format: ReadonlyArray<Field>): CellFormat =>
  (value) =>
    exactly(
      withNegatives(
        `${withPlaces(integerCode(format), format, value * 100)}%`,
        varintOr0(format, FORMAT.negative_style),
      ),
    );

/** What Numbers writes before an amount: a symbol where US English has one, or the code and a space. */
const currencySign = (currency: string): string => {
  if (!/^[A-Z]{3}$/i.test(currency)) return currency === "" ? "" : `${currency}\u00A0`;
  const sign = new Intl.NumberFormat("en-US", { style: "currency", currency })
    .formatToParts(0)
    .find((part) => part.type === "currency");
  return sign === undefined || sign.value === currency ? `${currency}\u00A0` : sign.value;
};

const signCode = (currency: string): string => {
  const sign = currencySign(currency);
  return /^[^\]-]+$/.test(sign) ? `[$${sign}]` : literal(sign);
};

const currencyFormat = (format: ReadonlyArray<Field>): CellFormat => {
  const sign = signCode(textAt(format, FORMAT.currency_code));
  const accounting = isVarint(format, FORMAT.use_accounting_style, 1);
  const style = varintOr0(format, FORMAT.negative_style);
  return (value) => {
    const code = withPlaces(integerCode(format), format, value);
    // accounting: the sign at the cell's start, negative amounts in parentheses
    return exactly(
      accounting
        ? withNegatives(code, style % 2 === 1 ? 3 : 2, `${sign}* `)
        : withNegatives(code, style, sign),
    );
  };
};

const scientificFormat =
  (format: ReadonlyArray<Field>): CellFormat =>
  (value) => {
    const mantissa = Number(value.toExponential(PRECISION - 1).split("e")[0]);
    return exactly(`${withPlaces("0", format, mantissa)}E+00`);
  };

/** `fraction_accuracy` is a denominator, or the negative of its most digits. */
const fractionCode = (format: ReadonlyArray<Field>): string => {
  const accuracy = varintOr0(format, FORMAT.fraction_accuracy) | 0;
  if (accuracy > 0) return `# ${"?".repeat(String(accuracy).length)}/${accuracy}`;
  const digits = "?".repeat(Math.max(1, Math.min(3, -accuracy)));
  return `# ${digits}/${digits}`;
};

/** Numbers in another base: Excel has only base 10. */
const baseFormat = (format: ReadonlyArray<Field>): Shown =>
  isVarint(format, FORMAT.base, 10)
    ? exactly("0".repeat(Math.max(1, Math.min(MAX_PLACES, varintOr0(format, FORMAT.base_places)))))
    : UNSHOWN;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** The fields of a Unicode date pattern that Excel has, but for the hours and fractions of a second. */
const DATE_FIELDS = new Map([
  ["y", "yyyy"],
  ["yy", "yy"],
  ["yyyy", "yyyy"],
  ["M", "m"],
  ["MM", "mm"],
  ["MMM", "mmm"],
  ["MMMM", "mmmm"],
  ["MMMMM", "mmmmm"],
  ["d", "d"],
  ["dd", "dd"],
  ["E", "ddd"],
  ["EE", "ddd"],
  ["EEE", "ddd"],
  ["EEEE", "dddd"],
  ["m", "m"],
  ["mm", "mm"],
  ["s", "s"],
  ["ss", "ss"],
  ["a", "AM/PM"],
]);

/** A part of a pattern: a field, or the text between fields. */
interface PatternPart {
  readonly field: Option.Option<string>;
  readonly text: string;
}

/** `''` is an apostrophe, and text between apostrophes stands for itself. */
const PATTERN =
  /''|'(?<quoted>(?:[^']|'')*)'?|(?<field>(?<letter>[A-Za-z])\k<letter>*)|(?<other>[^])/g;

const patternParts = (pattern: string): ReadonlyArray<PatternPart> =>
  globalThis.Array.from(pattern.matchAll(PATTERN), ({ groups = {} }) => ({
    field: Option.fromUndefinedOr(groups["field"]),
    text: groups["other"] ?? groups["quoted"]?.replaceAll("''", "'") ?? "'",
  }));

/** Whether Excel reads `m` or `mm` as minutes here: after an hour, or before a second. */
const besideTime = (fields: ReadonlyArray<string>, index: number): boolean =>
  /^h/i.test(fields[index - 1] ?? "") || (fields[index + 1] ?? "").startsWith("s");

/** A Unicode date pattern as a format code; none when it has a field Excel hasn't. */
const dateCode = (pattern: string): Option.Option<string> => {
  const parts = patternParts(pattern);
  const fields = parts.flatMap((part) => Option.toArray(part.field));
  const halves = fields.includes("a");
  const codeOf = (field: string, position: number, before: string): Option.Option<string> => {
    // Excel has 24 hours, or 12 with AM and PM, which it needs beside them
    if (/^(?:HH?|hh?)$/.test(field) && halves === field.startsWith("h"))
      return Option.some(field.toLowerCase());
    if (/^S+$/.test(field) && before.endsWith("."))
      return Option.some("0".repeat(Math.min(3, field.length)));
    if (/^mm?$/i.test(field) && besideTime(fields, position) !== field.startsWith("m"))
      return Option.none();
    return Option.fromUndefinedOr(DATE_FIELDS.get(field));
  };
  const codes: Array<string> = [];
  let index = 0;
  for (const { field, text } of parts) {
    if (Option.isNone(field)) {
      codes.push(/^[-/:., ]$/.test(text) ? text : literal(text));
      continue;
    }
    const code = codeOf(field.value, index++, codes.at(-1) ?? "");
    if (Option.isNone(code)) return Option.none();
    codes.push(code.value);
  }
  return Option.some(codes.join(""));
};

const dateFormat = (pattern: string): Option.Option<CellFormat> =>
  pattern === ""
    ? Option.none()
    : Option.some(
        always(Option.match(dateCode(pattern), { onNone: () => UNSHOWN, onSome: exactly })),
      );

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

/** The units of a duration, each from its number in the file; larger units have smaller ones. */
const DAY = 2;
const HOUR = 4;
const MINUTE = 8;
const SECOND = 16;
const MILLISECOND = 32;

/** The seconds in each unit, the largest first, and its number. */
const UNITS: ReadonlyArray<readonly [seconds: number, unit: number]> = [
  [604_800, 1],
  [86_400, DAY],
  [3600, HOUR],
  [60, MINUTE],
  [1, SECOND],
];

/** The largest unit whose seconds fit; milliseconds when none do. */
const unitOf = (fits: (unit: number) => boolean): number =>
  Option.match(
    Array.findFirst(UNITS, ([size]) => fits(size)),
    { onNone: () => MILLISECOND, onSome: ([, unit]) => unit },
  );

/** The units a duration is shown in when they are chosen by its value: from its largest to its last that isn't 0. */
const automaticUnits = (seconds: number): readonly [largest: number, smallest: number] => {
  if (seconds === 0) return [DAY, DAY];
  return [unitOf((size) => Math.abs(seconds) >= size), unitOf((size) => seconds % size === 0)];
};

/** Hours, minutes and seconds in a style: `1:02:03`, `1h 2m 3s` or `1 hour 2 minutes 3 seconds`. */
const clockCode = (largest: number, smallest: number, style: number, seconds: number): string => {
  const units = [
    { unit: HOUR, letter: "h", name: "hour", count: seconds / 3600 },
    { unit: MINUTE, letter: "m", name: "minute", count: (seconds / 60) % 60 },
    { unit: SECOND, letter: "s", name: "second", count: seconds % 60 },
  ].filter(({ unit }) => unit >= largest && unit <= smallest);
  const thousandths = smallest === MILLISECOND ? ".000" : "";
  const alone = units.length === 1 && thousandths === "";
  return units
    .map(({ unit, letter, name, count }, index) => {
      // two digits, but for the hours and a unit alone
      const digits = style === 0 && unit !== HOUR && !alone ? letter.repeat(2) : letter;
      const code = `${index === 0 ? `[${digits}]` : digits}${unit === SECOND ? thousandths : ""}`;
      if (style === 0) return code;
      const singular = Math.trunc(count) === 1 && (unit !== SECOND || thousandths === "");
      return `${code}${literal(style === 1 ? letter : ` ${name}${singular ? "" : "s"}`)}`;
    })
    .join(style === 0 ? ":" : " ");
};

const dayCode = (style: number, days: number): string =>
  Match.value(style).pipe(
    Match.when(0, () => "0"),
    Match.when(1, () => '0"d"'),
    Match.orElse(() => (days === 1 ? '0" day"' : '0" days"')),
  );

/** Excel counts hours, minutes and seconds past a day, but not days or weeks: they are shown as hours, or as days alone. */
const durationFormat = (format: ReadonlyArray<Field>): CellFormat => {
  const style = varintOr0(format, FORMAT.duration_style);
  const set = [
    varintOr0(format, FORMAT.duration_unit_largest),
    varintOr0(format, FORMAT.duration_unit_smallest),
  ] as const;
  const automatic = isVarint(format, FORMAT.use_automatic_duration_units, 1);
  return (days) => {
    // to a millisecond: the days are a rounded quotient
    const seconds = Math.round(days * 86_400_000) / 1000;
    const [largest, smallest] = automatic ? automaticUnits(seconds) : set;
    if (smallest <= DAY) return (largest === DAY ? exactly : roughly)(dayCode(style, days));
    if (largest === MILLISECOND) return roughly("[s].000");
    const code = clockCode(Math.max(HOUR, largest), smallest, style, seconds);
    // "1s 1ms" is written "1.001s"
    return largest >= HOUR && (style === 0 || smallest < MILLISECOND)
      ? exactly(code)
      : roughly(code);
  };
};

// ---------------------------------------------------------------------------
// Custom formats
// ---------------------------------------------------------------------------

/** What stands for the fraction in a custom number format, and for the text in a text one. */
const FRACTION_MARK = "\uE420";
const TEXT_MARK = "\uE421";

const CUSTOM_PART =
  /''|'(?<quoted>(?:[^']|'')*)'?|(?<digits>[#0.,]*[#0][#0.,]*(?:E\+?0+)?)|(?<other>[^])/g;

/** A run of `count` digits: the `zeros` nearest the point show a 0 where the number has no digit, the others a space. */
const padding = (count: number, zeros: number): string =>
  "?".repeat(Math.max(0, count - zeros)) + "0".repeat(Math.min(count, zeros));

const grouped = (digits: string): string =>
  digits.padStart(4, "#").replace(/(?<=.)(?=(?:.{3})+$)/g, ",");

/** A custom format's digits (`#,###.00`) for a value already scaled. */
const digitsCode = (format: ReadonlyArray<Field>, digits: string, value: number): string => {
  const [integer = "", decimals = ""] = digits.replaceAll(",", "").split(".");
  const shownZeros = varintOr0(format, FORMAT.num_nonspace_decimal_digits);
  const spaced = decimals.startsWith("0") && shownZeros === 0;
  const whole = integer.startsWith("0")
    ? padding(integer.length, varintOr0(format, FORMAT.num_nonspace_integer_digits))
    : // a 0 before the point, unless the decimals are padded with spaces
      spaced
      ? "#"
      : "0";
  const start = isVarint(format, FORMAT.show_thousands_separator, 1) ? grouped(whole) : whole;
  if (decimals === "") return start;
  if (decimals.startsWith("#")) {
    // Excel would leave the point of a whole number
    const places = Math.min(placesOf(value), decimals.length);
    return Number(value.toFixed(places)) % 1 === 0 ? start : `${start}.${decimals}`;
  }
  const fraction =
    integer === ""
      ? "0".repeat(decimals.length)
      : globalThis.Array.from(padding(decimals.length, shownZeros)).toReversed().join("");
  return `${start}.${fraction}`;
};

/** The code of a custom format's number: its digits, the commas that scale it, and its exponent. */
const numberCode = (
  format: ReadonlyArray<Field>,
  number: string,
  value: number,
  commas: string,
): string => {
  const [digits = "", exponent] = number.split("E");
  return exponent === undefined
    ? `${digitsCode(format, digits, value)}${commas}`
    : `${digits.replaceAll(",", "")}${commas}E+${exponent.replace("+", "")}`;
};

/** The commas that divide by a custom format's scale, a power of a thousand; none for another scale. */
const scaleCode = (scale: number, percent: boolean): Option.Option<string> => {
  if (scale === 1 || (percent && scale === 100)) return Option.some("");
  const thousands = -Math.log10(scale) / 3;
  const whole = Math.round(thousands);
  return whole > 0 && Math.abs(thousands - whole) < 1e-9
    ? Option.some(",".repeat(whole))
    : Option.none();
};

/** The code of a custom number format, or of one of its rules; none when Excel can't scale as it does. */
const customCode = (
  format: ReadonlyArray<Field>,
  value: number,
  currency: string,
): Option.Option<string> => {
  const parts = globalThis.Array.from(
    textAt(format, FORMAT.custom_format_string).matchAll(CUSTOM_PART),
    ({ groups = {} }) => groups,
  );
  const percent = parts.some(({ other }) => other === "%");
  const scale = Option.getOrElse(getDouble(format, FORMAT.scale_factor), () => 1);
  const number = parts.findIndex(({ digits }) => digits !== undefined);
  const codeOf = (part: (typeof parts)[number]): string =>
    Match.value(part["other"] ?? "").pipe(
      Match.when("%", () => "%"),
      Match.when("\u00A4", (sign) => (currency === "" ? literal(sign) : signCode(currency))),
      Match.when(FRACTION_MARK, () => fractionCode(format)),
      Match.orElse((other) =>
        literal(
          part["quoted"]?.replaceAll("''", "'") ?? part["digits"] ?? (other === "" ? "'" : other),
        ),
      ),
    );
  return Option.map(number < 0 ? Option.some("") : scaleCode(scale, percent), (commas) => {
    const code = parts
      .map((part, index) =>
        index === number
          ? numberCode(format, part["digits"] ?? "", value * (percent ? 100 : scale), commas)
          : codeOf(part),
      )
      .join("");
    return code === "" ? '""' : code;
  });
};

/** `condition_type`, as an Excel operator. */
const OPERATORS = ["=", "<", "<=", ">", ">="];

/** A custom format's rule: what values it is for, and their format. */
interface Rule {
  readonly operator: string;
  readonly limit: number;
  readonly format: ReadonlyArray<Field>;
}

const ruleOf = (condition: ReadonlyArray<Field>): Rule => ({
  operator: OPERATORS[varintOr0(condition, CONDITION.condition_type)] ?? "",
  limit: Option.getOrElse(getDouble(condition, CONDITION.condition_value_dbl), () => 0),
  format: embedded(condition, CONDITION.condition_format),
});

const holds = ({ operator, limit }: Rule, value: number): boolean =>
  (operator.includes("=") && value === limit) ||
  (operator.includes("<") && value < limit) ||
  (operator.includes(">") && value > limit);

/** One section for each rule, its condition before it, and one for the default: Excel has two conditions at most. */
const conditionalSections = (
  rules: ReadonlyArray<Rule>,
  codeOf: (rule: Option.Option<Rule>) => Option.Option<string>,
): Option.Option<string> =>
  Option.map(
    Option.all([
      ...rules.map((rule) =>
        Option.map(codeOf(Option.some(rule)), (code) => `[${rule.operator}${rule.limit}]${code}`),
      ),
      codeOf(Option.none()),
    ]),
    (codes) => codes.join(";"),
  );

/** A custom number format. A rule's own format shows no minus, as Excel's section for negative numbers doesn't. */
const customNumberFormat = (
  custom: ReadonlyArray<Field>,
  format: ReadonlyArray<Field>,
): CellFormat => {
  const own = embedded(custom, CUSTOM.default_format);
  const currency = textAt(own, FORMAT.currency_code) || textAt(format, FORMAT.currency_code);
  const rules = embeddedAll(custom, CUSTOM.conditions).map(ruleOf);
  const ruleFor = (value: number) => Array.findFirst(rules, (rule) => holds(rule, value));
  const bySign = Array.isReadonlyArrayNonEmpty(rules) && rules.every((rule) => rule.limit === 0);
  return (value) => {
    const codeOf = (rule: Option.Option<Rule>): Option.Option<string> =>
      customCode(
        Option.match(rule, { onNone: () => own, onSome: (result) => result.format }),
        value,
        currency,
      );
    if (bySign) {
      const below = ruleFor(-1);
      const sections = Option.all([
        codeOf(ruleFor(1)),
        Option.map(codeOf(below), (code) => (Option.isNone(below) ? `-${code}` : code)),
        codeOf(ruleFor(0)),
      ]);
      return Option.match(sections, {
        onNone: () => UNSHOWN,
        onSome: (codes) => exactly(codes.join(";")),
      });
    }
    const rule = ruleFor(value);
    const signless = Option.isSome(rule) && value < 0;
    const code =
      rules.length > 2 || signless
        ? Option.map(codeOf(rule), (character) =>
            Option.isSome(rule) ? `${character};${character}` : character,
          )
        : conditionalSections(rules, codeOf);
    return Option.match(code, {
      onNone: () => UNSHOWN,
      // the format of this value alone, not of another the cell may come to hold
      onSome: rules.length > 2 || signless ? roughly : exactly,
    });
  };
};

const textFormat = (pattern: string): Option.Option<CellFormat> =>
  pattern === "" || pattern === TEXT_MARK
    ? Option.none()
    : Option.some(always(exactly(pattern.split(TEXT_MARK).map(literal).join("@"))));

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

/** `format_type`, for the formats that change how Excel would show a value. */
const KIND = {
  decimal: 256,
  currency: 257,
  percent: 258,
  scientific: 259,
  date: 261,
  fraction: 262,
  duration: 268,
  base: 269,
  customNumber: 270,
  customText: 271,
  customDate: 272,
  customCurrency: 274,
} as const;

/**
 * A reader of the cell formats (`TSK.FormatStructArchive`) of a document: none
 * for one that shows a value as Excel does without a format.
 */
export const makeFormatReader = (
  objects: Objects,
): ((format: ReadonlyArray<Field>) => Option.Option<CellFormat>) => {
  const customs = new Map(
    globalThis.Array.from(objects.values())
      .flatMap((object) => object.messages.filter((message) => FORMAT_TYPES.has(message.type)))
      .flatMap((message) => {
        const list = parseMessage(message.payload);
        const formats = embeddedAll(list, CUSTOM_LIST.custom_formats);
        return Array.zip(embeddedAll(list, CUSTOM_LIST.uuids).map(uuidOf), formats);
      })
      .flatMap(([id, custom]) => Option.toArray(Option.map(id, (key) => [key, custom] as const))),
  );
  const customOf = (format: ReadonlyArray<Field>): ReadonlyArray<Field> =>
    Option.getOrElse(
      Option.flatMapNullishOr(uuidOf(embedded(format, FORMAT.custom_uid)), (id) => customs.get(id)),
      () => embedded(format, FORMAT.custom_format),
    );
  const customPattern = (format: ReadonlyArray<Field>): string =>
    textAt(embedded(customOf(format), CUSTOM.default_format), FORMAT.custom_format_string);
  return (format) =>
    Match.value(varintOr0(format, FORMAT.format_type)).pipe(
      Match.when(KIND.decimal, () => decimalFormat(format)),
      Match.when(KIND.currency, () => Option.some(currencyFormat(format))),
      Match.when(KIND.percent, () => Option.some(percentFormat(format))),
      Match.when(KIND.scientific, () => Option.some(scientificFormat(format))),
      Match.when(KIND.date, () => dateFormat(textAt(format, FORMAT.date_time_format))),
      Match.when(KIND.fraction, () => Option.some(always(exactly(fractionCode(format))))),
      Match.when(KIND.duration, () => Option.some(durationFormat(format))),
      Match.when(KIND.base, () => Option.some(always(baseFormat(format)))),
      Match.whenOr(KIND.customNumber, KIND.customCurrency, () =>
        Option.some(customNumberFormat(customOf(format), format)),
      ),
      Match.when(KIND.customText, () => textFormat(customPattern(format))),
      Match.when(KIND.customDate, () => dateFormat(customPattern(format))),
      Match.orElse(() => Option.none()),
    );
};
