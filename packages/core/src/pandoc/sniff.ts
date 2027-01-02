/** Recognising Pandoc JSON for `detect`: an object with Pandoc's three members. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { contentToText, type Sniffer } from "../io/index.ts";
import { isPandocJson, isReadableVersion } from "./reader.ts";

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** Whether the content opens as a JSON object, so most other files are never decoded whole. */
const opensAsObject: (content: Parameters<Sniffer>[0]) => boolean = (content) =>
  /^\uFEFF?\s*\{\s*"/.test(
    Predicate.isTagged(content, "Text")
      ? content.text.slice(0, 64)
      : contentToText({ _tag: "Bytes", bytes: content.bytes.subarray(0, 64) }),
  );

/** The Pandoc JSON sniffer: certain when the content is a JSON object with `pandoc-api-version` (one the reader takes), `meta` and `blocks`. */
export const sniffPandoc: Sniffer = (content) => {
  if (!opensAsObject(content)) return Option.none();
  const text = contentToText(content).replace(/^\uFEFF/, "");
  if (!text.includes('"pandoc-api-version"')) return Option.none();
  return parseJson(text).pipe(
    Option.filter((json) => isPandocJson(json) && isReadableVersion(json["pandoc-api-version"])),
    Option.map(() => ({ confidence: 0.99, evidence: "a JSON object with pandoc-api-version" })),
  );
};
