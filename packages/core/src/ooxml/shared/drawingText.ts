/** The text of DrawingML (`a:p`): of slides, and of diagrams wherever they are. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  Emph,
  type Inline,
  LineBreak,
  Link,
  str,
  Strikeout,
  Strong,
  type Target,
  Underline,
} from "../../schema/index.ts";
import { officeText } from "../../io/symbolFonts.ts";
import { equationsOf } from "../../math/readOffice.ts";
import { findChild, getAttr, type XmlElement } from "./xml.ts";

/** The marks a run carries, which the schema keeps: bold, italic, underline, strike. */
export interface Fmt {
  readonly b: boolean;
  readonly i: boolean;
  readonly u: boolean;
  readonly strike: boolean;
}

export const NO_MARKS: Fmt = { b: false, i: false, u: false, strike: false };

const wrap = (node: Inline, fmt: Fmt): Inline => {
  let currentNode = node;
  if (fmt.i) currentNode = new Emph({ content: [currentNode] });
  if (fmt.b) currentNode = new Strong({ content: [currentNode] });
  if (fmt.u) currentNode = new Underline({ content: [currentNode] });
  if (fmt.strike) currentNode = new Strikeout({ content: [currentNode] });
  return currentNode;
};

/** An `xsd:boolean` attribute: "true"/"1" or "false"/"0". */
const isTrue = (value: string): boolean => value === "1" || value === "true";

/** A run's marks: its own `a:rPr` attributes, then the level's (`base`) for any it does not set. */
const runFmt = (xmlElement: XmlElement, base: Fmt): Fmt => {
  const rPr = findChild(xmlElement, "rPr");
  if (rPr === undefined) return base;
  const firstAttr = getAttr(rPr, "b");
  const secondAttr = getAttr(rPr, "i");
  const thirdAttr = getAttr(rPr, "u");
  const strike = getAttr(rPr, "strike");
  if (
    firstAttr === undefined &&
    secondAttr === undefined &&
    thirdAttr === undefined &&
    strike === undefined
  )
    return base;
  return {
    b: firstAttr === undefined ? base.b : isTrue(firstAttr),
    i: secondAttr === undefined ? base.i : isTrue(secondAttr),
    u: thirdAttr === undefined ? base.u : thirdAttr !== "none",
    strike: strike === undefined ? base.strike : strike !== "noStrike",
  };
};

/** The fonts a run has of its own: one for symbols (`a:sym`), and the one for its other text. */
const runFonts = (run: XmlElement): ReadonlyArray<string> => {
  const rPr = findChild(run, "rPr");
  return ["sym", "latin"].map((name) => {
    const font = rPr === undefined ? undefined : findChild(rPr, name);
    return font === undefined ? "" : (getAttr(font, "typeface") ?? "");
  });
};

const sameTarget = (left: Target, right: Target): boolean =>
  left.url === right.url &&
  Option.getOrElse(left.title, () => "") === Option.getOrElse(right.title, () => "");

/** Adds `node` to a paragraph; a link goes on through runs next to each other that link to the same place. */
const pushLinked = (out: Array<Inline>, node: Inline, link: Option.Option<Target>): void => {
  if (Option.isNone(link)) {
    out.push(node);
    return;
  }
  const last = out.at(-1);
  if (last !== undefined && Predicate.isTagged(last, "Link") && sameTarget(last.target, link.value))
    out[out.length - 1] = new Link({ content: [...last.content, node], target: last.target });
  else out.push(new Link({ content: [node], target: link.value }));
};

/**
 * The inlines of an `a:p`. `base` is the marks of its level, and `linkOf` where
 * a run with this `a:hlinkClick`, or without one, goes.
 */
export const paragraphInlines = (
  xmlElement: XmlElement,
  base: Fmt,
  linkOf: (click?: XmlElement) => Option.Option<Target>,
): Inline[] => {
  const out: Inline[] = [];
  const linkOfRun = (run: XmlElement): Option.Option<Target> => {
    const rPr = findChild(run, "rPr");
    return linkOf(rPr === undefined ? undefined : findChild(rPr, "hlinkClick"));
  };
  for (const child of xmlElement.children) {
    // Fields (slide numbers, dates) carry their current text like a run.
    if (child.name === "r" || child.name === "fld") {
      const target = findChild(child, "t");
      if (target !== undefined)
        pushLinked(
          out,
          wrap(str(officeText(target.text, () => runFonts(child))), runFmt(child, base)),
          linkOfRun(child),
        );
    } else if (child.name === "br") {
      pushLinked(out, new LineBreak(), linkOfRun(child));
    } else if (child.name === "m") {
      // `a14:m`, which holds an equation, or equations on lines of their own
      out.push(...child.children.flatMap(equationsOf));
    }
  }
  return out;
};
