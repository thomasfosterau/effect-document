/** MathML, the equations of web pages, EPUB and OpenDocument, as mathematics: its presentation elements. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  MAX_MATH_DEPTH,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathStyle,
  symbol,
} from "./ast.ts";
import { fence, marked, primed, scripts, textNodes } from "./build.ts";
import { childrenOf, type MathElement } from "./element.ts";
import { FUNCTIONS, stacksItself } from "./symbols.ts";

const VARIANTS = HashMap.fromIterable<string, MathStyle>([
  ["normal", "upright"],
  ["bold", "bold"],
  ["italic", "normal"],
  ["bold-italic", "boldItalic"],
  ["script", "script"],
  ["bold-script", "script"],
  ["fraktur", "fraktur"],
  ["bold-fraktur", "fraktur"],
  ["double-struck", "double"],
  ["sans-serif", "sans"],
  ["bold-sans-serif", "sans"],
  ["sans-serif-italic", "sans"],
  ["sans-serif-bold-italic", "sans"],
  ["monospace", "mono"],
]);

/** Characters that stand for a mark of TeX's, where they are over or under something. */
const MARKS = HashMap.make(
  ["→", "\u20d7"],
  ["←", "\u20d6"],
  ["↔", "\u20e1"],
  ["ˉ", "\u0304"],
  ["‾", "\u0305"],
  ["―", "\u0305"],
  ["─", "\u0305"],
  ["⏜", "⏞"],
  ["⏝", "⏟"],
);

/** What is under something as a line. */
const LINES_UNDER = HashSet.make("_", "‾", "¯", "̲", "―", "─", "ˍ");

/** Spaces by their widths in ems, as the characters that are about as wide. */
const WIDTHS: ReadonlyArray<readonly [least: number, text: string]> = [
  [0.75, "\u2003"],
  [0.4, "\u2002"],
  [0.25, "\u2004"],
  [0.2, "\u205f"],
  [0.05, "\u2009"],
];

const BRACKET = /^(?:[([{⟨⌊⌈⟦⟮|‖)\]}⟩⌋⌉⟧⟯∣∥]|)$/u;

const attribute = ({ attrs }: MathElement, name: string): string => attrs[name] ?? "";

/** The text of an element, its spaces joined and the ones at its ends left out. */
const textIn = (el: MathElement): string => {
  const out: Array<string> = [];
  const stack = [el];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    out.push(next.text);
    for (const child of next.children.toReversed()) stack.push(child);
  }
  return out
    .join("")
    .replaceAll(/[ \t\n\r]+/g, " ")
    .replace(/^ | $/g, "");
};

/** What a reader knows of where it is. */
interface Place {
  readonly depth: number;
  /** The style that the letters have that say nothing of it. */
  readonly style: Option.Option<MathStyle>;
  /** On a line of its own, where a sum has its limits under and over it if it says so, and not at its side. */
  readonly isDisplay: boolean;
}

type Read = (el: MathElement, place: Place) => MathRow;

const styleOf = (el: MathElement, { style }: Place): Option.Option<MathStyle> =>
  Option.orElse(HashMap.get(VARIANTS, attribute(el, "mathvariant")), () => style);

/** A letter, or several that are a name unless they have a style of their own. */
const identifier: Read = (el, place) => {
  const text = textIn(el);
  const style = styleOf(el, place);
  const isName = /^\p{L}[\p{L}\p{N} \u00a0]+$/u.test(text) && !/^\p{L}\u0338?$/u.test(text);
  return isName && Option.getOrElse(style, () => "upright") === "upright"
    ? [{ _tag: "Operator", name: text }]
    : textNodes(
        text,
        Option.getOrElse(style, () => "normal"),
      );
};

const sign: Read = (el) => {
  const text = textIn(el);
  return HashSet.has(FUNCTIONS, text) || /^\p{L}{2,}$/u.test(text)
    ? [{ _tag: "Operator", name: text }]
    : textNodes(text, "normal");
};

const words: Read = (el) => {
  const text = textIn(el);
  if (text === "" || text === "\u200b") return [];
  return text === "\u00a0"
    ? [{ _tag: "Space", text }]
    : // a space at either end of it has to be one that does not break
      [{ _tag: "Words", text: text.replaceAll("\u00a0", " ") }];
};

/** A width in ems. */
const widthOf = (width: string): number => {
  const [, count = "", unit = ""] = /^\s*(-?[\d.]+)\s*(em|ex|px|pt|mu)?\s*$/.exec(width) ?? [];
  const ems = HashMap.get(EMS, unit);
  return Number.parseFloat(count) * Option.getOrElse(ems, () => 0);
};

const EMS = HashMap.make(["em", 1], ["ex", 0.5], ["px", 1 / 16], ["pt", 1 / 12], ["mu", 1 / 18]);

const space: Read = (el) => {
  const width = widthOf(attribute(el, "width"));
  const quads = Math.min(Math.floor(width + 0.01), 8);
  if (quads > 0) return Array.makeBy(quads, () => ({ _tag: "Space", text: "\u2003" }));
  return WIDTHS.filter(([least]) => width >= least)
    .slice(0, 1)
    .map(([, text]) => ({ _tag: "Space", text }));
};

/** What the child at `index` holds. */
const argument = (el: MathElement, index: number, place: Place): MathRow => {
  const child = el.children[index];
  return child === undefined ? [] : elementOf(child, { ...place, depth: place.depth + 1 });
};

/** A script, which is there if its element is, unless it is empty or `none`. */
const script = (el: MathElement, index: number, place: Place): Option.Option<MathRow> =>
  Option.liftPredicate(
    argument(el, index, { ...place, isDisplay: false }),
    Array.isReadonlyArrayNonEmpty,
  );

const atEnd =
  (sub: number, sup: number): Read =>
  (el, place) => {
    const base = argument(el, 0, place);
    return scripts(
      base,
      sub === 0 ? Option.none() : script(el, sub, place),
      sup === 0 ? Option.none() : Option.map(script(el, sup, place), primed),
      // beside a sum in a line of text is where TeX puts them too
      !place.isDisplay && stacksItself(base),
    );
  };

/** What is over or under something: one of TeX's marks if it is its character, or a limit. */
const beyond = (base: MathRow, el: MathElement, index: number, place: Place): MathRow => {
  const isOver = index > 1 || el.name === "mover";
  const child = el.children[index];
  const text = child === undefined ? "" : textIn(child);
  const isLong = isOver && text === "¯" && base.length > 1;
  const own = isLong ? "\u0305" : Option.getOrElse(HashMap.get(MARKS, text), () => text);
  const isLine = !isOver && HashSet.has(LINES_UNDER, text);
  if (isLine) return [{ _tag: "Accent", mark: "underline", body: base }];
  const isMark =
    child?.name === "mo" &&
    /^.$/su.test(own) &&
    (!stacksItself(base) || attribute(el, "accent") === "true");
  const isArrow = /^[→←↔]$/.test(text);
  // an arrow over an operator, or under anything, is no vector
  if (isMark && (!isArrow || (isOver && base.every(isVector)))) {
    const made = marked(own, base, isOver);
    if (made.some(Predicate.isTagged("Accent"))) return made;
  }
  const limit = script(el, index, place);
  return isOver
    ? scripts(base, Option.none(), limit, true)
    : scripts(base, limit, Option.none(), true);
};

const isVector = (node: MathNode): boolean =>
  !Predicate.isTagged(node, "Symbol") || /^[\p{L}\p{N}]/u.test(node.text);

const around: Read = (el, place) => {
  const base = argument(el, 0, place);
  const under = el.name === "mover" ? base : beyond(base, el, 1, place);
  const [only] = under;
  if (el.name !== "munderover") return el.name === "mover" ? beyond(base, el, 1, place) : under;
  // both at once, where both are limits
  return Predicate.isTagged(only, "Scripts") && under !== base && only.base === base
    ? scripts(base, only.sub, script(el, 2, place), true)
    : beyond(under, el, 2, place);
};

const MULTI_BREAK = HashSet.make("mprescripts");

/** Scripts before and after something, in pairs. */
const tensor: Read = (el, place) => {
  const at = el.children.findIndex(({ name }) => HashSet.has(MULTI_BREAK, name));
  const end = at < 0 ? el.children.length : at;
  const both = (base: MathRow, index: number): MathRow =>
    scripts(base, script(el, index, place), script(el, index + 1, place), false);
  const before = Array.flatten(
    Array.makeBy(Math.ceil((el.children.length - end - 1) / 2), (index) =>
      at < 0 ? [] : both([], at + 1 + index * 2),
    ),
  );
  let base = argument(el, 0, place);
  for (let index = 1; index < end; index += 2) base = both(base, index);
  return [...before, ...base];
};

const fraction: Read = (el, place) => {
  const inside = { ...place, isDisplay: false };
  const thickness = attribute(el, "linethickness");
  return [
    {
      _tag: "Fraction",
      top: argument(el, 0, inside),
      bottom: argument(el, 1, inside),
      line:
        attribute(el, "bevelled") === "true"
          ? "slanted"
          : /^0(?:\.0*)?(?:[a-z]+|%)?$/.test(thickness)
            ? "none"
            : "bar",
    },
  ];
};

/** The older element for what is in brackets, with a separator between its parts. */
const fenced: Read = (el, place) => {
  const separators = Array.fromIterable((el.attrs["separators"] ?? ",").replaceAll(/\s/g, ""));
  const inside = { ...place, depth: place.depth + 1 };
  return fence(
    (el.attrs["open"] ?? "(").trim(),
    [
      el.children.flatMap((child, index): MathRow => {
        const separator = separators[Math.min(index, separators.length) - 1] ?? separators.at(-1);
        return index === 0 || separator === undefined
          ? elementOf(child, inside)
          : [symbol(separator), ...elementOf(child, inside)];
      }),
    ],
    (el.attrs["close"] ?? ")").trim(),
  );
};

const ENCLOSURES: ReadonlyArray<readonly [notation: RegExp, mark: string]> = [
  [/\b(?:box|roundedbox|circle)\b/, "boxed"],
  [/\btop\b/, "overline"],
  [/\bbottom\b/, "underline"],
];

const enclosed: Read = (el, place) => {
  const body = rowOf(el, place);
  const notation = attribute(el, "notation");
  if (/\bradical\b/.test(notation)) return [{ _tag: "Root", degree: Option.none(), body }];
  return Option.match(
    Array.findFirst(ENCLOSURES, ([pattern]) => pattern.test(notation)),
    { onNone: () => body, onSome: ([, mark]) => [{ _tag: "Accent", mark, body }] },
  );
};

/** The side that the text of a cell is at, by what it says itself. */
const sideOf = (cell: MathElement): string =>
  attribute(cell, "columnalign") ||
  (/(?:^|;)\s*text-align\s*:\s*(\w+)/.exec(attribute(cell, "style"))?.[1] ?? "");

/** Whether a table has the columns that `align` and its kind make. */
const hasAlignment = (el: MathElement): boolean => {
  const [row] = el.children;
  const cells = row === undefined ? "" : childrenOf(row, "mtd").map(sideOf).join(" ");
  return [attribute(el, "columnalign").trim(), cells].some((sides) => /^right left\b/.test(sides));
};

const table: Read = (el, place) => {
  const cells = { ...place, depth: place.depth + 1 };
  return [
    {
      _tag: "Grid",
      kind: hasAlignment(el) ? "aligned" : "matrix",
      rows: el.children
        .filter(({ name }) => name === "mtr" || name === "mlabeledtr")
        .map((row) => {
          const [number, ...others] = childrenOf(row, "mtd").map((cell) => rowOf(cell, cells));
          if (number === undefined) return others;
          // the number of an equation is the first cell, and shown after the others
          return row.name === "mlabeledtr"
            ? Array.append(others, number)
            : Array.prepend(others, number);
        }),
    },
  ];
};

/** The bracket that an element is, if it may be one around something. */
const bracketOf = (el: MathElement): Option.Option<string> =>
  el.name === "mo" && attribute(el, "stretchy") !== "false"
    ? Option.liftPredicate(
        // the signs for "divides" and "parallel" are lines there
        textIn(el).replace("∣", "|").replace("∥", "‖"),
        (text) => BRACKET.test(text),
      )
    : Option.none();

const CLOSING = HashMap.make(
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["⟨", "⟩"],
  ["⌊", "⌋"],
  ["⌈", "⌉"],
  ["⟦", "⟧"],
  ["⟮", "⟯"],
);

/** Whether brackets that start and end a row are a pair, and not each one of its own as in `(a)+(b)`. */
const isPair = (open: string, inside: ReadonlyArray<MathElement>): boolean => {
  const close = Option.getOrElse(HashMap.get(CLOSING, open), () => open);
  let depth = 0;
  for (const text of inside.flatMap((el) => Option.toArray(bracketOf(el)))) {
    // the same sign at both ends says nothing of which it is
    if (text === close && depth === 0) return false;
    if (text === open) depth += 1;
    else if (text === close) depth -= 1;
  }
  return true;
};

/** A bracket that is made as high as its row, where only one end has one. */
const isStretched = (el: MathElement): boolean => attribute(el, "stretchy") === "true";

/** Whether an element is a line as high as the brackets around it. */
const isMiddle = (child: MathElement): boolean =>
  isStretched(child) &&
  !/^(?:pre|post)fix$/.test(attribute(child, "form")) &&
  Option.isSome(bracketOf(child));

/** What is between two brackets, apart where a line as high as they are is between it. */
const between = (
  open: string,
  children: ReadonlyArray<MathElement>,
  close: string,
  place: Place,
) => {
  const lines = children.filter(isMiddle).map(textIn);
  const [separator] = lines;
  if (separator === undefined || lines.some((line) => line !== separator))
    return fence(open, [childrenIn(children, place)], close);
  const parts: Array<Array<MathElement>> = [[]];
  for (const child of children) {
    if (isMiddle(child)) parts.push([]);
    else parts.at(-1)?.push(child);
  }
  return fence(
    open,
    parts.map((part) => childrenIn(part, place)),
    close,
    separator,
  );
};

/** A row of its own: in brackets, if it starts and ends with them, or only at one end. */
const grouped: Read = (el, place) => {
  const [first, ...others] = el.children;
  const last = others.at(-1);
  if (first === undefined || last === undefined) return rowOf(el, place);
  const inside = { ...place, style: styleOf(el, place) };
  const open = bracketOf(first);
  const close = bracketOf(last);
  if (Option.isSome(open) && Option.isSome(close)) {
    const inner = others.slice(0, -1);
    return open.value + close.value !== "" && isPair(open.value, inner)
      ? between(open.value, inner, close.value, inside)
      : rowOf(el, place);
  }
  const rest = Option.isSome(open) ? others : el.children.slice(0, -1);
  if (rest.some((child) => Option.isSome(bracketOf(child)))) return rowOf(el, place);
  // a table after one is the cases of a definition
  if (Option.isSome(open) && (isStretched(first) || (rest.length === 1 && last.name === "mtable")))
    return fence(open.value, [childrenIn(rest, inside)], "");
  return Option.isSome(close) && isStretched(last)
    ? fence("", [childrenIn(rest, inside)], close.value)
    : rowOf(el, place);
};

const first: Read = (el, place) => argument(el, 0, place);

const ELEMENTS = HashMap.fromIterable<string, Read>([
  ["mi", identifier],
  [
    "mn",
    (el, place) =>
      textNodes(
        textIn(el),
        Option.getOrElse(styleOf(el, place), () => "normal"),
      ),
  ],
  ["mo", sign],
  ["mtext", words],
  ["ms", (el, place) => words(el, place)],
  ["mspace", space],
  ["mrow", grouped],
  ["mfrac", fraction],
  ["msqrt", (el, place) => [{ _tag: "Root", degree: Option.none(), body: rowOf(el, place) }]],
  [
    "mroot",
    (el, place) => [{ _tag: "Root", degree: script(el, 1, place), body: argument(el, 0, place) }],
  ],
  ["msub", atEnd(1, 0)],
  ["msup", atEnd(0, 1)],
  ["msubsup", atEnd(1, 2)],
  ["munder", around],
  ["mover", around],
  ["munderover", around],
  ["mmultiscripts", tensor],
  ["mfenced", fenced],
  ["menclose", enclosed],
  ["mtable", table],
  // the mathematics, and not what it is in another notation
  ["semantics", first],
  ["maction", first],
  ["annotation", () => []],
  ["annotation-xml", () => []],
  // what is measured, but not shown
  ["mphantom", () => []],
  ["none", () => []],
  ["mprescripts", () => []],
]);

const elementOf: Read = (el, place) => {
  if (place.depth > MAX_MATH_DEPTH) {
    const text = textIn(el);
    return text === "" ? [] : [{ _tag: "Words", text }];
  }
  const read = HashMap.get(ELEMENTS, el.name);
  return Option.isSome(read) ? read.value(el, place) : rowOf(el, place);
};

const isPrime = (node: MathNode): boolean =>
  Predicate.isTagged(node, "Symbol") && node.text === "′";

/** What a prime that is the base of a subscript has, which is for what is before it. */
const primeWithSub = (node: MathNode): Option.Option<MathScripts> =>
  Predicate.isTagged(node, "Scripts") &&
  !node.isStacked &&
  Option.isNone(node.sup) &&
  Array.isReadonlyArrayNonEmpty(node.base) &&
  node.base.every(isPrime)
    ? Option.some(node)
    : Option.none();

/** Primes that come after what they are of are scripts of it. */
const withPrimes = (row: MathRow): MathRow => {
  const out: Array<MathNode> = [];
  let primes: Array<MathNode> = [];
  const end = (sub: Option.Option<MathRow>): void => {
    const base = out.pop();
    if (base !== undefined) out.push(...scripts([base], sub, Option.some(primes), false));
    primes = [];
  };
  for (const node of row) {
    const last = primeWithSub(node);
    if (isPrime(node) && Array.isArrayNonEmpty(out)) {
      primes.push(node);
    } else if (Option.isSome(last) && Array.isArrayNonEmpty(out)) {
      primes.push(...last.value.base);
      end(last.value.sub);
    } else {
      if (Array.isReadonlyArrayNonEmpty(primes)) end(Option.none());
      // primes that nothing is before are what they are
      if (isPrime(node)) return row;
      out.push(node);
    }
  }
  if (Array.isReadonlyArrayNonEmpty(primes)) end(Option.none());
  return out;
};

const childrenIn = (children: ReadonlyArray<MathElement>, place: Place): MathRow => {
  const inside = { ...place, depth: place.depth + 1 };
  const row = children.flatMap((child, index) => {
    const before = children[index - 1];
    // the space that goes with a function's name
    const isApplied =
      child.name === "mspace" && before !== undefined && textIn(before) === "\u2061";
    return isApplied ? [] : elementOf(child, inside);
  });
  return withPrimes(row);
};

/** All that is in an element, in order. */
const rowOf: Read = (el, place) => childrenIn(el.children, { ...place, style: styleOf(el, place) });

/** The mathematics of a `math` element. */
export const readMathml = (el: MathElement): MathRow =>
  rowOf(el, {
    depth: 0,
    style: Option.none(),
    isDisplay: attribute(el, "display") === "block",
  });
