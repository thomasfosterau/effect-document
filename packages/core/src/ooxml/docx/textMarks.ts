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
};

/** ST_OnOff's explicit "off" values; a toggle with no `w:val` is on. */
const OFF = new Set(["0", "false", "off"]);

/** Whether an optional ST_OnOff attribute is there and on. */
export const isOn = (value?: string): boolean => value !== undefined && !OFF.has(value);

/** The marks that are on or off, by their elements. */
const TOGGLES = new Map<string, Exclude<keyof TextMarks, "vertical">>([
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
      const own = withProperties(style, base);
      const isLink = Option.exists(childVal(style, "name"), (name) => LINK_STYLE.test(name));
      return isLink ? { ...own, underline: base.underline } : own;
    }, PLAIN);
    this.known.set(id, marks);
    return marks;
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
