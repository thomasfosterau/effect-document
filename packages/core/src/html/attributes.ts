/**
 * How a node's `data` is HTML attributes. HTML's own keep their name, and any
 * other key has `data-` before it, as it might run something (`onclick`).
 */

import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";

/** The attributes of any element that are kept in `data` under their own name. */
const COMMON = HashSet.make("lang", "dir", "role");

/** The ones of an element, besides those. Its other attributes are its content, or of no use in a document. */
const OWN = HashMap.make(
  ["a", HashSet.make("rel", "target", "download", "hreflang", "type")],
  ["img", HashSet.make("width", "height")],
);

const OTHERS = HashSet.make("title");

/** Whether `name` is an attribute that an element of this kind keeps as it is. */
const isOwn = (element: string, name: string): boolean =>
  /^aria-[a-z]+$/.test(name) ||
  HashSet.has(COMMON, name) ||
  HashSet.has(HashMap.has(OWN, element) ? HashMap.getUnsafe(OWN, element) : OTHERS, name);

/** What holds the attributes that HTML has no names or values for, as JSON. */
export const JSON_ATTRIBUTE = "data-attributes";

/** What holds an address that is not safe to follow. */
export const ADDRESS_ATTRIBUTE = "data-href";

/** Names that only mean something to the reader, and are no data. */
const RESERVED = HashSet.make(
  JSON_ATTRIBUTE,
  ADDRESS_ATTRIBUTE,
  "data-number-style",
  "data-number-delim",
  "data-raw",
  "data-format",
);

/** The attribute for a key of `data`, or nothing if none can be: a name has no capitals. */
export const attributeOf = (element: string, key: string): string => {
  const name =
    isOwn(element, key) || (key.startsWith("data-") && isOwn(element, key.slice(5)))
      ? key
      : `data-${key}`;
  return /^[a-z][a-z0-9_.:-]*$/.test(key) && !HashSet.has(RESERVED, name) ? name : "";
};

/** The key of `data` for an attribute, or nothing for one that is not kept. */
export const keyOf = (element: string, attribute: string): string => {
  if (isOwn(element, attribute)) return attribute;
  if (!attribute.startsWith("data-") || HashSet.has(RESERVED, attribute)) return "";
  const key = attribute.slice(5);
  return isOwn(element, key) ? attribute : key;
};
