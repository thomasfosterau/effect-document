/**
 * XHTML, which a book's pages are in, as HTML, which the parser reads, and
 * back. Books are often not the well-formed XML they should be, which the
 * HTML parser takes as browsers do.
 */

import { MATHML_NS, SVG_NS, HTML_NS, voidElements } from "@thomasfosterau/effect-xml/Html";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import { attribute } from "../html/writer.ts";

const NAMESPACES = HashSet.make(MATHML_NS, SVG_NS, HTML_NS);

/** The text of CDATA sections, escaped: HTML has none. */
const withoutSections = (text: string): string => {
  const [first = "", ...rest] = text.split("<![CDATA[");
  const pieces = rest.map((piece) => {
    const end = piece.indexOf("]]>");
    const inside = end === -1 ? piece : piece.slice(0, end);
    return (
      inside.replaceAll("&", "&amp;").replaceAll("<", "&lt;") +
      (end === -1 ? "" : piece.slice(end + 3))
    );
  });
  return first + pieces.join("");
};

/** `<m:math>` as `<math>`, for the prefixes of the namespaces that HTML has. */
const withoutPrefixes = (text: string): string => {
  const prefixes = [...text.matchAll(/\bxmlns:([\w-]{1,32})\s*=\s*["']([^"'<>\s]+)["']/g)].flatMap(
    ([, prefix = "", uri = ""]) => (HashSet.has(NAMESPACES, uri) ? [prefix] : []),
  );
  const known = HashSet.fromIterable(prefixes);
  return HashSet.size(known) === 0
    ? text
    : text.replaceAll(/<(\/?)([\w-]{1,32}):/g, (tag, slash: string, prefix: string) =>
        HashSet.has(known, prefix) ? `<${slash}` : tag,
      );
};

/** A page's XHTML as HTML: an element that ends where it starts (`<a id="x"/>`) has an end tag. */
export const toHtml = (xhtml: string): string => {
  const text = withoutSections(xhtml.replace(/<!DOCTYPE[^[<>]*\[[^\]]*\]\s*>/i, "<!DOCTYPE html>"));
  return withoutPrefixes(text).replaceAll(
    /<([a-z][\w.-]*)((?:[^<>"'/]|"[^"<]*"|'[^'<]*'|\/(?!>))*)\/>/gi,
    (tag, name: string, attributes: string) =>
      HashSet.has(voidElements, name.toLowerCase()) ? tag : `<${name}${attributes}></${name}>`,
  );
};

/** The tags of the writer's HTML, in which every `<`, `>` and `"` that is not one of theirs is escaped. */
const TAG = /<([a-z][a-z0-9]*)((?: [^\s=>]+="[^"]*")*)>/g;
const ATTRIBUTE = / ([^\s=>]+)="([^"]*)"/g;

/** What can't be in XML at all. */
// oxlint-disable-next-line no-control-regex -- XML has no place for them
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

/** Text with nothing in it that XML has no place for. */
export const allowed = (text: string): string =>
  text.toWellFormed().replaceAll(FORBIDDEN, "\ufffd");

const ENTITIES = HashMap.make(
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#13;", "\r"],
);

/** The value that the writer's `escaped` text is for. */
const unescaped = (escaped: string): string =>
  escaped.replaceAll(/&[a-z#0-9]+;/g, (entity) =>
    Option.getOrElse(HashMap.get(ENTITIES, entity), () => entity),
  );

/** The ids in the writer's HTML. */
export const idsIn = (html: string): ReadonlyArray<string> =>
  [...html.matchAll(TAG)].flatMap(([, , attributes = ""]) =>
    [...attributes.matchAll(ATTRIBUTE)].flatMap(([, name = "", value = ""]) =>
      name === "id" ? [unescaped(value)] : [],
    ),
  );

/** An attribute, by its name and its value. */
export type Pair = readonly [name: string, value: string];

/** The writer's HTML as XHTML, each element with its attributes as `change` makes them. */
export const toXhtml = (
  html: string,
  change: (element: string, attributes: ReadonlyArray<Pair>) => ReadonlyArray<Pair>,
): string =>
  html.replaceAll(TAG, (_, name: string, text: string) => {
    const attributes = [...text.matchAll(ATTRIBUTE)].map(([, key = "", value = ""]): Pair => [
      key,
      unescaped(value),
    ]);
    const space = name === "math" ? attribute("xmlns", MATHML_NS) : "";
    const changed = change(name, attributes).map(([key, value]) => attribute(key, value));
    return `<${name}${space}${changed.join("")}${HashSet.has(voidElements, name) ? "/" : ""}>`;
  });
