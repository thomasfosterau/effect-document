/**
 * The text a spreadsheet displays for a value in a number format (`0.00%`,
 * `d mmm yyyy`, `[Red](#,##0);-`): Excel's format codes, in US English. The
 * colours a code names, the padding `*x` repeats and the width of `_x` (a
 * space here) are the cell's business, not its text's.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { FormulaResult, SheetCell } from "./ast.ts";
import { cellToText } from "./document.ts";

// ============================================================================
// Format codes
// ============================================================================

/** A piece of a format code. */
type Token =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "digit"; readonly text: string }
  | { readonly kind: "point" | "comma" | "percent" | "slash" | "separator"; readonly text: string }
  | { readonly kind: "exponent"; readonly text: string }
  | { readonly kind: "general" | "value"; readonly text: string }
  | { readonly kind: "date" | "elapsed" | "half" | "fraction"; readonly text: string }
  | { readonly kind: "condition"; readonly text: string };

const PATTERN = new RegExp(
  [
    String.raw`"(?<quoted>[^"]*)"?`,
    String.raw`\\(?<escaped>.?)`,
    String.raw`_(?<space>.?)`,
    String.raw`\*(?<fill>.?)`,
    String.raw`\[(?<elapsed>h+|m+|s+)\]`,
    String.raw`\[\$(?<currency>[^\]-]*)[^\]]*\]`,
    String.raw`\[(?<condition>[<>=]+\s*-?[\d.]+(?:e[+-]?\d+)?)\]`,
    String.raw`(?<ignored>\[[^\]]*\])`,
    String.raw`(?<general>general)`,
    String.raw`(?<half>am/pm|a/p)`,
    String.raw`(?<exponent>e[+-])`,
    String.raw`(?<date>y+|m+|d+|h+|s+|e+)`,
    String.raw`(?<digit>[0#?])`,
    String.raw`(?<point>\.)`,
    String.raw`(?<comma>,)`,
    String.raw`(?<percent>%)`,
    String.raw`(?<slash>/)`,
    String.raw`(?<separator>;)`,
    String.raw`(?<value>@)`,
    String.raw`(?<other>[^])`,
  ].join("|"),
  "giu",
);

const KINDS = [
  "elapsed",
  "condition",
  "general",
  "half",
  "exponent",
  "date",
  "digit",
  "point",
  "comma",
  "percent",
  "slash",
  "separator",
  "value",
] as const;

const literal = (text: string): Token => ({ kind: "literal", text });

const tokensOf = (code: string): ReadonlyArray<Token> =>
  globalThis.Array.from(code.matchAll(PATTERN), ({ groups = {} }): Token => {
    const kind = KINDS.find((key) => groups[key] !== undefined);
    if (kind !== undefined) return { kind, text: groups[kind] ?? "" };
    return literal(
      groups["space"] === undefined
        ? (groups["quoted"] ?? groups["escaped"] ?? groups["currency"] ?? groups["other"] ?? "")
        : " ",
    );
  });

/** A section of a code (`positive;negative;zero;text`). */
interface Section {
  readonly tokens: ReadonlyArray<Token>;
  /** The values it is for, where it says so (`[>=100]`). */
  readonly condition: Option.Option<(value: number) => boolean>;
}

const COMPARE = new Map<string, (a: number, b: number) => boolean>([
  ["<", (left, right) => left < right],
  ["<=", (left, right) => left <= right],
  [">", (left, right) => left > right],
  [">=", (left, right) => left >= right],
  ["=", (left, right) => left === right],
  ["<>", (left, right) => left !== right],
]);

const conditionOf = (tokens: ReadonlyArray<Token>): Section["condition"] =>
  Option.flatMap(
    Array.findFirst(tokens, (token) => token.kind === "condition"),
    ({ text }) => {
      const [, operator = "", limit = ""] = /^([<>=]+)\s*(.*)$/.exec(text) ?? [];
      return Option.map(
        Option.fromUndefinedOr(COMPARE.get(operator)),
        (compare) => (value: number) => compare(value, Number(limit)),
      );
    },
  );

const sectionsOf = (code: string): ReadonlyArray<Section> =>
  tokensOf(code)
    .reduce<Array<Array<Token>>>(
      (sections, token) => {
        if (token.kind === "separator") sections.push([]);
        else sections.at(-1)?.push(token);
        return sections;
      },
      [[]],
    )
    .map((tokens) => ({
      tokens: tokens.filter((token) => token.kind !== "condition"),
      condition: conditionOf(tokens),
    }));

const has = (tokens: ReadonlyArray<Token>, kind: Token["kind"]): boolean =>
  tokens.some((token) => token.kind === kind);

// ============================================================================
// Decimal digits
// ============================================================================

/** A positive number's decimal digits, before and after the point: at most 15 that count, as Excel keeps. */
interface Digits {
  readonly whole: string;
  readonly decimals: string;
}

/** `value` (0 or more) times 10^`shift`, rounded half up to `places` decimals; no whole part is an empty string. */
const digitsOf = (value: number, places: number, shift = 0): Digits => {
  const [mantissa = "0", power = "0"] = value.toExponential(14).split("e");
  const all = mantissa.replace(".", "");
  // how many of the digits are before the point, and how many are kept
  const point = Number(power) + shift + 1;
  const kept = point + places;
  if (kept < 0 || value === 0) return { whole: "", decimals: "0".repeat(places) };
  const padded = all.padEnd(kept, "0");
  const up = (padded[kept] ?? "0") >= "5" ? 1n : 0n;
  const rounded = (BigInt(`0${padded.slice(0, kept)}`) + up).toString().padStart(places, "0");
  const cut = rounded.length - places;
  return { whole: rounded.slice(0, cut).replace(/^0+/, ""), decimals: rounded.slice(cut) };
};

// ============================================================================
// Numbers
// ============================================================================

/** What a digit placeholder shows where the number has no digit. */
const EMPTY = new Map([
  ["0", "0"],
  ["?", " "],
  ["#", ""],
]);

/** A run of tokens with `digits` in its placeholders from the right, the first taking all that are left. */
const fillWhole = (tokens: ReadonlyArray<Token>, digits: string, grouped: boolean): string => {
  const first = tokens.findIndex((token) => token.kind === "digit");
  // the digits shown so far, counted from the right for the thousands
  let shown = 0;
  let rest = digits;
  const placed = (digit: string): string => {
    const comma = grouped && shown > 0 && shown % 3 === 0 && digit !== "";
    shown += 1;
    return comma ? `${digit}${digit === " " ? " " : ","}` : digit;
  };
  return tokens.reduceRight((text, token, index) => {
    // a comma before every digit is only a comma
    if (token.kind !== "digit") return (index < first ? token.text : shownLiteral(token)) + text;
    const take = index === first ? Math.max(rest.length, 1) : 1;
    return (
      Array.makeBy(take, () => {
        const digit = rest.at(-1) ?? EMPTY.get(token.text) ?? "";
        rest = rest.slice(0, -1);
        return placed(digit);
      })
        .toReversed()
        .join("") + text
    );
  }, "");
};

/** A run of tokens with `digits` in its placeholders from the left, zeros at the end shown only by a `0`. */
const fillDecimals = (tokens: ReadonlyArray<Token>, digits: string): string => {
  const used = digits.replace(/0+$/, "").length;
  let at = 0;
  return tokens
    .map((token) => {
      if (token.kind !== "digit") return shownLiteral(token);
      const digit = at < used ? digits[at] : EMPTY.get(token.text);
      at += 1;
      return digit ?? "";
    })
    .join("");
};

/** What a token that takes no digits shows among those that do. */
const shownLiteral = (token: Token): string => (token.kind === "comma" ? "" : token.text);

const countDigits = (tokens: ReadonlyArray<Token>): number =>
  tokens.filter((token) => token.kind === "digit").length;

/** `tokens` before and after the first of a kind, which is in neither. */
const splitAt = (
  tokens: ReadonlyArray<Token>,
  kind: Token["kind"],
): readonly [before: ReadonlyArray<Token>, after: Option.Option<ReadonlyArray<Token>>] => {
  const at = tokens.findIndex((token) => token.kind === kind);
  return at === -1
    ? [tokens, Option.none()]
    : [tokens.slice(0, at), Option.some(tokens.slice(at + 1))];
};

/** The commas right after a number's last digit, each of which divides it by a thousand. */
const scaleOf = (tokens: ReadonlyArray<Token>): number => {
  const last = tokens.findLastIndex((token) => token.kind === "digit");
  const after = tokens.slice(last + 1).findIndex((token) => token.kind !== "comma");
  return last === -1 ? 0 : after === -1 ? tokens.length - last - 1 : after;
};

/** Whether a comma stands between two digits, and so groups the thousands. */
const isGrouped = (tokens: ReadonlyArray<Token>): boolean => {
  const first = tokens.findIndex((token) => token.kind === "digit");
  const last = tokens.findLastIndex((token) => token.kind === "digit");
  return has(tokens.slice(first + 1, Math.max(last, first + 1)), "comma");
};

/** How a decimal or scientific section is laid out around its point and exponent. */
interface NumberLayout {
  readonly whole: ReadonlyArray<Token>;
  readonly decimals: Option.Option<ReadonlyArray<Token>>;
  readonly exponent: Option.Option<readonly [sign: string, tokens: ReadonlyArray<Token>]>;
  readonly grouped: boolean;
  /** The power of ten its percent signs and scaling commas multiply by. */
  readonly shift: number;
}

const layoutOf = (tokens: ReadonlyArray<Token>): NumberLayout => {
  const [mantissa, exponent] = splitAt(tokens, "exponent");
  const [whole, decimals] = splitAt(mantissa, "point");
  const percents = tokens.filter((token) => token.kind === "percent").length;
  const scaled = Option.match(decimals, {
    onNone: () => scaleOf(whole),
    onSome: (after) => scaleOf(after) + scaleOf(whole),
  });
  const sign = tokens.find((token) => token.kind === "exponent")?.text ?? "";
  return {
    whole,
    decimals,
    exponent: Option.map(exponent, (after) => [sign, after] as const),
    grouped: isGrouped(whole),
    shift: 2 * percents - 3 * scaled,
  };
};

const mantissaText = ({ whole, decimals, grouped }: NumberLayout, digits: Digits): string =>
  fillWhole(whole, digits.whole, grouped) +
  Option.match(decimals, {
    onNone: () => "",
    onSome: (tokens) => `.${fillDecimals(tokens, digits.decimals)}`,
  });

const placesOf = ({ decimals }: NumberLayout): number =>
  Option.match(decimals, { onNone: () => 0, onSome: countDigits });

const decimalText = (layout: NumberLayout, value: number): string =>
  mantissaText(layout, digitsOf(value, placesOf(layout), layout.shift));

const scientificText = (
  layout: NumberLayout,
  sign: string,
  exponentTokens: ReadonlyArray<Token>,
  value: number,
): string => {
  // the exponent goes up in steps of the whole part's width (`##0.0E+0`: by threes)
  const step = Math.max(1, countDigits(layout.whole));
  const leading = countDigits(layout.whole) === 0 ? 1 : 0;
  const power = (amount: number) =>
    amount === 0
      ? 0
      : Math.floor(Number(amount.toExponential(14).split("e")[1]) / step) * step + leading;
  const places = placesOf(layout);
  const first = power(value);
  const rounded = digitsOf(value, places, -first);
  // rounding can carry into another digit: 9.99 to 10.0, which is 1.0 of the next power
  const carried = rounded.whole.length > step - leading && value !== 0;
  const exponent = carried ? first + step : first;
  const digits = carried ? digitsOf(value, places, -exponent) : rounded;
  // 0 fills every place there is for a digit
  const shown = value === 0 ? { ...digits, whole: "0".repeat(step) } : digits;
  const mark = exponent < 0 ? "-" : sign.endsWith("+") ? "+" : "";
  const at = exponentTokens.findIndex((exponentToken) => exponentToken.kind === "digit");
  return (
    mantissaText(layout, shown) +
    sign.slice(0, 1) +
    exponentTokens.slice(0, Math.max(at, 0)).map(shownLiteral).join("") +
    mark +
    fillWhole(exponentTokens.slice(Math.max(at, 0)), String(Math.abs(exponent)), false)
  );
};

/** The fraction nearest `value` (0 to 1) whose denominator is at most `limit`, by continued fractions. */
const nearestFraction = (value: number, limit: number): readonly [number, number] => {
  const step = (
    xValue: number,
    [p0, q0]: readonly [number, number],
    [p1, q1]: readonly [number, number],
  ): readonly [number, number] => {
    const whole = Math.floor(xValue);
    const q2 = q0 + whole * q1;
    if (q2 > limit) {
      const position = Math.floor((limit - q0) / q1);
      const near: readonly [number, number] = [p0 + position * p1, q0 + position * q1];
      return Math.abs(p1 / q1 - value) <= Math.abs(near[0] / near[1] - value) ? [p1, q1] : near;
    }
    const next: readonly [number, number] = [p0 + whole * p1, q2];
    return xValue - whole < 1e-10 ? next : step(1 / (xValue - whole), [p1, q1], next);
  };
  return step(value, [0, 1], [1, 0]);
};

/** A digit of a denominator: a placeholder, or a digit of a fixed one (`?/16`). */
const isDenominator = (token: Token): boolean =>
  token.kind === "digit" || (token.kind === "literal" && /^[1-9]$/.test(token.text));

/** How a fraction section is laid out: `lead` (with the whole number's digits, if it has any), `gap`, `top`, `bar`, `bottom` and `tail`. */
interface FractionLayout {
  readonly lead: ReadonlyArray<Token>;
  readonly gap: ReadonlyArray<Token>;
  readonly top: ReadonlyArray<Token>;
  readonly bar: ReadonlyArray<Token>;
  readonly bottom: ReadonlyArray<Token>;
  readonly tail: ReadonlyArray<Token>;
}

const fractionLayout = (tokens: ReadonlyArray<Token>): FractionLayout => {
  const slash = tokens.findIndex((token) => token.kind === "slash");
  const topEnd = tokens.slice(0, slash).findLastIndex((token) => token.kind === "digit") + 1;
  const topStart = tokens.slice(0, topEnd).findLastIndex((token) => token.kind !== "digit") + 1;
  const wholeEnd = tokens.slice(0, topStart).findLastIndex((token) => token.kind === "digit") + 1;
  const leadEnd = wholeEnd === 0 ? topStart : wholeEnd;
  const after = tokens.slice(slash).findIndex(isDenominator);
  const bottomStart = after === -1 ? tokens.length : slash + after;
  const length = tokens.slice(bottomStart).findIndex((token) => !isDenominator(token));
  const bottomEnd = length === -1 ? tokens.length : bottomStart + length;
  return {
    lead: tokens.slice(0, leadEnd),
    gap: tokens.slice(leadEnd, topStart),
    top: tokens.slice(topStart, topEnd),
    bar: tokens.slice(topEnd, bottomStart),
    bottom: tokens.slice(bottomStart, bottomEnd),
    tail: tokens.slice(bottomEnd),
  };
};

const literalText = (tokens: ReadonlyArray<Token>): string => tokens.map(shownLiteral).join("");

/** The fraction nearest `value`, with the denominator `bottom` fixes or its places allow. */
const fractionOf = (value: number, bottom: ReadonlyArray<Token>): readonly [number, number] => {
  if (!has(bottom, "literal")) return nearestFraction(value, 10 ** Math.min(bottom.length, 7) - 1);
  const fixed = Number(bottom.map((token) => token.text.replace(/\D/, "")).join(""));
  return [Math.round(value * fixed), fixed];
};

/** A denominator: in from the left where its places are `0`, and out to the right where they are `?`. */
const denominatorText = (bottom: ReadonlyArray<Token>, denominator: number): string => {
  const text = String(denominator);
  const place = bottom.at(-1)?.text;
  return has(bottom, "literal")
    ? text
    : place === "0"
      ? text.padStart(bottom.length, "0")
      : place === "?"
        ? text.padEnd(bottom.length)
        : text;
};

const hasPlace = (tokens: ReadonlyArray<Token>, place: string): boolean =>
  tokens.some((token) => token.kind === "digit" && token.text === place);

/** A whole number in a section for fractions: no fraction, only the room for one. */
const wholeText = (layout: FractionLayout, units: number): string => {
  const { lead, gap, top, bar, bottom, tail } = layout;
  const spaced = hasPlace([...lead.slice(-1), ...top, ...bottom], "?");
  const room = gap.length + top.length + bar.length + bottom.length;
  return (
    fillWhole(lead, String(units), isGrouped(lead)) +
    (spaced ? " ".repeat(room) : "") +
    literalText(tail)
  );
};

/** The whole number before a fraction and the gap between them, both left out for a 0 its places don't show. */
const leadText = ({ lead, gap, top }: FractionLayout, units: number, some: boolean): string => {
  const place = lead.at(-1)?.text;
  const shown = units > 0 || (some ? place === "0" : place !== "#");
  if (shown || !has(lead, "digit"))
    return fillWhole(lead, String(units), isGrouped(lead)) + literalText(gap);
  const closed = place === "#" && top[0]?.text !== "?";
  return fillWhole(lead, "", isGrouped(lead)) + (closed ? "" : " ".repeat(gap.length));
};

const fractionText = (tokens: ReadonlyArray<Token>, value: number): string => {
  const layout = fractionLayout(tokens);
  const { lead, top, bar, bottom, tail } = layout;
  const mixed = has(lead, "digit");
  const floor = mixed ? Math.floor(value) : 0;
  const [near, denominator] = fractionOf(value - floor, bottom);
  // a fraction that rounds to 1 is one more of the whole
  const carried = mixed && near === denominator;
  const units = floor + (carried ? 1 : 0);
  const numerator = carried ? 0 : near;
  return mixed && numerator === 0 && !hasPlace(top, "0")
    ? wholeText(layout, units)
    : leadText(layout, units, numerator > 0) +
        fillWhole(top, String(numerator), false) +
        literalText(bar) +
        denominatorText(bottom, numerator === 0 && !has(bottom, "literal") ? 1 : denominator) +
        literalText(tail);
};

/** A number (0 or more) in the format `General`: up to 11 characters. */
const generalText = (value: number): string => {
  const power = value === 0 ? 0 : Number(value.toExponential(14).split("e")[1]);
  const plain = (places: number): string => {
    const { whole, decimals } = digitsOf(value, places);
    const kept = decimals.replace(/0+$/, "");
    return `${whole === "" ? "0" : whole}${kept === "" ? "" : `.${kept}`}`;
  };
  if (power >= -4 && power <= 10) return plain(power < 0 ? 9 : Math.max(0, 9 - power));
  // a small number that needs no rounding is shown whole
  const small = plain(9);
  if (power < 0 && Number(small) === Number(value.toPrecision(15))) return small;
  const [mantissa = "", exponent = ""] = value.toExponential(5).split("e");
  return `${mantissa.replace(/\.?0+$/, "")}E${exponent.slice(0, 1)}${exponent.slice(1).padStart(2, "0")}`;
};

// ============================================================================
// Dates and times
// ============================================================================

const DAY = 86_400;
/** The days from 1899-12-30, where serials count from, to 1970-01-01. */
const UNIX = 25_569;
/** Excel's 29 February 1900, a day that never was: the serials before it are a day behind. */
const LEAP_DAY = 60;
/** The serial past 9999-12-31. */
const END = 2_958_466;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The number of days a spreadsheet keeps a date as, in UTC, counted from 1900 as Excel does. */
export const dateSerial = (date: DateTime.Utc): number => {
  const days = date.epochMilliseconds / (DAY * 1000) + UNIX;
  return days < LEAP_DAY + 1 ? days - 1 : days;
};

/** A serial's day, as a calendar shows it: the first days are Excel's own (0 January 1900, 29 February 1900). */
const calendarDay = (day: number): readonly [year: number, month: number, date: number] => {
  if (day === 0) return [1900, 0, 0];
  if (day === LEAP_DAY) return [1900, 1, 29];
  // oxlint-disable-next-line effect/use-clock-service -- a stored date, never the clock
  const date = new Date((day + (day < LEAP_DAY ? 1 : 0) - UNIX) * DAY * 1000);
  return [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
};

/** A date section's tokens with its minutes told from its months, and the decimals of its seconds joined. */
const clockTokens = (tokens: ReadonlyArray<Token>): ReadonlyArray<Token> => {
  const joined = tokens.reduce<Array<Token>>((acc, token) => {
    const last = acc.at(-1);
    if (last?.kind === "fraction" && token.kind === "digit" && token.text === "0")
      acc[acc.length - 1] = { kind: "fraction", text: `${last.text}0` };
    else if (token.kind === "point" && acc.some(isSeconds))
      acc.push({ kind: "fraction", text: "." });
    else acc.push(token);
    return acc;
  }, []);
  const units = joined.filter((token) => token.kind === "date" || token.kind === "elapsed");
  const isMinutes = (token: Token): boolean => {
    const at = units.indexOf(token);
    return (
      token.kind === "date" &&
      /^m{1,2}$/i.test(token.text) &&
      (/^[hs]/i.test(units[at - 1]?.text ?? "") || /^s/i.test(units[at + 1]?.text ?? ""))
    );
  };
  return joined.map((token) =>
    isMinutes(token) ? { kind: "date", text: token.text.length > 1 ? "nn" : "n" } : token,
  );
};

/** Whether a token shows a part of a date, which a negative number has none of (a time does). */
const isCalendar = (token: Token): boolean => token.kind === "date" && /^[ymde]/i.test(token.text);

const isSeconds = (token: Token): boolean =>
  (token.kind === "date" || token.kind === "elapsed") && /^s/i.test(token.text);

const padded = (value: number, width: number): string => String(value).padStart(width, "0");

/** The text of a date section for a serial of 0 or more. */
const dateText = (tokens: ReadonlyArray<Token>, serial: number): string => {
  const clock = clockTokens(tokens);
  const places = Math.max(
    0,
    ...clock.map((token) => (token.kind === "fraction" ? token.text.length - 1 : 0)),
  );
  // rounded to what is shown of the seconds, so that they carry
  const second = 10 ** places;
  const ticks = Math.round(Number((serial * DAY * second).toPrecision(15)));
  const seconds = Math.floor(ticks / second);
  const day = Math.floor(seconds / DAY);
  const [year, month, date] = calendarDay(day);
  const hours = Math.floor(seconds / 3600) % 24;
  const twelve = has(clock, "half");
  const shown = new Map<string, (width: number) => string>([
    ["y", (count) => (count < 3 ? padded(year % 100, 2) : padded(year, 4))],
    ["e", () => String(year)],
    [
      "m",
      (count) =>
        count < 3
          ? padded(month + 1, count)
          : ((name) => (count === 3 ? name.slice(0, 3) : count === 5 ? name.slice(0, 1) : name))(
              MONTHS[month] ?? "",
            ),
    ],
    [
      "d",
      (count) =>
        count < 3
          ? padded(date, count)
          : ((name) => (count === 3 ? name.slice(0, 3) : name))(WEEKDAYS[(day + 6) % 7] ?? ""),
    ],
    ["h", (count) => padded(twelve ? ((hours + 11) % 12) + 1 : hours, Math.min(count, 2))],
    ["n", (count) => padded(Math.floor(seconds / 60) % 60, count)],
    ["s", (count) => padded(seconds % 60, Math.min(count, 2))],
  ]);
  // a unit shown as elapsed anywhere (`[h]`) is so wherever it is shown
  const elapsed = new Map(
    [
      ["h", "h", 3600],
      ["m", "n", 60],
      ["s", "s", 1],
    ].flatMap(([name, unit, length]) =>
      clock.some(
        (token) => token.kind === "elapsed" && token.text.toLowerCase().startsWith(String(name)),
      )
        ? [[String(unit), Number(length)] as const]
        : [],
    ),
  );
  return clock
    .map((token) => {
      const letter = token.text.slice(0, 1).toLowerCase();
      const length = elapsed.get(token.kind === "elapsed" && letter === "m" ? "n" : letter);
      if (length !== undefined && (token.kind === "date" || token.kind === "elapsed"))
        return padded(Math.floor(seconds / length), token.text.length);
      if (token.kind === "date") return shown.get(letter)?.(token.text.length) ?? "";
      if (token.kind === "fraction")
        return places === 0
          ? "."
          : `.${padded(ticks % second, places).slice(0, token.text.length - 1)}`;
      if (token.kind === "half") return halfText(token.text, hours);
      return token.text;
    })
    .join("");
};

/** `AM/PM` or `A/P`, whichever the hour is in: a single letter in the case the code gives it. */
const halfText = (code: string, hours: number): string => {
  const [am = "", pm = ""] = code.split("/");
  const text = hours < 12 ? am : pm;
  return text.length === 1 ? text : text.toUpperCase();
};

// ============================================================================
// Sections
// ============================================================================

/** What Excel fills a cell with that it cannot show: a negative date, or a value no section is for. */
const UNSHOWN = "########";

/** The text of a section for the size of a number. */
const sectionText = (tokens: ReadonlyArray<Token>, value: number): string => {
  if (has(tokens, "date") || has(tokens, "elapsed") || has(tokens, "half"))
    return value < END ? dateText(tokens, value) : UNSHOWN;
  if (has(tokens, "general") || has(tokens, "value"))
    return tokens
      .map((token) =>
        token.kind === "general" || token.kind === "value" ? generalText(value) : token.text,
      )
      .join("");
  if (!has(tokens, "digit")) return tokens.map((token) => token.text).join("");
  if (isFraction(tokens)) return fractionText(tokens, value);
  const layout = layoutOf(tokens);
  return Option.match(layout.exponent, {
    onNone: () => decimalText(layout, value),
    onSome: ([sign, exponent]) => scientificText(layout, sign, exponent, value),
  });
};

/** Whether a slash is a fraction's: between its digits, in a section with no point. */
const isFraction = (tokens: ReadonlyArray<Token>): boolean => {
  const [before, after] = splitAt(tokens, "slash");
  return (
    has(before, "digit") &&
    Option.exists(after, (rest) => rest.some(isDenominator)) &&
    !has(tokens, "exponent") &&
    !has(tokens, "point")
  );
};

const isDateSection = (tokens: ReadonlyArray<Token>): boolean =>
  has(tokens, "date") || has(tokens, "elapsed") || has(tokens, "half");

/** The section a number is shown by, and whether it stands for the number's sign itself. */
const sectionFor = (
  sections: ReadonlyArray<Section>,
  value: number,
): Option.Option<{ readonly section: Section; readonly signed: boolean }> => {
  const numeric = sections.slice(0, 3);
  const conditional = numeric.some((section) => Option.isSome(section.condition));
  const count = numeric.length;
  const matches = ({ condition }: Section, index: number): boolean =>
    Option.match(condition, {
      onSome: (test) => test(value),
      onNone: () =>
        index === count - 1 ||
        (index === 0 ? (count > 2 || conditional ? value > 0 : value >= 0) : value < 0),
    });
  const at = numeric.findIndex(matches);
  return Option.map(Array.get(numeric, at), (section) => ({
    section,
    signed: count > 1 && at === 1 && Option.isNone(section.condition) && !conditional,
  }));
};

const numberText = (sections: ReadonlyArray<Section>, value: number): string =>
  Option.match(sectionFor(sections, value), {
    // a lone section that is not for the value leaves it in the general format
    onNone: () =>
      sections.length === 1 ? (value < 0 ? "-" : "") + generalText(Math.abs(value)) : UNSHOWN,
    onSome: ({ section: { tokens }, signed }) =>
      value < 0 && isDateSection(tokens) && clockTokens(tokens).some(isCalendar)
        ? UNSHOWN
        : (value < 0 && !signed ? "-" : "") + sectionText(tokens, Math.abs(value)),
  });

const isLiteral = (tokens: ReadonlyArray<Token>): boolean =>
  Array.isReadonlyArrayNonEmpty(tokens) && tokens.every((token) => token.kind === "literal");

/** The section for text: the fourth, or a last one that has a place for it or is only text itself. */
const plainText = (sections: ReadonlyArray<Section>, value: string): string => {
  const last = sections.at(-1)?.tokens ?? [];
  return sections.length > 3 || has(last, "value") || isLiteral(last)
    ? last.map((token) => (token.kind === "value" ? value : token.text)).join("")
    : value;
};

/**
 * What a spreadsheet displays for a value in the number format `code`: a
 * number (or a date, as the serial number {@link dateSerial} gives), or text.
 *
 * @example
 * ```ts
 * import { numberFormatter } from "@thomasfosterau/effect-document/Document"
 *
 * numberFormatter("0.0%")(0.256) // "25.6%"
 * numberFormatter("#,##0.00;(#,##0.00)")(-1234.5) // "(1,234.50)"
 * ```
 */
export const numberFormatter = (code: string): ((value: number | string) => string) => {
  const sections = sectionsOf(code === "" ? "General" : code);
  return (value) =>
    Predicate.isString(value)
      ? plainText(sections, value)
      : Number.isFinite(value)
        ? numberText(sections, value)
        : String(value);
};

/** The format of a date that has none: the shortest that shows all of it. */
const dateFormat = (date: DateTime.Utc): string => {
  const seconds = date.epochMilliseconds / 1000;
  return seconds % DAY === 0
    ? "yyyy-mm-dd"
    : Number.isInteger(seconds)
      ? "yyyy-mm-dd hh:mm:ss"
      : "yyyy-mm-dd hh:mm:ss.000";
};

/**
 * What a spreadsheet displays in a cell, by its number format
 * (`style.numberFormat`), where `cellToText` gives the value itself: `25.6%`
 * for 0.256, `TRUE` for true, a formula's last result (or nothing).
 *
 * @example
 * ```ts
 * import { displayText, Style, styledCell } from "@thomasfosterau/effect-document/Document"
 * import * as Option from "effect/Option"
 *
 * displayText(styledCell(0.256, Style.make({ numberFormat: Option.some("0.0%") }))) // "25.6%"
 * ```
 */
export const displayText = (cell: SheetCell): string => {
  const own = Option.flatMap(cell.style, (style) => style.numberFormat);
  const shown = (value: FormulaResult): string =>
    Predicate.isTagged(value, "CellError")
      ? value.value
      : numberFormatter(Option.getOrElse(own, () => "General"))(
          Predicate.isBoolean(value) ? String(value).toUpperCase() : value,
        );
  if (Predicate.isTagged(cell, "CellFormula"))
    return Option.match(cell.result, { onNone: () => "", onSome: shown });
  if (Predicate.isTagged(cell, "CellDate"))
    return numberFormatter(Option.getOrElse(own, () => dateFormat(cell.value)))(
      dateSerial(cell.value),
    );
  return Predicate.isTagged(cell, "CellNumber") ||
    Predicate.isTagged(cell, "CellBoolean") ||
    Predicate.isTagged(cell, "CellText")
    ? shown(cell.value)
    : cellToText(cell);
};
