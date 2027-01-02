/** Mathematics as Office Math, the equations of Word, PowerPoint and RTF. */

import * as Array from "effect/Array";
import * as HashSet from "effect/HashSet";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  MAX_MATH_DEPTH,
  type MathAccent,
  type MathFence,
  type MathFraction,
  type MathGrid,
  type MathNode,
  type MathRoot,
  type MathRow,
  type MathScripts,
  type MathStyle,
  type MathSymbol,
} from "./ast.ts";
import { FUNCTIONS, INTEGRALS, LARGE, markOf, RELATIONS } from "./symbols.ts";
import { readTex } from "./readTex.ts";
import type { Math as Equation } from "../schema/index.ts";
import { element, type MathElement, valued } from "./office.ts";

type Elements = ReadonlyArray<MathElement>;

const STYLES: Record<MathStyle, Elements> = {
  normal: [],
  upright: [valued("sty", "p")],
  bold: [valued("sty", "b")],
  boldItalic: [valued("sty", "bi")],
  script: [valued("scr", "script"), valued("sty", "p")],
  fraktur: [valued("scr", "fraktur"), valued("sty", "p")],
  double: [valued("scr", "double-struck"), valued("sty", "p")],
  sans: [valued("scr", "sans-serif"), valued("sty", "p")],
  mono: [valued("scr", "monospace"), valued("sty", "p")],
};

/** A run's properties where its text is words, and not mathematics. */
const WORDS: Elements = [element("nor", [])];

/** What is shown for nothing, where Office would show a box to fill in. */
const NOTHING: MathRow = [{ _tag: "Symbol", text: "\u200b", style: "normal" }];

/** Greek capitals, which TeX sets upright and Office like every letter. */
const isGreekCapital = ({ text, style }: MathSymbol): boolean =>
  style === "normal" && /^[Α-Ω]$/u.test(text);

const isSign = (node: MathNode, texts: HashSet.HashSet<string>): boolean =>
  Predicate.isTagged(node, "Symbol") && HashSet.has(texts, node.text);

const OPENERS = HashSet.fromIterable("([{⟨⌊⌈");
const CLOSERS = HashSet.fromIterable(")]}⟩⌋⌉");
/** Signs that end what a function is of: `sin x + 1` is not of `x + 1`. */
const isOperand = (node: MathNode): boolean =>
  !Predicate.isTagged(node, "Operator") &&
  (!Predicate.isTagged(node, "Symbol") || /^(?:\p{L}|\p{N})/u.test(node.text));

/** How many of `row`, from `start`, a large operator ranges over: up to a relation, or a bracket it is in. */
const rangeEnd = (row: MathRow, start: number): number => {
  let open = 0;
  for (let index = start; index < row.length; index++) {
    const node = row[index];
    if (node === undefined) break;
    if (isSign(node, OPENERS)) open++;
    else if (isSign(node, CLOSERS) && open-- === 0) return index;
    else if (open === 0 && isSign(node, RELATIONS)) return index;
  }
  return row.length;
};

/** Where what a function is of ends: what is in brackets after it, or the letters and numbers. */
const operandEnd = (row: MathRow, start: number): number => {
  const first = row[start];
  if (first === undefined) return start;
  if (isSign(first, OPENERS)) return Math.min(rangeEnd(row, start), row.length);
  if (Predicate.isTagged(first, "Space")) return operandEnd(row, start + 1);
  const end = row.findIndex((node, index) => index >= start && !isOperand(node));
  return end < 0 ? row.length : end;
};

/** The sign of a large operator, on its own or with what it ranges over. */
const largeOf = (node: MathNode): Option.Option<string> => {
  const base = Predicate.isTagged(node, "Scripts") ? node.base : [node];
  const [only, ...more] = base;
  return only !== undefined &&
    Array.isReadonlyArrayEmpty(more) &&
    Predicate.isTagged(only, "Symbol") &&
    HashSet.has(LARGE, only.text)
    ? Option.some(only.text)
    : Option.none();
};

/** Whether a node is a function's name, on its own or with something under or over it. */
const isFunction = (node: MathNode): boolean =>
  Predicate.isTagged(node, "Operator") ||
  (Predicate.isTagged(node, "Scripts") &&
    node.base.length === 1 &&
    node.base.every(Predicate.isTagged("Operator")));

/** Whether a function's name is not a usual one, so that only its place says that it is one. */
const isNamed = (node: MathNode): boolean =>
  Predicate.isTagged(node, "Operator")
    ? !HashSet.has(FUNCTIONS, node.name)
    : isFunction(node) && Predicate.isTagged(node, "Scripts") && node.base.every(isNamed);

const run = (text: string, properties: Elements): MathElement =>
  element("r", [
    ...(Array.isReadonlyArrayEmpty(properties) ? [] : [element("rPr", properties)]),
    { name: "t", attrs: {}, children: [], text },
  ]);

const argument = (name: string, content: MathRow, depth: number): MathElement =>
  element(name, rowOf(Array.isReadonlyArrayEmpty(content) ? NOTHING : content, depth));

/** Everything one after the other, an operator with what it is of. */
const rowOf = (row: MathRow, depth: number): Elements => {
  if (depth > MAX_MATH_DEPTH) return [];
  const out: Array<MathElement> = [];
  let index = 0;
  while (index < row.length) {
    const node = row[index];
    if (node === undefined) break;
    const end = takes(row, index);
    const isApplied = (end > index + 1 || isNamed(node)) && depth < MAX_MATH_DEPTH;
    const written = isApplied
      ? applied(node, row.slice(index + 1, end), depth + 1)
      : nodeOf(node, depth + 1);
    for (const el of written) out.push(el);
    index = depth < MAX_MATH_DEPTH ? Math.max(end, index + 1) : index + 1;
  }
  return out;
};

/** The index after what the node at `index` is of, or after itself. */
const takes = (row: MathRow, index: number): number => {
  const node = row[index];
  if (node === undefined) return index;
  if (Option.isSome(largeOf(node))) return rangeEnd(row, index + 1);
  if (isFunction(node)) return operandEnd(row, index + 1);
  // scripts before something
  return Predicate.isTagged(node, "Scripts") && Array.isReadonlyArrayEmpty(node.base)
    ? Math.min(index + 2, row.length)
    : index + 1;
};

const applied = (node: MathNode, operand: MathRow, depth: number): Elements => {
  const sign = largeOf(node);
  if (Option.isSome(sign)) return [naryOf(sign.value, node, operand, depth)];
  if (isFunction(node))
    return [
      element("func", [element("fName", nodeOf(node, depth)), argument("e", operand, depth)]),
    ];
  const { sub, sup } = scriptsOf(node);
  return [
    element("sPre", [
      argument("sub", sub, depth),
      argument("sup", sup, depth),
      argument("e", operand, depth),
    ]),
  ];
};

/** What says that an operator has no such limit. */
const hides = (name: "sub" | "sup", row: MathRow): Elements =>
  Array.isReadonlyArrayEmpty(row) ? [valued(`${name}Hide`, "1")] : [];

const naryOf = (sign: string, node: MathNode, operand: MathRow, depth: number): MathElement => {
  const { sub, sup, isStacked } = scriptsOf(node);
  const limit = (name: "sub" | "sup", row: MathRow): MathElement =>
    Array.isReadonlyArrayEmpty(row) ? element(name, []) : argument(name, row, depth);
  const isUnder = isStacked || !HashSet.has(INTEGRALS, sign);
  return element("nary", [
    element("naryPr", [
      valued("chr", sign),
      valued("limLoc", isUnder ? "undOvr" : "subSup"),
      ...hides("sub", sub),
      ...hides("sup", sup),
    ]),
    limit("sub", sub),
    limit("sup", sup),
    argument("e", operand, depth),
  ]);
};

const symbolOf = (node: MathSymbol): MathElement =>
  // what lines are aligned at, where it is not words
  node.text === "&"
    ? run("&", WORDS)
    : run(node.text, isGreekCapital(node) ? STYLES.upright : STYLES[node.style]);

/** What scripts are of: the name of a function is only that, as it is in its place already. */
const baseOf = (base: MathRow, depth: number): Elements => {
  const [only, ...more] = base;
  if (only === undefined) return rowOf(NOTHING, depth);
  return Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Operator")
    ? nodeOf(only, depth)
    : rowOf(base, depth);
};

const scripted = (node: MathScripts, depth: number): Elements => {
  const { sub, sup } = scriptsOf(node);
  const inside = baseOf(node.base, depth);
  const [hasSub, hasSup] = [Option.isSome(node.sub), Option.isSome(node.sup)];
  if (node.isStacked) {
    const limit = (name: string, core: Elements, row: MathRow): Elements => [
      element(name, [element("e", core), argument("lim", row, depth)]),
    ];
    const over = hasSup ? limit("limUpp", inside, sup) : inside;
    return hasSub ? limit("limLow", over, sub) : over;
  }
  return [
    element(hasSub && hasSup ? "sSubSup" : hasSub ? "sSub" : "sSup", [
      element("e", inside),
      ...(hasSub ? [argument("sub", sub, depth)] : []),
      ...(hasSup ? [argument("sup", sup, depth)] : []),
    ]),
  ];
};

const fenceOf = ({ open, close, separator, parts }: MathFence, depth: number): MathElement => {
  const isCase = open === "{" && close === "";
  return element("d", [
    element("dPr", [valued("begChr", open), valued("sepChr", separator), valued("endChr", close)]),
    ...parts.map((part) => {
      const [only, ...more] = part;
      return isCase && Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Grid")
        ? element("e", [gridOf(only, depth, "left")])
        : argument("e", part, depth);
    }),
  ]);
};

/** A line's cells, with the mark that they are aligned at between them. */
const alignedLine = (cells: ReadonlyArray<MathRow>, depth: number): MathElement => {
  const line = cells.flatMap((cell, index) => [
    ...(index === 0 ? [] : [run("&", [])]),
    ...rowOf(cell, depth),
  ]);
  return element("e", Array.isReadonlyArrayEmpty(line) ? rowOf(NOTHING, depth) : line);
};

const gridOf = ({ kind, rows }: MathGrid, depth: number, side: "center" | "left"): MathElement => {
  if (kind === "aligned")
    return element(
      "eqArr",
      rows.map((cells) => alignedLine(cells, depth)),
    );
  const columns = rows.reduce((most, cells) => Math.max(most, cells.length), 1);
  return element("m", [
    element("mPr", [
      element("mcs", [
        element("mc", [element("mcPr", [valued("count", String(columns)), valued("mcJc", side)])]),
      ]),
    ]),
    ...rows.map((cells) =>
      element(
        "mr",
        Array.makeBy(columns, (index) => argument("e", cells[index] ?? [], depth)),
      ),
    ),
  ]);
};

const accentOf = ({ mark, body }: MathAccent, depth: number): Elements => {
  const found = markOf(mark);
  if (Option.isNone(found)) return rowOf(body, depth);
  const { kind, character } = found.value;
  const around = (name: string, properties: Elements): Elements => [
    element(name, [element(`${name}Pr`, properties), argument("e", body, depth)]),
  ];
  return Match.value(kind).pipe(
    Match.when("accent", () => around("acc", [valued("chr", character)])),
    Match.when("over", () => around("bar", [valued("pos", "top")])),
    Match.when("under", () => around("bar", [valued("pos", "bot")])),
    Match.when("braceOver", () =>
      around("groupChr", [valued("chr", character), valued("pos", "top"), valued("vertJc", "bot")]),
    ),
    Match.when("braceUnder", () => around("groupChr", [valued("chr", character)])),
    Match.when("box", () => [element("borderBox", [argument("e", body, depth)])]),
    Match.exhaustive,
  );
};

const fractionOf = ({ top, bottom, line }: MathFraction, depth: number): MathElement =>
  element("f", [
    ...(line === "bar"
      ? []
      : [element("fPr", [valued("type", line === "none" ? "noBar" : "skw")])]),
    argument("num", top, depth),
    argument("den", bottom, depth),
  ]);

const rootOf = ({ degree, body }: MathRoot, depth: number): MathElement =>
  element("rad", [
    ...Option.match(degree, {
      onNone: () => [element("radPr", [valued("degHide", "1")]), element("deg", [])],
      onSome: (row) => [argument("deg", row, depth)],
    }),
    argument("e", body, depth),
  ]);

const nodeOf = (node: MathNode, depth: number): Elements =>
  Match.valueTags(node, {
    Symbol: (sign) => [symbolOf(sign)],
    Words: ({ text }) => [run(text, WORDS)],
    Operator: ({ name }) => [run(name, STYLES.upright)],
    Space: ({ text }) => [run(text, [])],
    Fraction: (fraction) => [fractionOf(fraction, depth)],
    Scripts: (scripts) => scripted(scripts, depth),
    Root: (root) => [rootOf(root, depth)],
    Fence: (fence) => [fenceOf(fence, depth)],
    Grid: (grid) => [gridOf(grid, depth, "center")],
    Accent: (accent) => accentOf(accent, depth),
    Unknown: ({ source }) => [run(source, WORDS)],
  });

interface ScriptRows {
  readonly sub: MathRow;
  readonly sup: MathRow;
  readonly isStacked: boolean;
}

const scriptsOf = (node: MathNode): ScriptRows =>
  Predicate.isTagged(node, "Scripts")
    ? {
        sub: Option.getOrElse(node.sub, (): MathRow => []),
        sup: Option.getOrElse(node.sup, (): MathRow => []),
        isStacked: node.isStacked,
      }
    : { sub: [], sup: [], isStacked: false };

/** An `oMath` of `row`. */
export const officeMath = (row: MathRow): MathElement => element("oMath", rowOf(row, 0));

/** An equation, an `oMathPara` where it is on a line of its own, or nothing for an empty one. */
export const officeEquation = ({ mathType, text }: Equation): Elements => {
  const row = readTex(text);
  if (Array.isReadonlyArrayEmpty(row)) return [];
  const equation = officeMath(row);
  return [mathType === "inline" ? equation : element("oMathPara", [equation])];
};
