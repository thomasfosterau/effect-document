/**
 * How a run of text looks, as far as the schema has it: what its character
 * style says, and over it what the run says itself. A paragraph style's own
 * bold or italic is how the style looks, not emphasis, and is left alone.
 */

import * as Option from "effect/Option";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";
import { childVal } from "./numbering.ts";

/** The marks a run carries. */
export interface TextMarks {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  doubleStrike: boolean;
  smallCaps: boolean;
  vertical: "superscript" | "subscript" | "baseline";
  /** Text Word does not show. */
  hidden: boolean;
  /** Text in a style for code. */
  code: boolean;
}

const PLAIN: TextMarks = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  doubleStrike: false,
  smallCaps: false,
  vertical: "baseline",
  hidden: false,
  code: false,
};

/** ST_OnOff's explicit "off" values; a toggle with no `w:val` is on. */
const OFF = new Set(["0", "false", "off"]);

/** Whether an optional ST_OnOff attribute is there and on. */
export const isOn = (value?: string): boolean => value !== undefined && !OFF.has(value);

/** The marks that are on or off, by their elements. */
const TOGGLES = new Map<string, Exclude<keyof TextMarks, "vertical" | "code">>([
  ["b", "bold"],
  ["i", "italic"],
  ["strike", "strike"],
  ["dstrike", "doubleStrike"],
  ["smallCaps", "smallCaps"],
  ["vanish", "hidden"],
]);

const verticalOf = (value?: string): TextMarks["vertical"] =>
  value === "superscript" || value === "subscript" ? value : "baseline";

/** `base` with what the `w:rPr` of a run or a style says over it. */
const withProperties = (owner: XmlElement, base: TextMarks): TextMarks => {
  const properties = findChild(owner, "rPr");
  if (properties === undefined) return base;
  const marks = { ...base };
  for (const el of properties.children) {
    const toggle = TOGGLES.get(el.name);
    const value = getAttr(el, "val");
    if (toggle !== undefined) marks[toggle] = isOn(value ?? "on");
    else if (el.name === "u") marks.underline = value !== "none";
    else if (el.name === "vertAlign") marks.vertical = verticalOf(value);
  }
  return marks;
};

/** The styles links are in: their line says it is a link, which the schema has a node for. */
const LINK_STYLE = /^(?:followed)?hyperlink$/i;

/** The names of the styles for code in a text: those of Word, LibreOffice and Pandoc. */
const CODE_STYLE =
  /^(?:verbatim char|html code|source text|code|inline code|(?:source )?code char)$/i;

/** What a style named `name` makes of `marks`, which it and those it is based on say. */
const named = (name: string, marks: TextMarks, base: TextMarks): TextMarks =>
  LINK_STYLE.test(name)
    ? { ...marks, underline: base.underline }
    : CODE_STYLE.test(name)
      ? { ...marks, code: true }
      : marks;

/** The character styles of a document, and which of its paragraph styles hide their text. */
export class TextStyles {
  private readonly styles: ReadonlyMap<string, XmlElement>;
  private readonly known = new Map<string, TextMarks>();

  constructor(styles: Option.Option<XmlElement>) {
    this.styles = new Map(
      Option.toArray(styles)
        .flatMap((root) => findChildren(root, "style"))
        .map((style) => [getAttr(style, "styleId") ?? "", style]),
    );
  }

  /** What a style says, over the ones it is based on. */
  private of(id: string): TextMarks {
    const known = this.known.get(id);
    if (known !== undefined) return known;
    // the nearest first; a style based on itself ends the chain
    const chain = new Map<string, XmlElement>();
    for (
      let [at, style] = [id, this.styles.get(id)];
      style !== undefined && !chain.has(at);
      style = this.styles.get(at)
    ) {
      chain.set(at, style);
      at = Option.getOrElse(childVal(style, "basedOn"), () => "");
    }
    const marks = [...chain.values()].reduceRight((base, style) => {
      const name = Option.getOrElse(childVal(style, "name"), () => "");
      return named(name, withProperties(style, base), base);
    }, PLAIN);
    // the look of code, and of the styles based on it that colour a language's words, is no emphasis
    const own = marks.code ? { ...PLAIN, code: true, hidden: marks.hidden } : marks;
    this.known.set(id, own);
    return own;
  }

  /** The marks of a run's text, in a paragraph whose own style `hides` its text or doesn't. */
  ofRun(run: XmlElement, hides: boolean): TextMarks {
    const properties = findChild(run, "rPr");
    if (properties === undefined) return hides ? { ...PLAIN, hidden: true } : PLAIN;
    const style = findChild(properties, "rStyle");
    const base = style === undefined ? PLAIN : this.of(getAttr(style, "val") ?? "");
    return withProperties(run, hides ? { ...base, hidden: true } : base);
  }

  /** Whether the paragraph style with this id hides the text in it. */
  hides(id: string): boolean {
    return this.of(id).hidden;
  }
}
