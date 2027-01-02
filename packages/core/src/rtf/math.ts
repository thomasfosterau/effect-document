/** Equations: Office Math as groups, `{\msSup{\me{\mr x}}{\msup{\mr 2}}}` for `m:sSup`. */

import * as Array from "effect/Array";
import * as HashSet from "effect/HashSet";
import type { MathElement } from "../math/element.ts";

/** An element that is being read. */
export interface MathGroup extends MathElement {
  readonly attrs: Record<string, string>;
  readonly children: Array<MathGroup>;
  text: string;
}

const group = (name: string): MathGroup => ({ name, attrs: {}, children: [], text: "" });

/** The elements that an equation is. */
const EQUATIONS = HashSet.make("moMath", "moMathPara");

/** The equation that a control word starts. */
export const isEquation = (word: string): boolean => HashSet.has(EQUATIONS, word);

export const startEquation = (word: string): MathGroup => group(word.slice(1));

/** The values of `\mscrN` and `\mstyN`, by their numbers. */
const SCRIPTS = ["roman", "script", "fraktur", "double-struck", "sans-serif", "monospace"];
const STYLES = ["p", "b", "i", "bi"];

/** The properties of a run that are words in its group, and not groups. */
const RUN_PROPERTIES = HashSet.make("mscr", "msty", "mnor", "mlit", "maln", "mbrk");

/** A child of `parent` of this name, made if it is not there. */
const childIn = (parent: MathGroup, name: string): MathGroup => {
  const found = parent.children.find((child) => child.name === name);
  if (found !== undefined) return found;
  const made = group(name);
  parent.children.push(made);
  return made;
};

/** A control word in an equation: what the rest of its group is in. */
export const mathWord = (current: MathGroup, word: string, count = 0): MathGroup => {
  // `\mac`, the character set, is the only other word like these in a paragraph
  if (!/^m[a-zA-Z]/.test(word) || word === "mac") return current;
  const name = word.slice(1);
  const made = group(name);
  if (HashSet.has(RUN_PROPERTIES, word)) {
    const values = word === "mscr" ? SCRIPTS : STYLES;
    made.attrs["val"] = word === "mnor" ? "" : (values[count] ?? "");
    childIn(current, "rPr").children.push(made);
    return current;
  }
  current.children.push(made);
  return made;
};

/** Text in an equation: that of a run, or the value of a property. */
export const mathText = (current: MathGroup, text: string): void => {
  if (current.name === "r") childIn(current, "t").text += text;
  else current.attrs["val"] = (current.attrs["val"] ?? "") + text;
};

const numberOf = (values: ReadonlyArray<string>, value: string, otherwise: number): number => {
  const index = values.indexOf(value);
  return index < 0 ? otherwise : index;
};

const runWords = (properties: ReadonlyArray<MathElement>): string => {
  if (properties.some(({ name }) => name === "nor")) return "\\mnor";
  const value = (name: string): string =>
    properties.find((property) => property.name === name)?.attrs["val"] ?? "";
  return `\\mscr${numberOf(SCRIPTS, value("scr"), 0)}\\msty${numberOf(STYLES, value("sty"), 2)}`;
};

const groupOf = (
  { name, attrs, children }: MathElement,
  font: string,
  escape: (text: string) => string,
): string => {
  if (name === "r") {
    const text = children.map((child) => child.text).join("");
    return `{${font}{\\mr${runWords(children.flatMap((child) => child.children))} ${escape(text)}}}`;
  }
  // a property that is on or off
  const value = name.endsWith("Hide") ? "on" : escape(attrs["val"] ?? "");
  const content = children.map((child) => groupOf(child, font, escape)).join("");
  return `{\\m${name}${value === "" ? (Array.isReadonlyArrayEmpty(children) ? " " : "") : ` ${value}`}${content}}`;
};

/** An equation as RTF, its text in `font` and escaped by `escape`. */
export const mathRtf = (
  equation: MathElement,
  font: string,
  escape: (text: string) => string,
): string => {
  const destination = ({ name, children }: MathElement): string =>
    `{\\*\\m${name}${children
      .map((child) => (child.name === "oMath" ? destination(child) : groupOf(child, font, escape)))
      .join("")}}`;
  return `{\\mmath${destination(equation)}}`;
};
