import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import { type Block, blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { makePdfReader, type PdfReaderOptions } from "../../src/pdf/index.ts";
import {
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfName,
  type PdfObject,
  pdfString,
} from "../../src/pdf/cos/index.ts";
import { onePage } from "./onePage.ts";

/** A font whose codes are UTF-16 and whose characters are all half as wide as they are high. */
const font = pdfDict({
  Type: pdfName("Font"),
  Subtype: pdfName("Type0"),
  BaseFont: pdfName("Test"),
  Encoding: pdfName("UniGB-UCS2-H"),
  DescendantFonts: pdfArray([
    pdfDict({ Type: pdfName("Font"), Subtype: pdfName("CIDFontType0"), DW: 500 }),
  ]),
});

const SIZE = 10;
const WIDTH = SIZE / 2;

const hex = (text: string): string =>
  Array.from({ length: text.length }, (_, index) =>
    text.charCodeAt(index).toString(16).padStart(4, "0"),
  ).join("");

/** `text` shown from `left`, in the order it has here. */
const show = (text: string, left: number, up: number): string =>
  `BT /F1 ${SIZE} Tf ${left} ${up} Td <${hex(text)}> Tj ET\n`;

/** Each word of `words` shown on its own, letter by letter from its right edge, as some producers do. */
const showFromRight = (words: string, right: number, up: number): string =>
  Array.from(words, (letter, index) => show(letter, right - (index + 1) * WIDTH, up)).join("");

const read = (
  content: string,
  options: PdfReaderOptions = {},
  page: Record<string, PdfObject> = {},
) =>
  Effect.map(
    makePdfReader(options).read(bytes(onePage(content, { Font: pdfDict({ F1: font }) }, page))),
    (doc): ReadonlyArray<Block> => doc.blocks,
  );

const readText = (content: string, options: PdfReaderOptions = {}) =>
  Effect.map(read(content, options), blocksToText);

describe("right-to-left PDF text", () => {
  it.effect("reads the same whichever end of the line it is shown from", () =>
    Effect.gen(function* () {
      expect(yield* readText(show("םלוע םולש", 300, 700))).toBe("שלום עולם");
      expect(yield* readText(showFromRight("שלום עולם", 400, 700))).toBe("שלום עולם");
    }),
  );

  it.effect("numbers and Latin words in a line keep their own direction", () =>
    Effect.gen(function* () {
      expect(yield* readText(show(".10:30 העשב Big Show תא וניאר", 200, 700))).toBe(
        "ראינו את Big Show בשעה 10:30.",
      );
      expect(yield* readText(show("The word םלוע םולש means hello world.", 72, 700))).toBe(
        "The word שלום עולם means hello world.",
      );
      expect(yield* readText(show("From םולש 1,024 םולש to here, then 7", 72, 700))).toBe(
        "From שלום 1,024 שלום to here, then 7",
      );
    }),
  );

  it.effect("brackets open and close whichever way the font maps them", () =>
    Effect.gen(function* () {
      const expected = "סעיף (ב) לחוק";
      expect(yield* readText(show("קוחל (ב) ףיעס", 200, 700))).toBe(expected);
      expect(yield* readText(show("קוחל )ב( ףיעס", 200, 700))).toBe(expected);
    }),
  );

  it.effect("the shapes of Arabic letters are read as the letters, with the marks over them", () =>
    Effect.gen(function* () {
      // seen, lam-alef, meem, as their final, medial and initial shapes; a fatha over the seen
      expect(yield* readText(show("ﻡﻼﺳ", 200, 700))).toBe("سلام");
      const marked = show("\u064E", 212, 700) + show("ﻡﻼﺳ", 200, 700);
      expect(yield* readText(marked)).toBe("س\u064Eلام");
    }),
  );

  it.effect("lines make paragraphs from the right margin, and keep their links", () =>
    Effect.gen(function* () {
      const long = "אבגד הוזח טיכל מנסע פצקר שתאב גדהו זחטי";
      const content =
        showFromRight(long, 500, 700) +
        showFromRight("סוף.", 500, 688) +
        showFromRight("קישור", 500, 640);
      const link = pdfDict({
        Type: pdfName("Annot"),
        Subtype: pdfName("Link"),
        Rect: pdfArray([475, 638, 500, 650]),
        A: pdfDict({ S: pdfName("URI"), URI: pdfString(latin1ToBytes("https://example.com/")) }),
      });
      const blocks = yield* read(content, {}, { Annots: pdfArray([link]) });
      expect(blocks.map((block) => blocksToText([block]))).toEqual([`${long} סוף.`, "קישור"]);
      expect(blocks[1]).toMatchObject({
        content: [{ _tag: "Link", target: { url: "https://example.com/" } }],
      });
    }),
  );
});

describe("the order of a page's text", () => {
  const layout: PdfReaderOptions = { readingOrder: Option.some("layout") };
  const left = ["the first column runs", "down the page to here", "before the second one."];
  const right = ["And only then is that", "column read, from its", "own top to its bottom."];
  const title = show("A title that is over both of the columns below it", 150, 740);
  /** The lines of both columns, shown a row at a time. */
  const rows = left
    .map(
      (line, index) =>
        show(line, 72, 700 - index * 12) + show(right[index]!, 320, 700 - index * 12),
    )
    .join("");

  it.effect("is that of the file, or by columns on request", () =>
    Effect.gen(function* () {
      expect(yield* readText(title + rows)).toContain(`${left[0]} ${right[0]}`);
      expect(yield* readText(rows + title, layout)).toBe(
        ["A title that is over both of the columns below it", left.join(" "), right.join(" ")].join(
          "\n",
        ),
      );
    }),
  );

  it.effect("the cells of a table stay in their rows", () =>
    Effect.gen(function* () {
      const cells = ["Apples", "Pears", "Plums"];
      const table = [...cells.entries()]
        .toReversed()
        .map(
          ([index, cell]) =>
            show(String(index), 320, 700 - index * 12) + show(cell, 72, 700 - index * 12),
        );
      expect(yield* readText(table.join(""), layout)).toBe("Apples 0 Pears 1 Plums 2");
    }),
  );

  it.effect("columns of right-to-left text are read from the right", () =>
    Effect.gen(function* () {
      const first = ["אבגד הוזח טיכל מנסע", "פצקר שתאב גדהו זחטי", "כלמנ סעפצ קרשת אבגד"];
      const second = ["הוזח טיכל מנסע פצקר", "שתאב גדהו זחטי כלמנ", "סעפצ קרשת אבגד הוזח"];
      const content = first.map(
        (line, index) =>
          showFromRight(second[index]!, 260, 700 - index * 12) +
          showFromRight(line, 500, 700 - index * 12),
      );
      expect(yield* readText(content.join(""), layout)).toBe(
        [first.join(" "), second.join(" ")].join("\n"),
      );
    }),
  );
});
