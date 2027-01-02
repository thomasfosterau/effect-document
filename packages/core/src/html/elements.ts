/** What the elements of text mean: the nodes they are, the looks they have, and which are no text. */

import type { HtmlElement, HtmlNode } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  Emph,
  type Inline,
  SmallCaps,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Underline,
} from "../schema/index.ts";
import { styleOf, stylesOf } from "./styles.ts";
import { attributeValue, isHtml } from "./tree.ts";

/** What an element makes of the inlines in it. */
export type Wrap = (content: ReadonlyArray<Inline>) => ReadonlyArray<Inline>;

/** A wrap that makes nothing of nothing. */
export const wrapping =
  (make: (content: ReadonlyArray<Inline>) => Inline): Wrap =>
  (content) =>
    Array.isReadonlyArrayEmpty(content) ? [] : [make(content)];

const emph = wrapping((content) => new Emph({ content }));
const strong = wrapping((content) => new Strong({ content }));
const underline = wrapping((content) => new Underline({ content }));
const strikeout = wrapping((content) => new Strikeout({ content }));
const smallCaps = wrapping((content) => new SmallCaps({ content }));
export const asItIs: Wrap = (content) => content;

/** A raised or lowered text; a note's mark is a note, which has a place of its own. */
const script =
  (make: (content: ReadonlyArray<Inline>) => Inline): Wrap =>
  (content) =>
    content.every(Predicate.isTagged("Note")) ? content : [make(content)];

const superscript = script((content) => new Superscript({ content }));
const subscript = script((content) => new Subscript({ content }));

export const WRAPS = HashMap.fromIterable<string, Wrap>([
  ["em", emph],
  ["i", emph],
  ["cite", emph],
  ["dfn", emph],
  ["var", emph],
  ["strong", strong],
  ["b", strong],
  ["u", underline],
  ["ins", underline],
  ["s", strikeout],
  ["strike", strikeout],
  ["del", strikeout],
  ["sup", superscript],
  ["sub", subscript],
]);

/** Elements that hold text on one line in a fixed width. */
export const CODES = HashSet.make("code", "kbd", "samp", "tt");

/** Elements whose content is not the document's text, by what they are; the ones of no kind are not missed. */
export const SKIPPED = HashMap.make(
  ["script", ""],
  ["style", ""],
  ["link", ""],
  ["meta", ""],
  ["title", ""],
  ["base", ""],
  ["head", ""],
  ["template", ""],
  ["datalist", ""],
  // brackets for a browser without ruby, which the text beside the characters gets here
  ["rp", ""],
  ["col", ""],
  ["colgroup", ""],
  ["param", ""],
  ["source", ""],
  ["track", ""],
  ["area", ""],
  ["map", ""],
  ["audio", "sounds"],
  ["video", "videos"],
  ["canvas", "drawings"],
  ["iframe", "embedded pages"],
  ["frameset", "embedded pages"],
  ["object", "embedded objects"],
  ["embed", "embedded objects"],
  ["applet", "embedded objects"],
  ["button", "form controls"],
  ["select", "form controls"],
  ["textarea", "form controls"],
  ["meter", "form controls"],
  ["progress", "form controls"],
);

export const nonEmpty = (text: string): Option.Option<string> =>
  text === "" ? Option.none() : Option.some(text);

export const isElement = (node: HtmlNode): node is HtmlElement =>
  Predicate.isTagged(node, "HtmlElement");

/** Whether nothing of an element is shown. */
export const isHidden = (el: HtmlElement): boolean =>
  el.attributes.some(
    ({ name, value }) =>
      (name === "hidden" && value !== "until-found") ||
      (name === "style" && /(?:^|;)\s*display\s*:\s*none/i.test(value)),
  );

/** Whether an element says something of code in it that a document can, and not only its colours. */
export const isMark = (el: HtmlElement): boolean =>
  HashMap.has(WRAPS, el.name) || el.name === "a" || el.name === "mark";

/** The text in an element, a `<br>` as the end of a line. */
export const textOf = (el: HtmlElement): string => {
  if (el.name === "br") return "\n";
  if (isHtml(el) && HashMap.has(SKIPPED, el.name)) return "";
  return el.children
    .map((node) =>
      Predicate.isTagged(node, "HtmlText") ? node.data : isElement(node) ? textOf(node) : "",
    )
    .join("");
};

/** The language that a class says code is in, as highlighters have it. */
export const languageOf = (classes: ReadonlyArray<string>): Option.Option<string> =>
  Array.findFirst(
    classes.map((name) => /^lang(?:uage)?-(.+)$/.exec(name)?.[1] ?? ""),
    (name) => name !== "",
  );

/** A look that a `style` gives text, the element that has it already, and what it makes of the text. */
const LOOKS: ReadonlyArray<
  readonly [properties: ReadonlyArray<string>, value: RegExp, own: RegExp, wrap: Wrap]
> = [
  [["font-weight"], /^(?:bold|bolder|[6-9]00)$/, /^(?:b|strong)$/, strong],
  [["font-style"], /^(?:italic|oblique)/, /^(?:i|em)$/, emph],
  [["text-decoration", "text-decoration-line"], /underline/, /^(?:u|ins|a)$/, underline],
  [["text-decoration", "text-decoration-line"], /line-through/, /^(?:s|del|strike)$/, strikeout],
  [["vertical-align"], /^super$/, /^sup$/, superscript],
  [["vertical-align"], /^sub$/, /^sub$/, subscript],
  [["font-variant", "font-variant-caps"], /small-caps/, /^$/, smallCaps],
];

/** The looks a `style` gives text, as an element for each would. */
const looksOf = (el: HtmlElement): ReadonlyArray<Wrap> => {
  const source = attributeValue(el, "style");
  if (source === "") return [];
  const styles = stylesOf(source);
  return LOOKS.flatMap(([properties, value, own, wrap]) =>
    !own.test(el.name) && properties.some((property) => value.test(styleOf(styles, property)))
      ? [wrap]
      : [],
  );
};

/** Whether an element that is bold or italic is made not to be, as Google Docs wraps what it copies. */
const isPlainLook = (el: HtmlElement): boolean =>
  (/^(?:b|strong)$/.test(el.name) &&
    /font-weight\s*:\s*(?:normal|[1-4]00)\b/i.test(attributeValue(el, "style"))) ||
  (/^(?:i|em)$/.test(el.name) && /font-style\s*:\s*normal\b/i.test(attributeValue(el, "style")));

/** Whether the spaces of an element are all shown. */
export const isPreserving = (el: HtmlElement): boolean =>
  /white-space\s*:\s*(?:pre|pre-wrap|break-spaces)\s*(?:;|$)/i.test(attributeValue(el, "style"));

/** What an element makes of its text besides its own node: the looks that its style gives. */
export const lookingLike = (el: HtmlElement, own: () => Wrap): Wrap => {
  const made = isPlainLook(el) ? asItIs : own();
  const looks = looksOf(el);
  return Array.isReadonlyArrayEmpty(looks)
    ? made
    : (content) => made(looks.reduce((inside, look) => look(inside), content));
};
