/** What the readers of Office Math and of MathML make of the same things. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  isLetter,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathStyle,
  symbol,
} from "./ast.ts";
import { plainLetter } from "./letters.ts";
import { FUNCTIONS, markByCharacter, spaceCommand } from "./symbols.ts";

/** What the lines of an `eqArr` are aligned at; a sign that is shown is words. */
export const ALIGNMENT = symbol("&");

/** Signs that Office shows nothing for, and ones that TeX has as several. */
const REWRITTEN = HashMap.fromIterable<string, string>([
  ["\u200b", ""],
  ["\u2061", ""],
  ["\u2062", ""],
  ["\u2063", ""],
  ["\u2064", ""],
  ["″", "′′"],
  ["‴", "′′′"],
  ["⁗", "′′′′"],
  ["-", "−"],
]);

/** Greek capitals, which TeX sets upright and Office like every letter. */
const GREEK_CAPITAL = /^[Α-Ω]$/u;

const styledSymbol = (text: string, style: MathStyle): MathNode => {
  const isSigned = !isLetter(text) && !/^\d/.test(text);
  if (isSigned || (style === "upright" && (/^\d/.test(text) || GREEK_CAPITAL.test(text))))
    return symbol(text);
  return symbol(text, style);
};

/** The text of a run: numbers, names of functions, and single letters and signs. */
export const textNodes = (text: string, style: MathStyle): MathRow =>
  (
    text
      .replaceAll(/[\u200b\u2061-\u2064″‴⁗-]/g, (sign) =>
        Option.getOrElse(HashMap.get(REWRITTEN, sign), () => sign),
      )
      // a space beside a sign is only how it was typed
      .replaceAll(/(?<![\p{L}\p{N}]) +| +(?![\p{L}\p{N}])/gu, "")
      .match(
        style === "upright"
          ? /\d+(?:\.\d+)?|[A-Za-z]+|[\s\S]\u0338?/gu
          : /\d+(?:\.\d+)?|[\s\S]\u0338?/gu,
      ) ?? []
  ).flatMap((part): MathRow => {
    if (part.length > 1 && /^[A-Za-z]/.test(part) && !part.endsWith("\u0338"))
      return HashSet.has(FUNCTIONS, part)
        ? [{ _tag: "Operator", name: part }]
        : Array.fromIterable(part).map((letter) => symbol(letter, style));
    if (part === "&") return [ALIGNMENT];
    if (Option.isSome(spaceCommand(part)))
      return [{ _tag: "Space", text: part === " " ? "\u00a0" : part }];
    return [Option.getOrElse(plainLetter(part), () => styledSymbol(part, style))];
  });

export const fence = (
  open: string,
  parts: ReadonlyArray<MathRow>,
  close: string,
  separator = "|",
): MathRow =>
  // a letter is no bracket in TeX
  /[\p{L}\p{N}]/u.test(open + close)
    ? [symbol(open), ...parts.flat(), symbol(close)].filter(
        (node) => !(Predicate.isTagged(node, "Symbol") && node.text === ""),
      )
    : [{ _tag: "Fence", open, close, separator, parts }];

export const scripts = (
  base: MathRow,
  sub: Option.Option<MathRow>,
  sup: Option.Option<MathRow>,
  isStacked: boolean,
): MathRow => {
  const [only, ...more] = base;
  // what is over it already, as Office puts one around the other
  const inner =
    isStacked &&
    Array.isReadonlyArrayEmpty(more) &&
    Predicate.isTagged(only, "Scripts") &&
    only.isStacked &&
    Option.isNone(only.sub) &&
    Option.isNone(sup)
      ? Option.some(only)
      : Option.none<MathScripts>();
  if (Option.isSome(inner))
    return [{ ...inner.value, sub: Option.filter(sub, Array.isReadonlyArrayNonEmpty) }];
  const shown = {
    sub: Option.filter(sub, Array.isReadonlyArrayNonEmpty),
    sup: Option.filter(sup, Array.isReadonlyArrayNonEmpty),
  };
  return Option.isNone(shown.sub) && Option.isNone(shown.sup)
    ? base
    : [{ _tag: "Scripts", base, ...shown, isStacked }];
};

const isSign =
  (text: string) =>
  (node: MathNode): boolean =>
    Predicate.isTagged(node, "Symbol") && node.text === text;

/** A mark over or under, by its character, or the character itself there. */
export const marked = (sign: string, body: MathRow, isOver: boolean): MathRow =>
  Option.match(markByCharacter(sign), {
    onSome: ({ name }) => [{ _tag: "Accent", mark: name, body }],
    onNone: () => {
      const script = Option.some(textNodes(sign, "normal"));
      return isOver
        ? scripts(body, Option.none(), script, true)
        : scripts(body, script, Option.none(), true);
    },
  });

export const primed = (row: MathRow): MathRow =>
  row.map((node) => (isSign("'")(node) ? symbol("′") : node));
