/** Equations as pages have them: in TeX for a script to set, or set by one with the TeX beside it. */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { type Inline, Math as Equation } from "../schema/index.ts";
import { MATH_ENDS } from "./conventions.ts";
import { nonEmpty, textOf } from "./elements.ts";
import { attributeValue, hasClass } from "./tree.ts";

/** The TeX in an equation that is also MathML, as KaTeX, MathJax and Pandoc write it. */
const texIn = (el: HtmlElement): Option.Option<string> =>
  Option.map(
    Array.findFirst(el.descendants("annotation", "mathml"), (found) =>
      /tex/i.test(attributeValue(found, "encoding")),
    ),
    (found) => found.textContent.trim(),
  ).pipe(
    Option.orElse(() => nonEmpty(el.namespace === "mathml" ? attributeValue(el, "alttext") : "")),
  );

const equationOf = (text: string, isDisplay: boolean): Inline =>
  new Equation({ mathType: isDisplay ? "display" : "inline", text });

/** TeX without the marks around it. */
const withoutEnds = (source: string): string => {
  for (const [open, close] of [MATH_ENDS.inline, MATH_ENDS.display, ["$$", "$$"], ["$", "$"]])
    if (
      open !== undefined &&
      close !== undefined &&
      source.length >= open.length + close.length &&
      source.startsWith(open) &&
      source.endsWith(close)
    )
      return source.slice(open.length, -close.length);
  return source;
};

/** The equation that an element is, if it has its TeX. */
export const mathOf = (el: HtmlElement, isBlock: boolean): Option.Option<Inline> => {
  if (el.namespace === "mathml")
    return Option.map(texIn(el), (source) =>
      equationOf(source, attributeValue(el, "display") === "block"),
    );
  if (el.name !== "span") return Option.none();
  if (hasClass(el, "katex-display"))
    return Option.map(texIn(el), (source) => equationOf(source, true));
  if (isBlock || !(hasClass(el, "math") || hasClass(el, "katex"))) return Option.none();
  const source = Option.getOrElse(texIn(el), () => textOf(el).trim());
  const isDisplay = hasClass(el, "display") || /^(?:\\\[|\$\$)/.test(source);
  return Option.some(equationOf(withoutEnds(source), isDisplay));
};
