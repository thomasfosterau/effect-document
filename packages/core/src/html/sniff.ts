/** Recognising HTML for `detect`, by how it starts. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { bytes, contentToText, type Sniffer } from "../io/index.ts";

const SAMPLE = 4096;

/** What may come before the first tag: a byte order mark, an XML declaration and comments. */
const START = /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*/i;

/** The HTML sniffer: certain of a doctype or an `html` element, and less sure of a fragment. */
export const sniffHtml: Sniffer = (content) => {
  const text = Predicate.isTagged(content, "Text")
    ? content.text.slice(0, SAMPLE)
    : contentToText(bytes(content.bytes.subarray(0, SAMPLE)));
  const body = text.replace(START, "");
  if (/^<!doctype\s+html\b/i.test(body) || /^<html[\s>]/i.test(body))
    return Option.some({ confidence: 0.95, evidence: "an html element" });
  return /^<(?:head|body|title|meta|div|p|h[1-6]|ul|ol|table|article|section|main|span)[\s>]/i.test(
    body,
  )
    ? Option.some({ confidence: 0.6, evidence: "text that starts with an HTML element" })
    : Option.none();
};
