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
} from "../../index.ts";
import { findChild, getAttr, type XmlElement } from "./xml.ts";

/** The marks a run carries, which the schema keeps: bold, italic, underline, strike. */
export interface Fmt {
  readonly b: boolean;
  readonly i: boolean;
  readonly u: boolean;
  readonly strike: boolean;
}

export const NO_MARKS: Fmt = { b: false, i: false, u: false, strike: false };

const wrap = (node: Inline, f: Fmt): Inline => {
  let x = node;
  if (f.i) x = new Emph({ content: [x] });
  if (f.b) x = new Strong({ content: [x] });
  if (f.u) x = new Underline({ content: [x] });
  if (f.strike) x = new Strikeout({ content: [x] });
  return x;
};

/** An `xsd:boolean` attribute: "true"/"1" or "false"/"0". */
const isTrue = (v: string): boolean => v === "1" || v === "true";

/** A run's marks: its own `a:rPr` attributes, then the level's (`base`) for any it does not set. */
const runFmt = (r: XmlElement, base: Fmt): Fmt => {
  const rPr = findChild(r, "rPr");
  if (rPr === undefined) return base;
  const b = getAttr(rPr, "b");
  const i = getAttr(rPr, "i");
  const u = getAttr(rPr, "u");
  const strike = getAttr(rPr, "strike");
  if (b === undefined && i === undefined && u === undefined && strike === undefined) return base;
  return {
    b: b === undefined ? base.b : isTrue(b),
    i: i === undefined ? base.i : isTrue(i),
    u: u === undefined ? base.u : u !== "none",
    strike: strike === undefined ? base.strike : strike !== "noStrike",
  };
};

const sameTarget = (a: Target, b: Target): boolean =>
  a.url === b.url && Option.getOrElse(a.title, () => "") === Option.getOrElse(b.title, () => "");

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
  p: XmlElement,
  base: Fmt,
  linkOf: (click?: XmlElement) => Option.Option<Target>,
): Inline[] => {
  const out: Inline[] = [];
  const linkOfRun = (run: XmlElement): Option.Option<Target> => {
    const rPr = findChild(run, "rPr");
    return linkOf(rPr === undefined ? undefined : findChild(rPr, "hlinkClick"));
  };
  for (const child of p.children) {
    // Fields (slide numbers, dates) carry their current text like a run.
    if (child.name === "r" || child.name === "fld") {
      const t = findChild(child, "t");
      if (t !== undefined)
        pushLinked(out, wrap(str(t.text), runFmt(child, base)), linkOfRun(child));
    } else if (child.name === "br") {
      pushLinked(out, new LineBreak(), linkOfRun(child));
    }
  }
  return out;
};
