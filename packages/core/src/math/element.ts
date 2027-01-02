/** An equation in a format as a tree: Office Math, which is XML in DOCX and PPTX and groups in RTF, or MathML. */

import * as Option from "effect/Option";

export interface MathElement {
  /** Its name, without the prefix it has in XML (`m:`) or RTF (`\m`). */
  readonly name: string;
  /** A property's value in Office Math is its `val`, with or without a prefix. */
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: ReadonlyArray<MathElement>;
  readonly text: string;
}

/** An element around `children`. */
export const element = (name: string, children: ReadonlyArray<MathElement>): MathElement => ({
  name,
  attrs: {},
  children,
  text: "",
});

/** A property with its value. */
export const valued = (name: string, value: string): MathElement => ({
  name,
  attrs: { val: value },
  children: [],
  text: "",
});

/** The first child of this name. */
export const childOf = (el: MathElement, name: string): Option.Option<MathElement> =>
  Option.fromUndefinedOr(el.children.find((child) => child.name === name));

/** Every child of this name. */
export const childrenOf = (el: MathElement, name: string): ReadonlyArray<MathElement> =>
  el.children.filter((child) => child.name === name);

/** The value of a property, which is empty when it has none. */
export const valueOf = ({ attrs }: MathElement): string => {
  const key = Object.keys(attrs).find((name) => name === "val" || name.endsWith(":val"));
  return (key === undefined ? undefined : attrs[key]) ?? "";
};
