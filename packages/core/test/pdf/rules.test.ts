/** Underlined and struck out text: lines that a page draws near its text, and what the tags say. */

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { assert, expect } from "vite-plus/test";
import {
  document,
  type Inline,
  Link,
  para,
  str,
  Strikeout,
  Underline,
} from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { PdfWrite, type PdfWriteFeature } from "@thomasfosterau/effect-document/Pdf";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import {
  pdfArray,
  pdfDict,
  pdfName,
  type PdfObject,
  pdfTextString,
} from "../../src/pdf/cos/index.ts";
import { onePage } from "./onePage.ts";

/** Inlines as text, underlined in `__` and struck out in `--`. */
const marked = (inline: Inline): string => {
  if (Predicate.isTagged(inline, "Str")) return inline.text;
  if (Predicate.isTagged(inline, "Underline")) return `_${inline.content.map(marked).join("")}_`;
  if (Predicate.isTagged(inline, "Strikeout")) return `-${inline.content.map(marked).join("")}-`;
  return Predicate.isTagged(inline, "Link")
    ? `[${inline.content.map(marked).join("")}]`
    : inline._tag;
};

const readPdf = (data: Uint8Array) =>
  Effect.map(makePdfReader().read(bytes(data)), (doc) =>
    doc.blocks.map((block) =>
      Predicate.isTagged(block, "Para") ? block.content.map(marked).join("") : block._tag,
    ),
  );

/** A font whose characters are all as wide as 0.6 of its size, and which is not one for code. */
const Font = pdfDict({
  F1: pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName("TrueType"),
    BaseFont: pdfName("Even"),
    Encoding: pdfName("WinAnsiEncoding"),
    FirstChar: 32,
    LastChar: 126,
    Widths: pdfArray(Array.from({ length: 95 }, () => 600)),
  }),
});

/** "one two six" from 100 to 166 points across, with its baseline at 700: "two" is from 124 to 142. */
const shown = (drawn: string, page: Record<string, PdfObject> = {}) =>
  readPdf(onePage(`BT /F1 10 Tf 100 700 Td (one two six) Tj ET\n${drawn}\n`, { Font }, page));

describe("lines near text", () => {
  it.effect.each<readonly [name: string, drawn: string, expected: string]>([
    ["a stroke under it", "0.5 w 124 698.5 m 142 698.5 l S", "one _two_ six"],
    ["a thin box under it", "124 698 18 0.6 re f", "one _two_ six"],
    ["a stroke through it", "124 703 m 142 703 l S", "one -two- six"],
    ["both", "124 698.5 m 142 698.5 l S 124 703 m 142 703 l S", "one -_two_- six"],
    [
      "in parts, as letters' tails break it",
      "124 698.5 9 0.5 re 135 698.5 7 0.5 re f",
      "one _two_ six",
    ],
    [
      "drawn in a space of its own",
      "q 0.1 0 0 0.1 124 698.5 cm 5 w 0 0 m 180 0 l S Q",
      "one _two_ six",
    ],
    ["longer than it, as a table's edge", "96 698 m 170 698 l S", "one two six"],
    ["too far under it", "124 694 m 142 694 l S", "one two six"],
    ["a box around it", "124 698 18 10 re S", "one two six"],
    ["white", "1 g 124 698 18 0.6 re f", "one two six"],
    ["a path that is not painted", "124 698 18 0.6 re n", "one two six"],
  ])("%s", ([, drawn, expected]) =>
    Effect.gen(function* () {
      expect(yield* shown(drawn)).toEqual([expected]);
    }),
  );

  it.effect("the line under a link is the look of links", () =>
    Effect.gen(function* () {
      const link = pdfDict({
        Subtype: pdfName("Link"),
        Rect: pdfArray([124, 697, 142, 708]),
        A: pdfDict({ S: pdfName("URI"), URI: pdfTextString("https://example.com/") }),
      });
      expect(yield* shown("124 698.5 m 142 698.5 l S", { Annots: pdfArray([link]) })).toEqual([
        "one [two ]six",
      ]);
    }),
  );
});

describe("lines as the writer draws them", () => {
  it.effect("they are read from the tags, in links too", () =>
    Effect.gen(function* () {
      const both = new Strikeout({ content: [new Underline({ content: [str("both")] })] });
      const doc = document([
        para([
          new Underline({ content: [str("under")] }),
          str(" "),
          both,
          str(" "),
          new Link({
            content: [str("a "), new Underline({ content: [str("link")] })],
            target: { url: "https://example.com/" },
          }),
        ]),
      ]);
      yield* PdfWrite.validate(doc);
      const file = yield* makePdfWriter().write(trustAs<PdfWriteFeature>(doc));
      assert(Predicate.isTagged(file, "Bytes"));
      expect(yield* readPdf(file.bytes)).toEqual(["_under_ -_both_- [a _link_]"]);
    }),
  );
});
