/** Equations as pages have them: in TeX for a script to set, or set by one with the TeX beside it. */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { type Inline, Math as Equation } from "../schema/index.ts";
import type { MathElement } from "../math/element.ts";
import { readMathml } from "../math/readMathml.ts";
import { writeTex } from "../math/writeTex.ts";
import * as Predicate from "effect/Predicate";
import { MATH_ENDS } from "./conventions.ts";
import { nonEmpty, textOf } from "./elements.ts";
import { attributeValue, hasClass } from "./tree.ts";

/** The TeX that is beside an equation in MathML, as KaTeX, MathJax and Pandoc write it. */
const texIn = (el: HtmlElement): Option.Option<string> =>
  Option.flatMap(
    Array.findFirst(el.descendants("annotation", "mathml"), (found) =>
      /tex/i.test(attributeValue(found, "encoding")),
    ),
    (found) => nonEmpty(found.textContent.trim()),
  );

const treeOf = (el: HtmlElement): MathElement => ({
  name: el.name,
  attrs: Object.fromEntries(el.attributes.map(({ name, value }) => [name, value])),
  children: el.elements.map(treeOf),
  text: el.children.map((node) => (Predicate.isTagged(node, "HtmlText") ? node.data : "")).join(""),
});

/** The TeX of a `math` element, which is beside it or read from its MathML. */
const texOf = (el: HtmlElement): Option.Option<string> =>
  Option.orElse(texIn(el), () => nonEmpty(writeTex(readMathml(treeOf(el)))));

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
    return Option.map(texOf(el), (source) =>
      equationOf(source, attributeValue(el, "display") === "block"),
    );
  if (el.name !== "span") return Option.none();
  if (hasClass(el, "katex-display"))
    return Option.map(texIn(el), (source) => equationOf(source, true));
  if (isBlock || !(hasClass(el, "math") || hasClass(el, "katex"))) return Option.none();
  const source = Option.getOrElse(
    Option.flatMap(Option.fromUndefinedOr(el.descendants("math", "mathml")[0]), texOf),
    () => textOf(el).trim(),
  );
  const isDisplay = hasClass(el, "display") || /^(?:\\\[|\$\$)/.test(source);
  return Option.some(equationOf(withoutEnds(source), isDisplay));
};
