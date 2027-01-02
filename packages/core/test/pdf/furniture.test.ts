import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makePdfReader, type PdfReaderOptions } from "../../src/pdf/index.ts";
import { pdfDict, pdfName } from "../../src/pdf/cos/index.ts";
import { somePages } from "./onePage.ts";

const Font = pdfDict({
  F1: pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName("Type1"),
    BaseFont: pdfName("Helvetica"),
  }),
});

const show = (text: string, up: number, left = 72, size = 10): string =>
  `BT /F1 ${size} Tf ${left} ${up} Td (${text}) Tj ET\n`;

const artifact = (content: string): string => `/Artifact BMC ${content} EMC\n`;

/** The text and the diagnostics' codes of a PDF with these pages. */
const read = (contents: ReadonlyArray<string>, options: PdfReaderOptions = {}) =>
  Effect.map(
    collectDiagnostics(makePdfReader(options).read(bytes(somePages(contents, { Font })))),
    ([{ blocks }, diagnostics]) => [blocksToText(blocks), diagnostics.map(({ code }) => code)],
  );

const FURNITURE = ["pdf.pageFurniture"];
const words = ["alpha", "beta", "gamma", "delta"];

/** A page for each of `numbers`, which is at its bottom. */
const footed = (numbers: ReadonlyArray<string>) =>
  numbers.map((number, index) => show(`${words[index]}.`, 600) + show(number, 40));

/** Three pages, each with a word of its own. */
const three = (content: (word: string) => string) => words.slice(0, 3).map(content);

describe("page furniture", () => {
  it.effect(
    "what repeats at the edge of the pages is left out, and a paragraph goes on past it",
    () =>
      Effect.gen(function* () {
        const long = "a line that is as long as all the others of its page and ends without a stop";
        const pages = words.map(
          (word, index) =>
            // the header of a left page is at the other side than of a right one
            show("The Title", 750, index % 2 === 0 ? 72 : 480) +
            show(`${word} ${long}`, 690) +
            show(`- ${index + 7} -`, 40, 300),
        );
        expect(yield* read(pages)).toEqual([
          words.map((word) => `${word} ${long}`).join(" "),
          FURNITURE,
        ]);
        const [text, diagnostics] = yield* read(pages, { pageFurniture: Option.some("read") });
        expect(text).toContain("The Title");
        expect(diagnostics).toEqual([]);
      }),
  );

  it.effect(
    "a number that doesn't go up with the page is text, but for one that says what it is",
    () =>
      Effect.gen(function* () {
        expect(yield* read(footed(["4", "9", "2"]))).toEqual(["alpha.\n4\nbeta.\n9 gamma.\n2", []]);
        expect(yield* read(footed(["Page 1 of 1"]))).toEqual(["alpha.", FURNITURE]);
        expect(yield* read(footed(["1"]))).toEqual(["alpha.\n1", []]);
      }),
  );

  it.effect("a table's head, a slide's title and a row of labels are text", () =>
    Effect.gen(function* () {
      const kept = [
        three((word) => show("Name", 740) + show(`${word}.`, 728)),
        three((word) => show("Results", 740, 72, 20) + show(`${word}${word}${word}.`, 600)),
        three(
          (word) =>
            [72, 200, 320, 440].map((left) => show("N", 740, left)).join("") +
            show(`${word}.`, 600),
        ),
      ];
      const found = yield* Effect.forEach(kept, (pages) => read(pages), { concurrency: 1 });
      expect(found.map(([, diagnostics]) => diagnostics)).toEqual([[], [], []]);
    }),
  );

  it.effect("an artifact at the edge needs no repeats, unless most of the text is one", () =>
    Effect.gen(function* () {
      const body = show("The text of the page.", 600);
      const note = show("Printed on Monday", 30);
      expect(yield* read([body + artifact(note)])).toEqual(["The text of the page.", FURNITURE]);
      expect(yield* read([artifact(body) + artifact(note)])).toEqual([
        "The text of the page.\nPrinted on Monday",
        [],
      ]);
    }),
  );
});
