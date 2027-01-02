/** Recognising a notebook for `detect`: a JSON object with its members. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { bytes, contentToText, type Sniffer } from "../io/index.ts";

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** Whether the content opens as a JSON object, so most other files are never decoded whole. */
const opensAsObject = (content: Parameters<Sniffer>[0]): boolean =>
  /^\uFEFF?\s*\{\s*"/.test(
    Predicate.isTagged(content, "Text")
      ? content.text.slice(0, 64)
      : contentToText(bytes(content.bytes.subarray(0, 64))),
  );

/** The notebook sniffer: certain of a JSON object with `nbformat` 4 and `cells`. */
export const sniffJupyter: Sniffer = (content) => {
  if (!opensAsObject(content)) return Option.none();
  const text = contentToText(content).replace(/^\uFEFF/, "");
  if (!text.includes('"nbformat"')) return Option.none();
  return parseJson(text).pipe(
    Option.filter(
      (json) =>
        Predicate.isObject(json) &&
        json["nbformat"] === 4 &&
        globalThis.Array.isArray(json["cells"]),
    ),
    Option.map(() => ({ confidence: 0.99, evidence: "a JSON object with nbformat and cells" })),
  );
};
