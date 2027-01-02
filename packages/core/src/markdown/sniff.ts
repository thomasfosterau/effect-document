/** Recognising Markdown for `detect`. Any text is Markdown, so it is never more than a good guess. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { bytes, type Content, contentToText, type Sniffer } from "../io/index.ts";

/** What few texts but Markdown have, by the name the evidence gives it. */
const SIGNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["headings", /^#{1,6} \S/m],
  ["fenced code", /^(?:```|~~~)[\w+-]*\s*$/m],
  ["links", /\[[^[\]\n]+\]\([^)\s]+\)/],
  ["emphasis", /(?<![\w*])\*{1,2}[^\s*][^*\n]*\*{1,2}(?!\w)/],
  ["list items", /^ {0,3}[-*+] \S.*\n(?:.*\n)?^ {0,3}[-*+] \S/m],
  ["quotes", /^> \S/m],
  ["tables", /^\|?[ \t]*:?-{3,}:?[ \t]*\|[-:| \t]*$/m],
  ["code", /(?<!`)`[^`\n]+`(?!`)/],
];

const SAMPLE = 64 * 1024;

/** The start of the content as text, or none when it holds a NUL (binary). */
const sampleOf = (content: Content): Option.Option<string> =>
  Option.liftPredicate(
    Predicate.isTagged(content, "Text")
      ? content.text.slice(0, SAMPLE)
      : contentToText(bytes(content.bytes.subarray(0, SAMPLE))),
    (text) => !text.includes("\0"),
  );

/** The Markdown sniffer: text with its markup, surer the more kinds of it there are. */
export const sniffMarkdown: Sniffer = (content) =>
  Option.flatMap(sampleOf(content), (text) => {
    const found = SIGNS.filter(([, sign]) => sign.test(text)).map(([name]) => name);
    return Array.isReadonlyArrayEmpty(found)
      ? Option.none()
      : Option.some({
          confidence: Math.min(0.9, 0.35 + 0.2 * found.length),
          evidence: `text with Markdown ${found.join(", ")}`,
        });
  });
