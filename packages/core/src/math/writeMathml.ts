/** Mathematics as MathML: the part of it that browsers show (MathML Core), with its TeX beside it. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Math as Equation } from "../schema/index.ts";
import {
  isFunction,
  isLetter,
  MAX_MATH_DEPTH,
  type MathAccent,
  type MathFence,
  type MathFraction,
  type MathGrid,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathSymbol,
} from "./ast.ts";
import type { MathElement } from "./element.ts";
import { styledLetter } from "./letters.ts";
import { readTex } from "./readTex.ts";
import { LARGE, markOf } from "./symbols.ts";

type Elements = ReadonlyArray<MathElement>;
type Attributes = Readonly<Record<string, string>>;

const element = (name: string, children: Elements, attrs: Attributes = {}): MathElement => ({
  name,
  attrs,
  children,
  text: "",
});

const token = (name: string, text: string, attrs: Attributes = {}): MathElement => ({
  name,
  attrs,
  children: [],
  text,
});

/** One element for a row, as the elements of a fraction or a script each are. */
const single = (row: MathRow, depth: number): MathElement => {
  const [only, ...more] = rowOf(row, depth);
  return only !== undefined && Array.isReadonlyArrayEmpty(more)
    ? only
    : element("mrow", only === undefined ? [] : [only, ...more]);
};

const BRACKETS = HashSet.fromIterable("()[]{}⟨⟩⌊⌋⌈⌉⟦⟧|‖");

/** Signs that stand for something, as letters do. */
const ORDINARY = HashSet.fromIterable("∞∅℧°′‵⊤⊥♭♮♯♣♢♡♠△□■✓✠§¶©£…⋯⋮⋱");

const symbolOf = ({ text, style }: MathSymbol): MathElement => {
  if (/^\d/.test(text))
    return token(
      "mn",
      style === "normal" || style === "upright"
        ? text
        : Array.fromIterable(text)
            .map((digit) => styledLetter(digit, style))
            .join(""),
    );
  if (isLetter(text)) {
    // a letter alone is slanted, and TeX's Greek capitals are not
    const isUpright = style === "upright" || (style === "normal" && /^[Α-Ω]$/u.test(text));
    return isUpright
      ? token("mi", text, { mathvariant: "normal" })
      : token("mi", style === "normal" ? text : styledLetter(text, style));
  }
  if (HashSet.has(ORDINARY, text)) return token("mi", text, { mathvariant: "normal" });
  return token("mo", text, HashSet.has(BRACKETS, text) ? { stretchy: "false" } : {});
};

/** Spaces at the ends of words, which would not be shown. */
const wordsOf = (text: string): MathElement =>
  token(
    "mtext",
    text.replaceAll(/^ +| +$/g, (spaces) => "\u00a0".repeat(spaces.length)),
  );

/** How wide each of the characters for a space is, in ems. */
const WIDTHS = HashMap.make(
  ["\u2003", "1em"],
  ["\u2002", "0.5em"],
  ["\u2004", "0.2778em"],
  ["\u205f", "0.2222em"],
  ["\u2009", "0.1667em"],
);

const spaceOf = (text: string): MathElement =>
  Option.match(HashMap.get(WIDTHS, text), {
    onNone: () => token("mtext", "\u00a0"),
    onSome: (width) => token("mspace", "", { width }),
  });

const fractionOf = ({ top, bottom, line }: MathFraction, depth: number): MathElement =>
  element(
    "mfrac",
    [single(top, depth), single(bottom, depth)],
    line === "bar" ? {} : line === "none" ? { linethickness: "0" } : { bevelled: "true" },
  );

/** What scripts are of. The name of a function that has them under it in an equation has them beside it in text. */
const baseOf = ({ base, isStacked }: MathScripts, depth: number): MathElement => {
  const [only, ...more] = base;
  return isStacked && Predicate.isTagged(only, "Operator") && Array.isReadonlyArrayEmpty(more)
    ? token("mo", only.name, { movablelimits: "true" })
    : single(base, depth);
};

const scriptsOf = (node: MathScripts, depth: number): MathElement => {
  const base = baseOf(node, depth);
  const [below, above] = node.isStacked ? ["munder", "mover"] : ["msub", "msup"];
  const both = node.isStacked ? "munderover" : "msubsup";
  const rows = [...Option.toArray(node.sub), ...Option.toArray(node.sup)];
  return element(rows.length > 1 ? both : Option.isSome(node.sub) ? below : above, [
    base,
    ...rows.map((row) => single(row, depth)),
  ]);
};

const bracket = (text: string, form: "prefix" | "postfix"): Elements =>
  text === "" ? [] : [token("mo", text, { fence: "true", form, stretchy: "true" })];

const fenceOf = ({ open, close, separator, parts }: MathFence, depth: number): MathElement =>
  element("mrow", [
    ...bracket(open, "prefix"),
    ...Array.intersperse(
      parts.map((part): Elements => {
        const [only, ...more] = part;
        const isCases = open === "{" && close === "" && Array.isReadonlyArrayEmpty(more);
        return isCases && Predicate.isTagged(only, "Grid")
          ? [gridOf(only, depth, () => "left")]
          : rowOf(part, depth);
      }),
      [token("mo", separator, { stretchy: "true" })],
    ).flat(),
    ...bracket(close, "postfix"),
  ]);

const gridOf = (
  { kind, rows }: MathGrid,
  depth: number,
  side: (column: number) => "left" | "right" | "center" = kind === "aligned"
    ? (column) => (column % 2 === 0 ? "right" : "left")
    : () => "center",
): MathElement => {
  const columns = rows.reduce((most, cells) => Math.max(most, cells.length), 1);
  // columns that are aligned at a sign have no space there
  const spacing = (column: number): string =>
    kind === "matrix" ? "" : column % 2 === 0 ? ";padding-right:0" : ";padding-left:0";
  return element(
    "mtable",
    rows.map((cells) =>
      element(
        "mtr",
        Array.makeBy(columns, (column) =>
          element(
            "mtd",
            rowOf(cells[column] ?? [], depth),
            kind === "matrix" && side(column) === "center"
              ? {}
              : { style: `text-align:${side(column)}${spacing(column)}` },
          ),
        ),
      ),
    ),
    kind === "aligned"
      ? { displaystyle: "true", columnalign: Array.makeBy(columns, side).join(" ") }
      : {},
  );
};

/** The signs that marks are, where a browser sets them over or under something. */
const SIGNS = HashMap.make(
  ["\u0302", "^"],
  ["\u0303", "~"],
  ["\u20d7", "→"],
  ["\u0304", "¯"],
  ["\u030c", "ˇ"],
  ["\u0306", "˘"],
  ["\u0301", "´"],
  ["\u0300", "`"],
  ["\u0307", "˙"],
  ["\u0308", "¨"],
  ["\u030a", "˚"],
  ["\u20d6", "←"],
  ["\u20e1", "↔"],
  ["\u0305", "‾"],
  ["\u0332", "_"],
);

const accentOf = ({ mark, body }: MathAccent, depth: number): MathElement => {
  const inside = single(body, depth);
  const found = markOf(mark);
  if (Option.isNone(found)) return inside;
  const { kind, character } = found.value;
  if (kind === "box") return element("menclose", [inside], { notation: "box" });
  const isUnder = kind === "under" || kind === "braceUnder";
  const isOne = kind === "accent" && body.length === 1;
  const sign = Option.getOrElse(HashMap.get(SIGNS, character), () => character);
  return element(
    isUnder ? "munder" : "mover",
    [inside, token("mo", sign, { stretchy: isOne ? "false" : "true" })],
    isUnder ? { accentunder: "true" } : { accent: "true" },
  );
};

const nodeOf = (node: MathNode, depth: number): MathElement =>
  Match.valueTags(node, {
    Symbol: symbolOf,
    Words: ({ text }) => wordsOf(text),
    // a name of one letter is not slanted
    Operator: ({ name }) => token("mi", name, name.length === 1 ? { mathvariant: "normal" } : {}),
    Space: ({ text }) => spaceOf(text),
    Fraction: (fraction) => fractionOf(fraction, depth),
    Scripts: (scripts) => scriptsOf(scripts, depth),
    Root: ({ degree, body }) =>
      Option.match(degree, {
        onNone: () => element("msqrt", rowOf(body, depth)),
        onSome: (row) => element("mroot", [single(body, depth), single(row, depth)]),
      }),
    Fence: (fence) => fenceOf(fence, depth),
    Grid: (grid) => gridOf(grid, depth),
    Accent: (accent) => accentOf(accent, depth),
    Unknown: ({ source }) => token("mtext", source),
  });

/** What comes between a function's name and what it is of: a space, but before a bracket. */
const applied = (node: MathNode, next: MathNode): Elements => {
  if (!isFunction(node) || Predicate.isTagged(next, "Space")) return [];
  if (Predicate.isTagged(next, "Symbol") && !isLetter(next.text) && !/^\d/.test(next.text))
    return HashSet.has(LARGE, next.text) ? [APPLIED, THIN] : [APPLIED];
  return Predicate.isTagged(next, "Fence") ? [APPLIED] : [APPLIED, THIN];
};

const APPLIED = token("mo", "\u2061");
const THIN = token("mspace", "", { width: "0.1667em" });

const rowOf = (row: MathRow, depth: number): Elements =>
  depth > MAX_MATH_DEPTH
    ? []
    : row.flatMap((node, index) => [
        nodeOf(node, depth + 1),
        ...row.slice(index + 1, index + 2).flatMap((next) => applied(node, next)),
      ]);

/** An equation as a `math` element, which has its TeX too: what reads it has what was written. */
export const mathmlOf = ({ mathType, text }: Equation): MathElement =>
  element(
    "math",
    [
      element("semantics", [
        element("mrow", rowOf(readTex(text), 0)),
        token("annotation", text, { encoding: "application/x-tex" }),
      ]),
    ],
    mathType === "display" ? { display: "block" } : {},
  );
