/** What the head of a page says of it. */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as Option from "effect/Option";
import type { Meta } from "../schema/index.ts";
import { META_NAMES } from "./conventions.ts";
import { attributeValue } from "./tree.ts";

/** The metadata of a page: its title, its language and what its `meta` elements name. */
export const metaOf = (root: HtmlElement): Meta => {
  const meta: Record<string, string> = {};
  const put = (key: string, value: string): void => {
    const text = value.trim().replaceAll(/[ \t\n\f\r]+/g, " ");
    if (text !== "" && meta[key] === undefined) meta[key] = text;
  };
  const [head] = root.childElements("head");
  put("language", attributeValue(root, "lang"));
  if (head === undefined) return meta;
  put(
    "title",
    Option.getOrElse(head.text("title"), () => ""),
  );
  const tags = head.childElements("meta");
  for (const [name, key] of META_NAMES) {
    const values = tags
      .filter((tag) => attributeValue(tag, "name").toLowerCase() === name)
      .map((tag) => attributeValue(tag, "content"));
    // a page with several authors has a tag for each
    put(key, key === "author" ? values.join("; ") : (values[0] ?? ""));
  }
  return meta;
};
