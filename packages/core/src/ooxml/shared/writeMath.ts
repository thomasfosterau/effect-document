/** Mathematics as Office Math, the equations of Word and PowerPoint. */

import * as Array from "effect/Array";
import * as HashSet from "effect/HashSet";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  MAX_MATH_DEPTH,
  type MathAccent,
  type MathFence,
  type MathGrid,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathStyle,
  type MathSymbol,
} from "../../math/ast.ts";
import { FUNCTIONS, INTEGRALS, LARGE, markOf, RELATIONS } from "../../math/symbols.ts";
import { escapeAttr, escapeXml } from "./xml.ts";

export const NS_MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";

const val = (name: string, value: string): string => `<m:${name} m:val="${escapeAttr(value)}"/>`;

const STYLES: Record<MathStyle, string> = {
  normal: "",
  upright: val("sty", "p"),
  bold: val("sty", "b"),
  boldItalic: val("sty", "bi"),
  script: val("scr", "script") + val("sty", "p"),
  fraktur: val("scr", "fraktur") + val("sty", "p"),
  double: val("scr", "double-struck") + val("sty", "p"),
  sans: val("scr", "sans-serif") + val("sty", "p"),
  mono: val("scr", "monospace") + val("sty", "p"),
};

/** A run's properties where its text is words, and not mathematics. */
const WORDS = "<m:nor/>";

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

/** Writes Office Math, whose runs have the properties `runProperties` of the format that it is in. */
class MathWriter {
  private readonly runProperties: string;

  constructor(runProperties: string) {
    this.runProperties = runProperties;
  }

  private run(text: string, properties: string): string {
    const own = properties === "" ? "" : `<m:rPr>${properties}</m:rPr>`;
    return `<m:r>${own}${this.runProperties}<m:t xml:space="preserve">${escapeXml(text)}</m:t></m:r>`;
  }

  private argument(name: string, content: MathRow, depth: number): string {
    return `<m:${name}>${this.row(
      Array.isReadonlyArrayEmpty(content) ? NOTHING : content,
      depth,
    )}</m:${name}>`;
  }

  /** Everything one after the other, an operator with what it is of. */
  row(row: MathRow, depth: number): string {
    if (depth > MAX_MATH_DEPTH) return "";
    const out: Array<string> = [];
    let index = 0;
    while (index < row.length) {
      const node = row[index];
      if (node === undefined) break;
      const end = this.takes(row, index);
      out.push(
        (end > index + 1 || isNamed(node)) && depth < MAX_MATH_DEPTH
          ? this.applied(node, row.slice(index + 1, end), depth + 1)
          : this.node(node, depth + 1),
      );
      index = depth < MAX_MATH_DEPTH ? Math.max(end, index + 1) : index + 1;
    }
    return out.join("");
  }

  /** The index after what the node at `index` is of, or after itself. */
  private takes(row: MathRow, index: number): number {
    const node = row[index];
    if (node === undefined) return index;
    if (Option.isSome(largeOf(node))) return rangeEnd(row, index + 1);
    if (isFunction(node)) return operandEnd(row, index + 1);
    // scripts before something
    return Predicate.isTagged(node, "Scripts") && Array.isReadonlyArrayEmpty(node.base)
      ? Math.min(index + 2, row.length)
      : index + 1;
  }

  private applied(node: MathNode, operand: MathRow, depth: number): string {
    const sign = largeOf(node);
    if (Option.isSome(sign)) return this.nary(sign.value, node, operand, depth);
    if (isFunction(node))
      return `<m:func><m:fName>${this.node(node, depth)}</m:fName>${this.argument("e", operand, depth)}</m:func>`;
    const { sub, sup } = scriptsOf(node);
    return `<m:sPre>${this.argument("sub", sub, depth)}${this.argument("sup", sup, depth)}${this.argument("e", operand, depth)}</m:sPre>`;
  }

  private nary(sign: string, node: MathNode, operand: MathRow, depth: number): string {
    const { sub, sup, isStacked } = scriptsOf(node);
    const limit = (name: "sub" | "sup", row: MathRow): string =>
      Array.isReadonlyArrayEmpty(row) ? `<m:${name}/>` : this.argument(name, row, depth);
    const hides = (name: "sub" | "sup", row: MathRow): string =>
      Array.isReadonlyArrayEmpty(row) ? val(`${name}Hide`, "1") : "";
    const isUnder = isStacked || !HashSet.has(INTEGRALS, sign);
    return (
      `<m:nary><m:naryPr>${val("chr", sign)}${val("limLoc", isUnder ? "undOvr" : "subSup")}` +
      `${hides("sub", sub)}${hides("sup", sup)}</m:naryPr>` +
      `${limit("sub", sub)}${limit("sup", sup)}${this.argument("e", operand, depth)}</m:nary>`
    );
  }

  private symbol(node: MathSymbol): string {
    // what lines are aligned at, where it is not words
    if (node.text === "&") return this.run("&", WORDS);
    return this.run(node.text, isGreekCapital(node) ? STYLES.upright : STYLES[node.style]);
  }

  /** What scripts are of: the name of a function is only that, as it is in its place already. */
  private base(base: MathRow, depth: number): string {
    const [only, ...more] = base;
    if (only === undefined) return this.row(NOTHING, depth);
    return Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Operator")
      ? this.node(only, depth)
      : this.row(base, depth);
  }

  private scripts(node: MathScripts, depth: number): string {
    const { base, isStacked } = node;
    const { sub, sup } = scriptsOf(node);
    const inside = this.base(base, depth);
    const hasBoth = Option.isSome(node.sub) && Option.isSome(node.sup);
    if (isStacked) {
      const limit = (name: string, core: string, row: MathRow): string =>
        `<m:${name}><m:e>${core}</m:e>${this.argument("lim", row, depth)}</m:${name}>`;
      const over = Option.isSome(node.sup) ? limit("limUpp", inside, sup) : inside;
      return Option.isSome(node.sub) ? limit("limLow", over, sub) : over;
    }
    const name = hasBoth ? "sSubSup" : Option.isSome(node.sub) ? "sSub" : "sSup";
    return (
      `<m:${name}><m:e>${inside}</m:e>` +
      (Option.isSome(node.sub) ? this.argument("sub", sub, depth) : "") +
      (Option.isSome(node.sup) ? this.argument("sup", sup, depth) : "") +
      `</m:${name}>`
    );
  }

  private fence({ open, close, separator, parts }: MathFence, depth: number): string {
    const isCase = open === "{" && close === "";
    return (
      `<m:d><m:dPr>${val("begChr", open)}${val("sepChr", separator)}${val("endChr", close)}</m:dPr>` +
      parts
        .map((part) => {
          const [only, ...more] = part;
          return isCase && Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Grid")
            ? `<m:e>${this.grid(only, depth, "left")}</m:e>`
            : this.argument("e", part, depth);
        })
        .join("") +
      "</m:d>"
    );
  }

  private grid({ kind, rows }: MathGrid, depth: number, side: "center" | "left"): string {
    if (kind === "aligned")
      return `<m:eqArr>${rows
        .map(
          (cells) =>
            `<m:e>${cells.map((cell) => this.row(cell, depth)).join(this.run("&", "")) || this.row(NOTHING, depth)}</m:e>`,
        )
        .join("")}</m:eqArr>`;
    const columns = Math.max(1, ...rows.map((cells) => cells.length));
    const line = (cells: ReadonlyArray<MathRow>): string =>
      `<m:mr>${Array.makeBy(columns, (index) => this.argument("e", cells[index] ?? [], depth)).join("")}</m:mr>`;
    return (
      `<m:m><m:mPr><m:mcs><m:mc><m:mcPr>${val("count", String(columns))}${val("mcJc", side)}</m:mcPr></m:mc></m:mcs></m:mPr>` +
      `${rows.map(line).join("")}</m:m>`
    );
  }

  private accent({ mark, body }: MathAccent, depth: number): string {
    const inside = this.argument("e", body, depth);
    return Option.match(markOf(mark), {
      onNone: () => this.row(body, depth),
      onSome: ({ kind, character }) =>
        Match.value(kind).pipe(
          Match.when(
            "accent",
            () => `<m:acc><m:accPr>${val("chr", character)}</m:accPr>${inside}</m:acc>`,
          ),
          Match.whenOr(
            "over",
            "under",
            (side) =>
              `<m:bar><m:barPr>${val("pos", side === "over" ? "top" : "bot")}</m:barPr>${inside}</m:bar>`,
          ),
          Match.when(
            "braceOver",
            () =>
              `<m:groupChr><m:groupChrPr>${val("chr", character)}${val("pos", "top")}${val("vertJc", "bot")}</m:groupChrPr>${inside}</m:groupChr>`,
          ),
          Match.when(
            "braceUnder",
            () =>
              `<m:groupChr><m:groupChrPr>${val("chr", character)}</m:groupChrPr>${inside}</m:groupChr>`,
          ),
          Match.when("box", () => `<m:borderBox>${inside}</m:borderBox>`),
          Match.exhaustive,
        ),
    });
  }

  private node(node: MathNode, depth: number): string {
    return Match.valueTags(node, {
      Symbol: (sign) => this.symbol(sign),
      Words: ({ text }) => this.run(text, WORDS),
      Operator: ({ name }) => this.run(name, STYLES.upright),
      Space: ({ text }) => this.run(text, ""),
      Fraction: ({ top, bottom, line }) =>
        `<m:f>${line === "bar" ? "" : `<m:fPr>${val("type", line === "none" ? "noBar" : "skw")}</m:fPr>`}` +
        `${this.argument("num", top, depth)}${this.argument("den", bottom, depth)}</m:f>`,
      Scripts: (scripts) => this.scripts(scripts, depth),
      Root: ({ degree, body }) =>
        `<m:rad>${Option.match(degree, {
          onNone: () => `<m:radPr>${val("degHide", "1")}</m:radPr><m:deg/>`,
          onSome: (row) => this.argument("deg", row, depth),
        })}${this.argument("e", body, depth)}</m:rad>`,
      Fence: (fence) => this.fence(fence, depth),
      Grid: (grid) => this.grid(grid, depth, "center"),
      Accent: (accent) => this.accent(accent, depth),
      Unknown: ({ source }) => this.run(source, WORDS),
    });
  }
}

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

/** An `m:oMath` of `row`, or nothing for an empty one. */
export const mathXml = (row: MathRow, runProperties: string): string =>
  Array.isReadonlyArrayEmpty(row)
    ? ""
    : `<m:oMath>${new MathWriter(runProperties).row(row, 0)}</m:oMath>`;
