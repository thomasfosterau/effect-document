/** `[Content_Types].xml`: what a package's parts are, each by its name or by its extension. */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { findChildren, getAttr, type XmlElement } from "./xml.ts";

export interface ContentTypes {
  readonly defaults: ReadonlyMap<string, string>;
  readonly overrides: ReadonlyMap<string, string>;
}

/** Percent-decode a part-name URI, leaving malformed escapes as they are. */
export const decodePartName = (text: string): string =>
  Result.getOrElse(
    Result.try(() => decodeURIComponent(text)),
    () => text,
  );

/** A part's name as it is looked up: without the slash it may start with, and in lower case. */
export const partKey = (path: string): string =>
  (path.startsWith("/") ? path.substring(1) : path).toLowerCase();

/** The types that `root`, the part's root element, gives. */
export const contentTypesOf = (root: XmlElement): ContentTypes => ({
  defaults: new Map(
    findChildren(root, "Default").map((entry) => [
      (getAttr(entry, "Extension") ?? "").toLowerCase(),
      getAttr(entry, "ContentType") ?? "",
    ]),
  ),
  overrides: new Map(
    findChildren(root, "Override").map((entry) => [
      partKey(decodePartName(getAttr(entry, "PartName") ?? "")),
      getAttr(entry, "ContentType") ?? "",
    ]),
  ),
});

/** The type of the part `path`: its own, or else its extension's. */
export const typeOfPart = (types: ContentTypes, path: string): Option.Option<string> => {
  const key = partKey(path);
  const extension = key.includes(".") ? key.substring(key.lastIndexOf(".") + 1) : "";
  return Option.fromUndefinedOr(types.overrides.get(key) ?? types.defaults.get(extension));
};
