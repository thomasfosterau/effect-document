/** Office Math, the equations of Word, PowerPoint and RTF, as mathematics. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  isLetter,
  MAX_MATH_DEPTH,
  type MathFraction,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathStyle,
  symbol,
} from "./ast.ts";
import { plainLetter } from "./letters.ts";
import { FUNCTIONS, INTEGRALS, markByCharacter, spaceCommand } from "./symbols.ts";
import { Math } from "../schema/index.ts";
import { writeTex } from "./writeTex.ts";
import { childOf, childrenOf, type MathElement, valueOf } from "./office.ts";

/** The value of a property of `el`, which is in its `<name>Pr`. */
const property = (el: MathElement, name: string): Option.Option<string> =>
  Option.map(
    Option.flatMap(childOf(el, `${el.name}Pr`), (properties) => childOf(properties, name)),
    valueOf,
  );

const propertyOr = (el: MathElement, name: string, otherwise: string): string =>
  Option.getOrElse(property(el, name), () => otherwise);

/** Whether a property is there and not turned off. */
const isOn = (el: MathElement, name: string): boolean =>
  Option.exists(property(el, name), (value) => !/^(?:0|off|false)$/.test(value));

const SCRIPTS = HashMap.fromIterable<string, MathStyle>([
  ["double-struck", "double"],
  ["fraktur", "fraktur"],
  ["monospace", "mono"],
  ["sans-serif", "sans"],
  ["script", "script"],
]);

const STYLES = HashMap.fromIterable<string, MathStyle>([
  ["p", "upright"],
  ["b", "bold"],
  ["bi", "boldItalic"],
]);

/** How the letters of a run are set. */
const styleOf = (run: MathElement): MathStyle =>
  Option.getOrElse(
    Option.orElse(
      Option.flatMap(property(run, "scr"), (value) => HashMap.get(SCRIPTS, value)),
      () => Option.flatMap(property(run, "sty"), (value) => HashMap.get(STYLES, value)),
    ),
    () => "normal",
  );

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
const textNodes = (text: string, style: MathStyle): MathRow =>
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

const fence = (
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

const scripts = (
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

const LINES = HashMap.fromIterable<string, MathFraction["line"]>([
  ["noBar", "none"],
  ["skw", "slanted"],
]);

const isSign =
  (text: string) =>
  (node: MathNode): boolean =>
    Predicate.isTagged(node, "Symbol") && node.text === text;

/** What the lines of an `eqArr` are aligned at; a sign that is shown is words. */
const ALIGNMENT = symbol("&");

/** A row as the cells between its alignment marks. */
const cellsOf = (row: MathRow): ReadonlyArray<MathRow> => {
  const cells: Array<Array<MathNode>> = [[]];
  for (const node of row) {
    if (node === ALIGNMENT) cells.push([]);
    else cells[cells.length - 1]?.push(node);
  }
  return cells;
};

/** What a reader of equations knows of where it is. */
interface Place {
  readonly depth: number;
  /** In the name of a function, where letters are one word. */
  readonly isName: boolean;
}

type Read = (el: MathElement, place: Place) => MathRow;

/** What is in the children of `el` of this name, or nothing if there is none. */
const argument = (el: MathElement, name: string, place: Place): MathRow => {
  const found = childOf(el, name);
  return Option.isNone(found) ? [] : rowOf(found.value, place);
};

const some = (el: MathElement, name: string, place: Place): Option.Option<MathRow> =>
  Option.some(argument(el, name, place));

const run: Read = (el, { isName }) => {
  const text = el.children
    .filter(({ name }) => name === "t")
    .map((child) => child.text)
    .join("");
  if (!isOn(el, "nor")) {
    const style = styleOf(el);
    return isName && /^\p{L}./u.test(text.trim())
      ? [{ _tag: "Operator", name: text.trim() }]
      : textNodes(text, style);
  }
  if (text === "") return [];
  if (text === "&") return [symbol(text)];
  if (HashSet.has(FUNCTIONS, text.trim())) return [{ _tag: "Operator", name: text.trim() }];
  // how the writer keeps what it does not know
  return [/^\\[a-zA-Z]/.test(text) ? { _tag: "Unknown", source: text } : { _tag: "Words", text }];
};

const nary: Read = (el, place) => {
  const sign = propertyOr(el, "chr", "∫");
  const sides = HashSet.has(INTEGRALS, sign) ? "subSup" : "undOvr";
  const shown = (name: "sub" | "sup"): Option.Option<MathRow> =>
    isOn(el, `${name}Hide`) ? Option.none() : some(el, name, place);
  return [
    ...scripts(
      textNodes(sign, "normal"),
      shown("sub"),
      shown("sup"),
      propertyOr(el, "limLoc", sides) === "undOvr",
    ),
    ...argument(el, "e", place),
  ];
};

/** A side of a fraction on one line, in brackets if it is more than one thing. */
const side = (row: MathRow): MathRow => (row.length > 1 ? [symbol("("), ...row, symbol(")")] : row);

const fraction: Read = (el, place) => {
  const [top, bottom] = [argument(el, "num", place), argument(el, "den", place)];
  const type = propertyOr(el, "type", "bar");
  if (type === "lin") return [...side(top), symbol("/"), ...side(bottom)];
  const line = Option.getOrElse(HashMap.get(LINES, type), () => "bar" as const);
  return [{ _tag: "Fraction", top, bottom, line }];
};

/** A mark over or under, by its character, or the character itself there. */
const marked = (sign: string, body: MathRow, isOver: boolean): MathRow =>
  Option.match(markByCharacter(sign), {
    onSome: ({ name }) => [{ _tag: "Accent", mark: name, body }],
    onNone: () => {
      const script = Option.some(textNodes(sign, "normal"));
      return isOver
        ? scripts(body, Option.none(), script, true)
        : scripts(body, script, Option.none(), true);
    },
  });

const primed = (row: MathRow): MathRow =>
  row.map((node) => (isSign("'")(node) ? symbol("′") : node));

const ELEMENTS = HashMap.fromIterable<string, Read>([
  ["r", run],
  ["f", fraction],
  ["nary", nary],
  [
    "sSup",
    (el, place) =>
      scripts(
        argument(el, "e", place),
        Option.none(),
        Option.some(primed(argument(el, "sup", place))),
        false,
      ),
  ],
  [
    "sSub",
    (el, place) => scripts(argument(el, "e", place), some(el, "sub", place), Option.none(), false),
  ],
  [
    "sSubSup",
    (el, place) =>
      scripts(
        argument(el, "e", place),
        some(el, "sub", place),
        Option.some(primed(argument(el, "sup", place))),
        false,
      ),
  ],
  [
    "sPre",
    (el, place) => [
      ...scripts([], some(el, "sub", place), some(el, "sup", place), false),
      ...argument(el, "e", place),
    ],
  ],
  [
    "limLow",
    (el, place) =>
      scripts(
        argument(el, "e", place),
        some(el, "lim", { ...place, isName: false }),
        Option.none(),
        true,
      ),
  ],
  [
    "limUpp",
    (el, place) =>
      scripts(
        argument(el, "e", place),
        Option.none(),
        some(el, "lim", { ...place, isName: false }),
        true,
      ),
  ],
  [
    "rad",
    (el, place) => [
      {
        _tag: "Root",
        degree: isOn(el, "degHide")
          ? Option.none()
          : Option.filter(some(el, "deg", place), Array.isReadonlyArrayNonEmpty),
        body: argument(el, "e", place),
      },
    ],
  ],
  [
    "d",
    (el, place) =>
      fence(
        propertyOr(el, "begChr", "("),
        childrenOf(el, "e").map((part) => rowOf(part, place)),
        propertyOr(el, "endChr", ")"),
        propertyOr(el, "sepChr", "|"),
      ),
  ],
  [
    "m",
    (el, place) => [
      {
        _tag: "Grid",
        kind: "matrix",
        rows: childrenOf(el, "mr").map((cells) =>
          childrenOf(cells, "e").map((cell) => rowOf(cell, place)),
        ),
      },
    ],
  ],
  [
    "eqArr",
    (el, place) => [
      {
        _tag: "Grid",
        kind: "aligned",
        rows: childrenOf(el, "e").map((line) => cellsOf(rowOf(line, place))),
      },
    ],
  ],
  ["acc", (el, place) => marked(propertyOr(el, "chr", "\u0302"), argument(el, "e", place), true)],
  [
    "bar",
    (el, place) => [
      {
        _tag: "Accent",
        mark: propertyOr(el, "pos", "bot") === "top" ? "overline" : "underline",
        body: argument(el, "e", place),
      },
    ],
  ],
  [
    "groupChr",
    (el, place) =>
      marked(
        propertyOr(el, "chr", "⏟"),
        argument(el, "e", place),
        propertyOr(el, "pos", "bot") === "top",
      ),
  ],
  ["borderBox", (el, place) => [{ _tag: "Accent", mark: "boxed", body: argument(el, "e", place) }]],
  [
    "func",
    (el, place) => [
      ...argument(el, "fName", { ...place, isName: true }),
      ...argument(el, "e", place),
    ],
  ],
  // what is measured, but not shown
  ["phant", (el, place) => (propertyOr(el, "show", "1") === "0" ? [] : argument(el, "e", place))],
  // tracked deletions
  ["del", () => []],
  ["moveFrom", () => []],
]);

/** All that is in an element, in order. */
const rowOf: Read = (el, place) => {
  if (place.depth > MAX_MATH_DEPTH) return [{ _tag: "Words", text: textOf(el) }];
  return el.children.flatMap((child) => {
    const read = HashMap.get(ELEMENTS, child.name);
    const inside = { ...place, depth: place.depth + 1 };
    if (Option.isSome(read)) return read.value(child, inside);
    return child.name.endsWith("Pr") ? [] : rowOf(child, inside);
  });
};

/** The text in `el`, whatever its structure. */
const textOf = (el: MathElement): string => {
  const out: Array<string> = [];
  const stack = [el];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (next.name === "t") out.push(next.text);
    for (let index = next.children.length - 1; index >= 0; index--) {
      const child = next.children[index];
      if (child !== undefined) stack.push(child);
    }
  }
  return out.join("");
};

/** The mathematics of an `oMath`. */
export const readMath = (el: MathElement): MathRow => rowOf(el, { depth: 0, isName: false });

/** An equation, and equations on lines of their own. */
export const MATH_ELEMENTS: ReadonlyArray<string> = ["oMath", "oMathPara"];

/** The equations of an `oMath` or `oMathPara`, as TeX. */
export const equationsOf = (el: MathElement): ReadonlyArray<Math> => {
  const isOwnLine = el.name === "oMathPara";
  return (isOwnLine ? childrenOf(el, "oMath") : [el])
    .map((equation) => writeTex(readMath(equation)))
    .filter((text) => text !== "")
    .map((text) => new Math({ mathType: isOwnLine ? "display" : "inline", text }));
};
