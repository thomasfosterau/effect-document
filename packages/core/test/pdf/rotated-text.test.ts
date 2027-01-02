import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import { type Block, blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, type DocumentParseError } from "@thomasfosterau/effect-document/Io";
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

const helvetica = pdfDict({
  Type: pdfName("Font"),
  Subtype: pdfName("Type1"),
  BaseFont: pdfName("Helvetica"),
});

const tategaki = (metrics: Record<string, PdfObject>) =>
  pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName("Type0"),
    BaseFont: pdfName("Ryumin-Light"),
    Encoding: pdfName("UniJIS-UCS2-V"),
    DescendantFonts: pdfArray([
      pdfDict({ Type: pdfName("Font"), Subtype: pdfName("CIDFontType0"), ...metrics }),
    ]),
  });

const read = (
  content: string,
  {
    options = {},
    page = {},
    japanese = {},
  }: {
    readonly options?: PdfReaderOptions;
    readonly page?: Record<string, PdfObject>;
    readonly japanese?: Record<string, PdfObject>;
  } = {},
): Effect.Effect<ReadonlyArray<Block>, DocumentParseError> =>
  Effect.map(
    makePdfReader(options).read(
      bytes(onePage(content, { Font: pdfDict({ F1: helvetica, F2: tategaki(japanese) }) }, page)),
    ),
    (doc) => doc.blocks,
  );

/** Each block's tag and text. */
const outline = (blocks: ReadonlyArray<Block>): ReadonlyArray<string> =>
  blocks.map((block) => `${block._tag}: ${blocksToText([block])}`);

/** Text at `(x, y)`, turned by `degrees`. */
const text = (words: string, across: number, up: number, degrees = 0, size = 12): string => {
  const cos = Math.cos((degrees * Math.PI) / 180).toFixed(5);
  const sin = Math.sin((degrees * Math.PI) / 180).toFixed(5);
  return `BT /F1 ${size} Tf ${cos} ${sin} ${-Number(sin)} ${cos} ${across} ${up} Tm (${words}) Tj ET\n`;
};

/** A page of two vertical characters with an adjustment between them, and a letter at its foot. */
const spacedLines = (gap: number, japanese: Record<string, PdfObject>) =>
  Effect.map(
    read(`BT /F2 20 Tf 500 700 Td [<7E26> ${gap} <66F8>] TJ ET BT /F1 20 Tf 72 72 Td (x) Tj ET`, {
      japanese,
    }),
    outline,
  );

describe("PDF text that is not upright", () => {
  it.effect("each run is a paragraph, never a heading, and the lines around it are kept", () =>
    Effect.gen(function* () {
      const blocks = yield* read(
        text("Title", 72, 740, 0, 24) +
          text("The body of the page.", 72, 700) +
          text("Axis label", 40, 300, 90) +
          text("second line", 54, 300, 90) +
          text("DRAFT", 200, 300, 45, 60) +
          text("More body text.", 72, 600),
      );
      expect(outline(blocks)).toEqual([
        "Header: Title",
        "Para: The body of the page.",
        "Para: Axis label second line",
        "Para: DRAFT",
        "Para: More body text.",
      ]);
    }),
  );

  it.effect("is skipped on request, except what most of the page is", () =>
    Effect.gen(function* () {
      const options = { rotatedText: Option.some("skip" as const) };
      const mixed = text("The body of the page.", 72, 700) + text("DRAFT", 200, 300, 45);
      expect(outline(yield* read(mixed, { options }))).toEqual(["Para: The body of the page."]);
      const sideways = text("A page set sideways", 100, 72, 90) + text("12", 300, 30);
      expect(outline(yield* read(sideways, { options }))).toEqual([
        "Para: A page set sideways",
        "Para: 12",
      ]);
    }),
  );

  it.effect("a page set sideways reads as any other", () =>
    Effect.gen(function* () {
      const blocks = yield* read(
        text("Title", 72, 72, 90, 24) +
          text("A table, turned to fit", 120, 72, 90) +
          text("the page it is on.", 134, 72, 90) +
          text("Another paragraph.", 180, 72, 90),
      );
      expect(outline(blocks)).toEqual([
        "Header: Title",
        "Para: A table, turned to fit the page it is on.",
        "Para: Another paragraph.",
      ]);
    }),
  );

  it.effect("a rotated artifact, as a watermark is, is page furniture", () =>
    Effect.gen(function* () {
      const mark = `/Artifact BMC ${text("DRAFT", 200, 300, 45)} EMC `;
      expect(outline(yield* read(mark + text("Body", 72, 700)))).toEqual(["Para: Body"]);
    }),
  );

  it.effect("text along a curve is one line", () =>
    Effect.gen(function* () {
      const radius = 105;
      const letters = ["R", "O", "U", "N", "D", "A", "B", "O", "U", "T"];
      const content = letters.map((letter, index) => {
        const turn = 60 - index * 5;
        const around = ((turn + 90) * Math.PI) / 180;
        const across = 300 + radius * Math.cos(around);
        const up = 400 + radius * Math.sin(around);
        return text(letter, Number(across.toFixed(3)), Number(up.toFixed(3)), turn);
      });
      expect(outline(yield* read(content.join("")))).toEqual(["Para: ROUNDABOUT"]);
    }),
  );

  it.effect("keeps its links", () =>
    Effect.gen(function* () {
      const link = pdfDict({
        Type: pdfName("Annot"),
        Subtype: pdfName("Link"),
        Rect: pdfArray([28, 298, 44, 330]),
        A: pdfDict({
          S: pdfName("URI"),
          URI: pdfString(latin1ToBytes("https://example.com/")),
        }),
      });
      const [block] = yield* read(text("here", 40, 300, 90) + text("The body of it", 72, 700), {
        page: { Annots: pdfArray([link]) },
      });
      expect(block).toMatchObject({
        content: [{ _tag: "Link", target: { url: "https://example.com/" } }],
      });
    }),
  );

  describe("vertical writing", () => {
    // 縦書き, then 二行 in the column to its left
    const columns =
      "BT /F2 20 Tf 500 700 Td <7E2666F8304D> Tj ET BT /F2 20 Tf 470 700 Td <4E8C884C> Tj ET";

    it.effect("runs down the page, in columns from right to left", () =>
      Effect.gen(function* () {
        const expected = ["Para: 縦書き二行"];
        expect(outline(yield* read(columns))).toEqual(expected);
        const options = { rotatedText: Option.some("skip" as const) };
        expect(outline(yield* read(columns, { options }))).toEqual(expected);
      }),
    );

    it.effect("uses the vertical metrics and adjustments", () =>
      Effect.gen(function* () {
        // half-height glyphs: what follows them on the page is not a gap
        const half = { DW2: pdfArray([880, -500]) };
        const one = pdfArray([0x7e26, pdfArray([-2000, 500, 880])]);
        expect(yield* spacedLines(0, half)).toEqual(["Para: 縦書", "Para: x"]);
        expect(yield* spacedLines(500, half)).toEqual(["Para: 縦 書", "Para: x"]);
        // a tall glyph moves the next one as far as it is tall
        expect(yield* spacedLines(0, { W2: one })).toEqual(["Para: 縦書", "Para: x"]);
      }),
    );
  });
});
