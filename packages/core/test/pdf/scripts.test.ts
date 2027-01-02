/** Superscripts and subscripts: by size and height on any page, and by the tags of a file that has them. */

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { assert, expect } from "vite-plus/test";
import {
  Code,
  document,
  Emph,
  type Inline,
  Link,
  para,
  str,
  Subscript,
  Superscript,
} from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { PdfWrite, type PdfWriteFeature } from "@thomasfosterau/effect-document/Pdf";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import { pdfArray, pdfDict, pdfName } from "../../src/pdf/cos/index.ts";
import { onePage } from "./onePage.ts";

/** Inlines as text, a superscript in `^^` and a subscript in `~~`. */
const marked = (inline: Inline): string => {
  if (Predicate.isTagged(inline, "Str")) return inline.text;
  if (Predicate.isTagged(inline, "Code")) return `\`${inline.text}\``;
  if (Predicate.isTagged(inline, "Superscript")) return `^${inline.content.map(marked).join("")}^`;
  if (Predicate.isTagged(inline, "Subscript")) return `~${inline.content.map(marked).join("")}~`;
  if (Predicate.isTagged(inline, "Emph")) return `_${inline.content.map(marked).join("")}_`;
  return Predicate.isTagged(inline, "Link")
    ? `[${inline.content.map(marked).join("")}](${inline.target.url})`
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

/** Part of a line: its text, its size and how far above the line it is. */
type Shown = readonly [text: string, size: number, up: number];

/** A line of text. */
const line = (
  ...parts: ReadonlyArray<readonly [text: string, size: number, up: number]>
): string => {
  let left = 50;
  return parts
    .map(([text, size, up]) => {
      const shown = `BT /F1 ${size} Tf ${left} ${700 + up} Td (${text}) Tj ET\n`;
      left += text.length * size * 0.6;
      return shown;
    })
    .join("");
};

describe("scripts by their place on the line", () => {
  it.effect.each<readonly [name: string, parts: ReadonlyArray<Shown>, expected: string]>([
    [
      "a power",
      [
        ["E = mc", 10, 0],
        ["2", 6, 4],
        [" holds", 10, 0],
      ],
      "E = mc^2^ holds",
    ],
    [
      "a formula",
      [
        ["H", 10, 0],
        ["2", 7, -1.5],
        ["O", 10, 0],
      ],
      "H~2~O",
    ],
    [
      "one after the other",
      [
        ["x", 10, 0],
        ["i", 7, -2],
        ["2", 7, 4],
        [" end", 10, 0],
      ],
      "x~i~^2^ end",
    ],
    [
      "more script than line",
      [
        ["x", 10, 0],
        ["12", 7, 4],
      ],
      "x^12^",
    ],
    [
      "a note's mark before its text",
      [
        ["1", 6, 4],
        ["See above", 10, 0],
      ],
      "^1^See above",
    ],
    [
      "smaller text on the line",
      [
        ["The ", 10, 0],
        ["NASA", 8, 0],
        [" plan", 10, 0],
      ],
      "The NASA plan",
    ],
    [
      "text of the same size, moved a little",
      [
        ["up ", 10, 0],
        ["and", 10, 2],
        [" down", 10, 0],
      ],
      "up and down",
    ],
    [
      "text after a large initial",
      [
        ["O", 30, 0],
        ["nce upon a time", 10, 12],
      ],
      "Once upon a time",
    ],
  ])("%s", ([, parts, expected]) =>
    Effect.gen(function* () {
      expect(yield* readPdf(onePage(line(...parts), { Font }))).toEqual([expected]);
    }),
  );
});

describe("scripts as the writer sets them", () => {
  it.effect("they are read from the tags, even where no other text shows them", () =>
    Effect.gen(function* () {
      const doc = document([
        para([new Superscript({ content: [str("only")] })]),
        para([
          str("a"),
          new Subscript({ content: [new Emph({ content: [str("n")] }), new Code({ text: "+1" })] }),
          str(" and "),
          new Link({
            content: [str("b"), new Superscript({ content: [str("2")] })],
            target: { url: "https://example.com/" },
          }),
        ]),
      ]);
      yield* PdfWrite.validate(doc);
      const file = yield* makePdfWriter().write(trustAs<PdfWriteFeature>(doc));
      assert(Predicate.isTagged(file, "Bytes"));
      expect(yield* readPdf(file.bytes)).toEqual([
        "^only^",
        "a~_n_~~`+1`~ and [b^2^](https://example.com/)",
      ]);
    }),
  );
});
