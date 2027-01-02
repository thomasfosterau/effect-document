/**
 * The document outline: the writer builds one from the
 * headings, and the layout reader takes heading levels from it.
 */

import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import { assert, describe, expect } from "vite-plus/test";
import { type Block, document, header, para, str } from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { type PdfFeature, makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import {
  PdfBuilder,
  PdfFile,
  type PdfDict,
  type PdfDictEntries,
  type PdfRef,
  isRef,
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfName,
  pdfStream,
  pdfTextString,
} from "../../src/pdf/cos/index.ts";
import { readOutline } from "../../src/pdf/text/outline.ts";
import { dictAt, itemsAt } from "./lookup.ts";

const write = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    const content = yield* makePdfWriter().write(trustAs<PdfFeature>(document(blocks)));

    assert(Predicate.isTagged(content, "Bytes"));
    return content.bytes;
  });

const read = (data: Uint8Array) => makePdfReader().read(bytes(data));

describe("the writer's outline", () => {
  it.effect("has an item per heading, nested by level, going to its page", () =>
    Effect.gen(function* () {
      const filler = para([str(Array.from({ length: 700 }, (_, index) => `w${index}`).join(" "))]);
      const file = PdfFile.open(
        yield* write([
          header(1, [str("One")]),
          header(3, [str("One.a")]),
          header(2, [str("One.b")]),
          filler,
          header(1, [str("Two")]),
          para([str("no heading")]),
        ]),
      );
      expect(readOutline(file)).toEqual([
        { title: "One", depth: 1 },
        { title: "One.a", depth: 2 },
        { title: "One.b", depth: 2 },
        { title: "Two", depth: 1 },
      ]);
      const outlines = dictAt(file, file.catalog, "Outlines");
      expect(file.lookupNumber(outlines, "Count")).toEqual(Option.some(4));
      const one = dictAt(file, outlines, "First");
      expect(file.lookupNumber(one, "Count")).toEqual(Option.some(2));
      // "Two" is on the second page, after the filler
      const two = dictAt(file, outlines, "Last");
      const dest = itemsAt(file, two, "Dest");
      const pages = file.pages();
      expect(pages.length).toBeGreaterThan(1);
      const target = dest[0];
      assert(isRef(target));
      expect(
        pages.findIndex((page) => Option.exists(page.ref, (ref) => ref.num === target.num)),
      ).toBe(pages.length - 1);
      expect(dest[1]).toEqual(pdfName("XYZ"));
    }),
  );

  it.effect("a document without headings has no outline", () =>
    Effect.gen(function* () {
      const file = PdfFile.open(yield* write([para([str("x")])]));
      expect(file.catalog.entries.has("Outlines")).toBe(false);
    }),
  );
});

/** An untagged one-page PDF with the given content and outline items (title, depth). */
const untagged = (
  content: string,
  outline: (pdf: PdfBuilder, parent: PdfRef) => ReadonlyArray<PdfRef>,
): Uint8Array => {
  const pdf = new PdfBuilder();
  const pages = pdf.alloc();
  const font = pdf.add(
    pdfDict({
      Type: pdfName("Font"),
      Subtype: pdfName("Type1"),
      BaseFont: pdfName("Helvetica"),
      Encoding: pdfName("WinAnsiEncoding"),
    }),
  );
  const page = pdf.add(
    pdfDict({
      Type: pdfName("Page"),
      Parent: pages,
      MediaBox: pdfArray([0, 0, 612, 792]),
      Contents: pdf.add(pdfStream(pdfDict(), latin1ToBytes(content))),
      Resources: pdfDict({ Font: pdfDict({ F: font }) }),
    }),
  );
  pdf.set(pages, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray([page]), Count: 1 }));
  const root = pdf.alloc();
  const items = outline(pdf, root);
  pdf.set(
    root,
    pdfDict({ Type: pdfName("Outlines"), First: items[0], Last: items[items.length - 1] }),
  );
  return pdf.build({
    root: pdf.add(pdfDict({ Type: pdfName("Catalog"), Pages: pages, Outlines: root })),
  });
};

const text = (size: number, yValue: number, state: string): string =>
  `BT /F ${size} Tf 72 ${yValue} Td (${state}) Tj ET`;

const body = text(11, 640, "Body text that is set in the most common size of all, by far.");

/** An outline item dictionary. */
const outlineItem = (title: string, entries: PdfDictEntries): PdfDict =>
  pdfDict({ Title: pdfTextString(title), ...entries });

describe("reading heading levels from the outline", () => {
  it.effect("an untagged file's headings take the outline's depth, not their size rank", () =>
    Effect.gen(function* () {
      const data = untagged(
        [text(20, 720, "Chapter"), text(16, 690, "Section"), body].join("\n"),
        (pdf, parent) => {
          const chapter = pdf.alloc();
          const section = pdf.add(outlineItem("Section", { Parent: chapter }));
          pdf.set(
            chapter,
            outlineItem("Chapter", { Parent: parent, First: section, Last: section }),
          );
          const top = pdf.add(
            outlineItem("Book", { Parent: parent, First: chapter, Last: chapter }),
          );
          return [top];
        },
      );
      const levels = (yield* read(data)).blocks.flatMap((block) =>
        Predicate.isTagged(block, "Header") ? [block.level] : [],
      );
      expect(levels).toEqual([2, 3]);
    }),
  );

  it.effect("a heading missing from the outline is ranked by size", () =>
    Effect.gen(function* () {
      const data = untagged(
        [text(20, 720, "Chapter"), text(16, 690, "Section"), body].join("\n"),
        (pdf, parent) => [pdf.add(outlineItem("Elsewhere", { Parent: parent }))],
      );
      const levels = (yield* read(data)).blocks.flatMap((block) =>
        Predicate.isTagged(block, "Header") ? [block.level] : [],
      );
      expect(levels).toEqual([1, 2]);
    }),
  );

  it.effect("a cyclic outline ends", () =>
    Effect.gen(function* () {
      const data = untagged(body, (pdf, parent) => {
        const firstPdfRef = pdf.alloc();
        const secondPdfRef = pdf.add(outlineItem("B", { Parent: parent, Next: firstPdfRef }));
        pdf.set(
          firstPdfRef,
          outlineItem("A", { Parent: parent, Next: secondPdfRef, First: firstPdfRef }),
        );
        return [firstPdfRef];
      });
      const file = PdfFile.open(data);
      expect(readOutline(file)).toEqual([
        { title: "A", depth: 1 },
        { title: "B", depth: 1 },
      ]);
      expect((yield* read(data)).blocks.length).toBe(1);
    }),
  );
});
