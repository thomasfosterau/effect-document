/** How the items of an ordered list are numbered. */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ListNumberDelim, ListNumberStyle } from "../schema/index.ts";
import { styleOf, stylesOf } from "./styles.ts";
import { attributeValue } from "./tree.ts";

const LIST_TYPES = HashMap.fromIterable<string, ListNumberStyle>([
  ["1", "decimal"],
  ["a", "lower-alpha"],
  ["A", "upper-alpha"],
  ["i", "lower-roman"],
  ["I", "upper-roman"],
]);

const LIST_STYLES = HashMap.fromIterable<string, ListNumberStyle>([
  ["decimal", "decimal"],
  ["lower-alpha", "lower-alpha"],
  ["lower-latin", "lower-alpha"],
  ["upper-alpha", "upper-alpha"],
  ["upper-latin", "upper-alpha"],
  ["lower-roman", "lower-roman"],
  ["upper-roman", "upper-roman"],
]);

const decodeNumberStyle = Schema.decodeUnknownOption(ListNumberStyle);
const decodeNumberDelim = Schema.decodeUnknownOption(ListNumberDelim);

export const numberingOf = (el: HtmlElement) => {
  const start = Number.parseInt(attributeValue(el, "start"), 10);
  const styles = stylesOf(attributeValue(el, "style"));
  const named = styleOf(styles, "list-style-type") || styleOf(styles, "list-style");
  return {
    start: Option.liftPredicate(start, Number.isSafeInteger),
    numberStyle: HashMap.get(LIST_TYPES, attributeValue(el, "type")).pipe(
      Option.orElse(() => HashMap.get(LIST_STYLES, named)),
      Option.orElse(() => decodeNumberStyle(attributeValue(el, "data-number-style"))),
    ),
    numberDelim: decodeNumberDelim(attributeValue(el, "data-number-delim")),
  };
};
