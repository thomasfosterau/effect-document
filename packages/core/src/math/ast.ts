/**
 * Mathematics as a tree, between its notations: TeX, which a document's `Math`
 * nodes hold, and those of file formats. It is how an equation is laid out,
 * not what it means.
 */

import type * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

/** How a letter is set. `normal` is the look of TeX's own letters: slanted, and digits upright. */
export type MathStyle =
  | "normal"
  | "upright"
  | "bold"
  | "boldItalic"
  | "script"
  | "fraktur"
  | "double"
  | "sans"
  | "mono";

/** Things one after the other. */
export type MathRow = ReadonlyArray<MathNode>;

/** A letter, a number, or a sign. */
export interface MathSymbol {
  readonly _tag: "Symbol";
  readonly text: string;
  readonly style: MathStyle;
}

/** Text among the mathematics, with its spaces. */
export interface MathWords {
  readonly _tag: "Words";
  readonly text: string;
}

/** A function or an operator with a name, such as `sin` or `lim`. */
export interface MathOperator {
  readonly _tag: "Operator";
  readonly name: string;
}

/** A space of its own, as the character that is as wide. */
export interface MathSpace {
  readonly _tag: "Space";
  readonly text: string;
}

export interface MathFraction {
  readonly _tag: "Fraction";
  readonly top: MathRow;
  readonly bottom: MathRow;
  readonly line: "bar" | "none" | "slanted";
}

/** What is below and above at the end of a base, or right under and over it. */
export interface MathScripts {
  readonly _tag: "Scripts";
  readonly base: MathRow;
  readonly sub: Option.Option<MathRow>;
  readonly sup: Option.Option<MathRow>;
  readonly isStacked: boolean;
}

export interface MathRoot {
  readonly _tag: "Root";
  readonly degree: Option.Option<MathRow>;
  readonly body: MathRow;
}

/** Brackets as high as what is in them; an empty one is not shown. */
export interface MathFence {
  readonly _tag: "Fence";
  readonly open: string;
  readonly close: string;
  /** What is between each of its parts. */
  readonly separator: string;
  readonly parts: ReadonlyArray<MathRow>;
}

/** Cells in rows: a matrix, or equations aligned with each other. */
export interface MathGrid {
  readonly _tag: "Grid";
  readonly kind: "matrix" | "aligned";
  readonly rows: ReadonlyArray<ReadonlyArray<MathRow>>;
}

/** A mark over, under or around all of its body, by its name in TeX. */
export interface MathAccent {
  readonly _tag: "Accent";
  readonly mark: string;
  readonly body: MathRow;
}

/** A piece of TeX that is not known, as it was written. */
export interface MathUnknown {
  readonly _tag: "Unknown";
  readonly source: string;
}

export type MathNode =
  | MathSymbol
  | MathWords
  | MathOperator
  | MathSpace
  | MathFraction
  | MathScripts
  | MathRoot
  | MathFence
  | MathGrid
  | MathAccent
  | MathUnknown;

/** How deep mathematics nests before what is further in is left out. */
export const MAX_MATH_DEPTH = 100;

export const symbol = (text: string, style: MathStyle = "normal"): MathSymbol => ({
  _tag: "Symbol",
  text,
  style,
});

const LETTER = /^\p{L}\u0338?$/u;

/** Whether a symbol is a letter, which has styles; a sign is the same in most. */
export const isLetter = (text: string): boolean => LETTER.test(text);

/** Whether a node is the name of a function, on its own or with scripts. */
export const isFunction = (node: MathNode): boolean =>
  Predicate.isTagged(node, "Operator") ||
  (Predicate.isTagged(node, "Scripts") &&
    node.base.length === 1 &&
    node.base.every(Predicate.isTagged("Operator")));
