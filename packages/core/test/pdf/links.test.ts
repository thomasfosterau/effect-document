/** Links within a document: where they lead, read from real kinds of destinations and written as names. */

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { assert, expect } from "vite-plus/test";
import {
  Attributes,
  type Block,
  bulletList,
  document,
  Header,
  Image,
  type Inline,
  Link,
  para,
  Span,
  str,
  table,
} from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { Pdf, PdfWrite, type PdfWriteFeature } from "@thomasfosterau/effect-document/Pdf";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import {
  pdfArray,
  pdfDict,
  pdfName,
  type PdfObject,
  type PdfRef,
  pdfTextString,
} from "../../src/pdf/cos/index.ts";
import { buildPages } from "./onePage.ts";

/** A PNG of one pixel. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNwAAAAQgBBKTf07wAAAABJRU5ErkJggg==";

const named = (id: string) => Option.some(Attributes.make({ id: Option.some(id) }));

/** Inlines as Markdown would have them, with the ids of spans in braces. */
const inlineText = (inline: Inline): string => {
  if (Predicate.isTagged(inline, "Str")) return inline.text;
  if (Predicate.isTagged(inline, "Link"))
    return `[${inline.content.map(inlineText).join("")}](${inline.target.url})`;
  if (Predicate.isTagged(inline, "Span"))
    return `{${Option.getOrElse(
      Option.flatMap(inline.attr, ({ id }) => id),
      () => "",
    )}}${inline.content.map(inlineText).join("")}`;
  return Predicate.isTagged(inline, "Image") ? `<${inline.alt.map(inlineText).join("")}>` : " ";
};

/** Blocks as their text, a heading after its id, and those of lists in one line. */
const outline = (blocks: ReadonlyArray<Block>): ReadonlyArray<string> =>
  blocks.map((block) => {
    if (Predicate.isTagged(block, "Header"))
      return `#${Option.getOrElse(
        Option.flatMap(block.attr, ({ id }) => id),
        () => "",
      )} ${block.content.map(inlineText).join("")}`;
    if (Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain"))
      return block.content.map(inlineText).join("");
    return Predicate.isTagged(block, "BulletList")
      ? block.items.map((item) => outline(item).join("")).join("; ")
      : block._tag;
  });

const Font = pdfDict({
  F1: pdfDict({ Type: pdfName("Font"), Subtype: pdfName("Type1"), BaseFont: pdfName("Helvetica") }),
});

const show = (text: string, left: number, up: number, size = 10): string =>
  `BT /F1 ${size} Tf ${left} ${up} Td (${text}) Tj ET\n`;

const readPdf = (data: Uint8Array) =>
  Effect.gen(function* () {
    const doc = yield* makePdfReader().read(bytes(data));
    yield* Pdf.validate(doc);

    return outline(doc.blocks);
  });

/** What a page with the line "Go" under a link, and then `contents`, reads as. */
const follow = (
  link: (page: PdfRef) => Record<string, PdfObject>,
  contents: string,
  catalog: (page: PdfRef) => Record<string, PdfObject> = () => ({}),
) =>
  readPdf(
    buildPages([show("Go", 50, 700) + contents], (pdf, [page]) => ({
      resources: { Font },
      page: {
        Annots: pdfArray([
          pdfDict({
            Subtype: pdfName("Link"),
            Rect: pdfArray([48, 695, 70, 712]),
            ...link(page!),
          }),
        ]),
      },
      catalog: catalog(page!),
    })),
  );

const xyz = (page: PdfObject, left: PdfObject, top: PdfObject) =>
  pdfArray([page, pdfName("XYZ"), left, top, null]);

describe("reading links within a file", () => {
  const TEXT = show("First", 50, 600) + show("Second", 50, 500);

  it.effect.each<
    readonly [string, (page: PdfRef) => Record<string, PdfObject>, ReadonlyArray<string>]
  >([
    [
      "a page and a place",
      (page) => ({ Dest: xyz(page, 50, 510) }),
      ["[Go](#page-1-282)", "First", "{page-1-282}Second"],
    ],
    [
      "an action, and a page by its number",
      () => ({ A: pdfDict({ S: pdfName("GoTo"), D: xyz(0, null, 610) }) }),
      ["[Go](#page-1-182)", "{page-1-182}First", "Second"],
    ],
    [
      "a whole page",
      (page) => ({ Dest: pdfArray([page, pdfName("Fit")]) }),
      ["{page-1}[Go](#page-1)", "First", "Second"],
    ],
    [
      "its width from a height",
      (page) => ({ Dest: pdfArray([page, pdfName("FitH"), 510]) }),
      ["[Go](#page-1-282)", "First", "{page-1-282}Second"],
    ],
    ["a page that is not there", () => ({ Dest: xyz(7, 0, 0) }), ["Go", "First", "Second"]],
    ["a name that is not there", () => ({ Dest: pdfTextString("x") }), ["Go", "First", "Second"]],
    [
      "another file",
      () => ({
        A: pdfDict({
          S: pdfName("GoToR"),
          F: pdfDict({ F: pdfTextString("b.pdf") }),
          D: pdfArray([2, pdfName("Fit")]),
        }),
      }),
      ["[Go](b.pdf#page=3)", "First", "Second"],
    ],
  ])("to %s", ([, link, expected]) =>
    Effect.gen(function* () {
      expect(yield* follow(link, TEXT)).toEqual(expected);
    }),
  );

  it.effect("names are found in the tree and in the older dictionary", () =>
    Effect.gen(function* () {
      const text = yield* follow(
        () => ({ Dest: pdfTextString("second") }),
        show("First", 50, 600, 20) + show("Second", 50, 500),
        (page) => ({
          // a heading has its name from either, and other text if a link leads there
          Dests: pdfDict({ first: pdfDict({ D: xyz(page, 50, 620) }), body: xyz(page, 90, 510) }),
          Names: pdfDict({
            Dests: pdfDict({
              Kids: pdfArray([
                pdfDict({ Names: pdfArray([pdfTextString("second"), xyz(page, 50, 510)]) }),
              ]),
            }),
          }),
        }),
      );
      expect(text).toEqual(["[Go](#second)", "#first First", "{second}Second"]);
    }),
  );

  it.effect("a place is that of the text in its own column", () =>
    Effect.gen(function* () {
      const text = yield* follow(
        (page) => ({ Dest: xyz(page, 300, 620) }),
        // the left column has a line that is nearer in height
        show("Left of it all", 50, 612) + show("Right", 320, 600),
      );
      expect(text).toContain("Left of it all {page-1-172}Right");
    }),
  );
});

const go = (id: string) => new Link({ content: [str("Go")], target: { url: `#${id}` } });
const write = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    const doc = document(blocks);
    yield* PdfWrite.validate(doc);
    const content = yield* makePdfWriter().write(trustAs<PdfWriteFeature>(doc));
    assert(Predicate.isTagged(content, "Bytes"));

    return content.bytes;
  });

describe("writing links within a document", () => {
  it.effect("headings, and places in text, lists and tables, are found again", () =>
    Effect.gen(function* () {
      const target = (id: string) => new Span({ attr: named(id), content: [str("Here")] });
      const file = yield* write([
        para([go("été"), str(" "), go("mid"), str(" "), go("item"), str(" "), go("end")]),
        new Header({ level: 1, attr: named("été"), content: [str("Summer")] }),
        para([str("Some text and "), target("mid"), str(" more")]),
        bulletList([[para([target("item")])]]),
        para([str("Last"), new Span({ attr: named("end"), content: [] })]),
      ]);
      expect(yield* readPdf(file)).toEqual([
        "[Go ](#été)[Go ](#mid)[Go ](#item)[Go](#end)",
        "#été Summer",
        "Some text and {mid}Here more",
        "{item}Here",
        "Las{end}t",
      ]);
    }),
  );

  it.effect("the head of a table that is shown again leads nowhere", () =>
    Effect.gen(function* () {
      const file = yield* write([
        para([go("row")]),
        table({
          headers: Option.some(["Head"]),
          rows: Array.from({ length: 60 }, (_, index) => [
            [
              para([
                new Span({ attr: named(index === 59 ? "row" : `r${index}`), content: [str("x")] }),
              ]),
            ],
          ]),
        }),
      ]);
      const doc = yield* makePdfReader().read(bytes(file));
      const found = doc.blocks.flatMap((block) =>
        Predicate.isTagged(block, "Table")
          ? block.body.flatMap(({ cells }) => cells.flatMap(({ content }) => outline(content)))
          : [],
      );
      expect(found.filter((text) => text !== "x")).toEqual(["{row}x"]);
      expect(found.indexOf("{row}x")).toBe(59);
    }),
  );

  it.effect("a link may lead to a picture, or to a heading that is one", () =>
    Effect.gen(function* () {
      const picture = new Image({ alt: [str("A dot")], target: { url: PICTURE } });
      const file = yield* write([
        para([go("dot"), str(" "), go("logo")]),
        para([str("Above")]),
        para([new Span({ attr: named("dot"), content: [picture] })]),
        new Header({ level: 2, attr: named("logo"), content: [picture] }),
        para([str("Below")]),
      ]);
      expect(yield* readPdf(file)).toEqual([
        "[Go ](#dot)[Go](#logo)",
        "Above",
        "{dot}<A dot>",
        "#logo <A dot>",
        "Below",
      ]);
    }),
  );

  it.effect("a link to an id that the document lacks stays an address", () =>
    Effect.gen(function* () {
      expect(yield* readPdf(yield* write([para([go("none")])]))).toEqual(["[Go](#none)"]);
    }),
  );
});
