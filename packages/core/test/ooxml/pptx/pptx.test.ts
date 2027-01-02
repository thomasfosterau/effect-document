import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  type Block,
  blocksToText,
  bulletList,
  document,
  header,
  LineBreak,
  link,
  math,
  OrderedList,
  orderedList,
  Placeholder,
  para,
  Plain,
  plainText,
  slide,
  Slide,
  slideShow,
  str,
  strong,
  table,
  tableGrid,
  TableShape,
  textBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs, narrow } from "@thomasfosterau/effect-document/Profile";
import { type Content, bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { Pptx, PptxRead, makePptxReader, makePptxWriter } from "../../../src/ooxml/pptx/index.ts";
import { unplaced } from "./unplaced.ts";

type PptxF = FeaturesOf<typeof Pptx>;

const deckOf = (...slides: Slide[]) => trustAs<PptxF>(document([slideShow(slides)]));

const readBack = (slides: Slide[]) =>
  Effect.gen(function* () {
    return yield* makePptxReader().read(yield* makePptxWriter().write(deckOf(...slides)));
  });

const firstSlideShow = (blocks: ReadonlyArray<Block>) =>
  blocks.find((block) => Predicate.isTagged(block, "SlideShow"));

/** The blocks of the first shape on the first slide of a deck read back from `blocks`. */
const shapeBack = (blocks: Parameters<typeof textBox>[0]) =>
  Effect.gen(function* () {
    const ss = firstSlideShow((yield* readBack([slide([textBox(blocks)])])).blocks);

    const shape = ss?.slides[0]?.shapes[0];
    assert(shape !== undefined && Predicate.isTagged(shape, "TextBox"), "expected a text box");
    return shape.content;
  });

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`;
/** A slide shape holding `paras`, with `ph` in its `nvPr`. */
const sp = (paras: string, ph = "") =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
  `<p:spPr/><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`;
/** A one-run DrawingML paragraph. */
const para1 = (text: string, rPr = "") => `<a:p><a:r><a:rPr ${rPr}/><a:t>${text}</a:t></a:r></a:p>`;
/** A bulleted (or auto-numbered) paragraph at `lvl`. */
const bu = (text: string, lvl: number, auto = false) =>
  `<a:p><a:pPr lvl="${lvl}">${auto ? `<a:buAutoNum type="arabicPeriod"/>` : `<a:buChar char="-"/>`}</a:pPr><a:r><a:t>${text}</a:t></a:r></a:p>`;

describe("PPTX round-trip", () => {
  it.effect("produces a valid-looking package and reads slides back", () =>
    Effect.gen(function* () {
      const out = yield* makePptxWriter().write(deckOf(slide([textBox([para([str("hi")])])])));
      expect(out._tag).toBe("Bytes");
      const back = yield* makePptxReader().read(out);
      const ss = firstSlideShow(back.blocks);
      expect(ss?.slides).toHaveLength(1);
    }),
  );

  it.effect("preserves slide count and text content across shapes", () =>
    Effect.gen(function* () {
      const back = yield* readBack([
        slide([textBox([para([str("Slide "), strong([str("one")])])])]),
        slide([textBox([bulletList([[plainText("a")], [plainText("b")]])])]),
      ]);
      const ss = firstSlideShow(back.blocks)!;
      expect(ss.slides).toHaveLength(2);
      expect(blocksToText(back.blocks)).toContain("Slide one");
      expect(blocksToText(back.blocks)).toContain("a");
    }),
  );

  it.effect("preserves a bullet list inside a shape", () =>
    Effect.gen(function* () {
      const back = yield* readBack([
        slide([textBox([bulletList([[plainText("x")], [plainText("y")]])])]),
      ]);
      const ss = firstSlideShow(back.blocks)!;
      const shape = ss.slides[0]!.shapes[0]!;
      expect(shape._tag).toBe("TextBox");
      assert(Predicate.isTagged(shape, "TextBox"));
      expect(shape.content[0]?._tag).toBe("BulletList");
    }),
  );

  it.effect("reads a placeholder shape back as a Placeholder", () =>
    Effect.gen(function* () {
      const back = yield* readBack([slide([textBox([para([str("body")])])])]);
      expect(PptxRead.is(back)).toBe(true);
    }),
  );

  it.effect("output conforms to the PPTX profile", () =>
    Effect.gen(function* () {
      const back = yield* readBack([slide([textBox([para([str("hello")])])])]);
      expect(PptxRead.is(back)).toBe(true);
      // the writer's one layout is named, which only the read profile keeps
      const { document: narrowed, loss } = narrow(back, Pptx);
      expect(Pptx.is(narrowed)).toBe(true);
      expect(loss.entries.map((entry) => entry.feature)).toEqual(["deck.layout"]);
    }),
  );

  it.effect("a list item's later paragraphs stay in the item", () =>
    Effect.gen(function* () {
      const blocks = [
        bulletList([
          [plainText("a"), para([str("a, continued")])],
          [
            plainText("b"),
            orderedList([[plainText("b1"), para([str("b1 more")])]]),
            para([str("b more")]),
          ],
        ]),
        para([str("after the list")]),
      ];
      expect(yield* shapeBack(blocks)).toEqual(blocks);
    }),
  );

  it.effect("an item's later paragraph in a title placeholder stays a paragraph", () =>
    Effect.gen(function* () {
      const content = [bulletList([[plainText("a"), para([str("a, continued")])]])];
      const ss = firstSlideShow(
        (yield* readBack([slide([new Placeholder({ placeholderType: "title", content })])])).blocks,
      );
      const shape = ss?.slides[0]?.shapes[0];
      assert(shape !== undefined && Predicate.isTagged(shape, "Placeholder"));
      expect(shape.content).toEqual(content);
    }),
  );

  it.effect("an item that starts with a nested list keeps it", () =>
    Effect.gen(function* () {
      const blocks = [bulletList([[bulletList([[plainText("inner")]])], [plainText("b")]])];
      expect(yield* shapeBack(blocks)).toEqual(blocks);
    }),
  );

  it.effect("adjacent ordered lists stay two lists, and keep their start", () =>
    Effect.gen(function* () {
      const blocks = [
        orderedList([[plainText("a")], [plainText("b")]]),
        new OrderedList({ start: Option.some(4), items: [[plainText("c")]] }),
      ];
      expect(yield* shapeBack(blocks)).toEqual(blocks);
    }),
  );
});

/** A writer-made deck whose first slide's shape tree is replaced by `tree`. */
const deckWith = (tree: string, edit?: (files: Record<string, Uint8Array>) => void) =>
  Effect.gen(function* () {
    const out = yield* makePptxWriter().write(deckOf(slide([])));

    assert(Predicate.isTagged(out, "Bytes"), "expected bytes");
    const files = unzipSync(out.bytes);
    files["ppt/slides/slide1.xml"] = strToU8(
      `<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${tree}</p:spTree></p:cSld></p:sld>`,
    );
    edit?.(files);
    return bytes(zipSync(files));
  });
const shapesOf = (content: Content) =>
  Effect.gen(function* () {
    return firstSlideShow((yield* makePptxReader().read(content)).blocks)!.slides[0]!.shapes;
  });

/** A deck whose one slide holds a placeholder of `placeholderType` with a heading at `level`. */
const titled = (placeholderType: string, level: number) =>
  document([
    slideShow([
      slide([new Placeholder({ placeholderType, content: [header(level, [str("T")])] })]),
    ]),
  ]);

describe("PPTX reader fixes", () => {
  it.effect("shapes inside (nested) group shapes are read in order", () =>
    Effect.gen(function* () {
      const tree =
        sp(para1("one")) +
        `<p:grpSp><p:nvGrpSpPr/><p:grpSpPr/>${sp(para1("two"))}` +
        `<p:grpSp><p:nvGrpSpPr/><p:grpSpPr/>${sp(para1("three"))}</p:grpSp></p:grpSp>` +
        sp(para1("four"));
      expect(
        (yield* shapesOf(yield* deckWith(tree))).map((shape) =>
          blocksToText(Predicate.isTagged(shape, "TextBox") ? shape.content : []),
        ),
      ).toEqual(["one", "two", "three", "four"]);
    }),
  );

  it.effect('b="true" and i="true" are recognised', () =>
    Effect.gen(function* () {
      const [shape] = yield* shapesOf(yield* deckWith(sp(para1("x", `b="true" i="true"`))));
      const first =
        shape !== undefined && Predicate.isTagged(shape, "TextBox") ? shape.content[0] : undefined;
      const inline =
        first !== undefined && Predicate.isTagged(first, "Para") ? first.content[0] : undefined;
      expect(inline?._tag).toBe("Strong");
    }),
  );

  it.effect("a placeholder without a type defaults to obj", () =>
    Effect.gen(function* () {
      const [shape] = yield* shapesOf(yield* deckWith(sp(para1("x"), `<p:ph idx="1"/>`)));
      expect(shape).toMatchObject({
        _tag: "Placeholder",
        placeholderType: "obj",
        idx: Option.some(1),
      });
    }),
  );

  it.effect("title placeholders read as headers and round-trip", () =>
    Effect.gen(function* () {
      const [shape] = yield* shapesOf(
        yield* deckWith(sp(para1("Title"), `<p:ph type="ctrTitle"/>`)),
      );
      expect(shape!._tag === "Placeholder" && shape!.content[0]).toMatchObject({
        _tag: "Header",
        level: 1,
      });

      const back = yield* readBack([
        slide([
          new Placeholder({ placeholderType: "title", content: [header(1, [str("Hello")])] }),
        ]),
      ]);
      const ph = firstSlideShow(back.blocks)!.slides[0]!.shapes[0]!;
      expect(Predicate.isTagged(ph, "Placeholder") && ph.content[0]).toMatchObject({
        _tag: "Header",
        content: [{ _tag: "Str", text: "Hello" }],
      });
    }),
  );

  test("the write profile takes a level-1 heading in a title placeholder only", () => {
    expect(Pptx.is(titled("title", 1))).toBe(true);
    expect(Pptx.is(titled("ctrTitle", 1))).toBe(true);
    expect(Pptx.is(titled("body", 1))).toBe(false);
    expect(Pptx.is(titled("title", 2))).toBe(false);
    expect(Pptx.is(document([slideShow([slide([textBox([header(1, [str("T")])])])])]))).toBe(false);
    const inList = new Placeholder({
      placeholderType: "title",
      content: [bulletList([[header(1, [str("T")])]])],
    });
    expect(Pptx.is(document([slideShow([slide([inList])])]))).toBe(false);
    // a heading anywhere else narrows to a paragraph, with the rule's reason
    const { loss } = narrow(titled("body", 1), Pptx);
    expect(loss.entries).toEqual([
      expect.objectContaining({
        feature: "block.header",
        action: "converted",
        detail: expect.stringContaining("slide's title"),
      }),
    ]);
  });

  it.effect("a title heading narrows to PPTX losslessly and round-trips", () =>
    Effect.gen(function* () {
      const doc = document([
        slideShow([
          slide([
            new Placeholder({ placeholderType: "title", content: [header(1, [str("Hello")])] }),
            textBox([para([str("Body")])]),
          ]),
        ]),
      ]);
      const { document: narrowed, loss } = narrow(doc, Pptx);
      expect(loss.isLossless).toBe(true);
      const back = yield* makePptxReader().read(yield* makePptxWriter().write(narrowed));
      expect(PptxRead.is(back)).toBe(true);
      const slides = firstSlideShow(narrow(back, Pptx).document.blocks)?.slides;
      expect(slides?.map(({ shapes }) => shapes.map(unplaced))).toEqual(
        firstSlideShow(doc.blocks)?.slides.map(({ shapes }) => shapes),
      );
    }),
  );

  it.effect("keeps equations, in text, a title, a table's cell and the notes", () =>
    Effect.gen(function* () {
      const equation = para([str("so "), math("x_1+\\frac{1}{2}"), str(" and")]);
      const back = yield* readBack([
        new Slide({
          shapes: [
            new Placeholder({
              placeholderType: "title",
              content: [header(1, [math("\\alpha")])],
            }),
            textBox([equation, para([math("\\sum_ii", "display")])]),
            new TableShape({ table: table({ rows: [[[equation]]] }) }),
          ],
          notes: Option.some([equation]),
        }),
      ]);
      const [read] = firstSlideShow(back.blocks)?.slides ?? [];
      expect(read?.notes).toEqual(Option.some([equation]));
      const [title, text, cells] = read?.shapes ?? [];
      expect(title).toMatchObject({ content: [header(1, [math("\\alpha")])] });
      expect(text).toMatchObject({ content: [equation, para([math("\\sum_ii", "display")])] });
      assert(Predicate.isTagged(cells, "TableShape"));
      expect(
        tableGrid(cells.table)
          .flat()
          .map(({ cell }) => cell.content),
      ).toEqual([[equation]]);
    }),
  );

  it.effect("reads an equation, and not the picture that stands for it in older apps", () =>
    Effect.gen(function* () {
      const equation = `<a:p><a14:m><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath></a14:m></a:p>`;
      const alternate = (choice: string): string =>
        `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">` +
        `<mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${sp(choice)}</mc:Choice>` +
        `<mc:Fallback>${sp(para1("older"))}</mc:Fallback></mc:AlternateContent>`;
      // anything else that needs the extension is left to its fallback
      const content = yield* deckWith(alternate(equation) + alternate(para1("newer")));
      const back = yield* makePptxReader().read(content);
      expect(firstSlideShow(back.blocks)?.slides[0]?.shapes).toMatchObject([
        { content: [para([math("x")])] },
        { content: [para([str("older")])] },
      ]);
    }),
  );

  it.effect("a slide with a missing part fails instead of being skipped", () =>
    Effect.gen(function* () {
      const content = yield* deckWith(sp(para1("x")), (files) => {
        delete files["ppt/slides/slide1.xml"];
      });
      const error = yield* Effect.flip(makePptxReader().read(content));
      expect(error._tag).toBe("DocumentParseError");
      expect(error.reason).toContain("slide1.xml");
    }),
  );

  it.effect("field text and line breaks are kept", () =>
    Effect.gen(function* () {
      const paras = `<a:p><a:r><a:t>Slide </a:t></a:r><a:fld id="{1}" type="slidenum"><a:t>3</a:t></a:fld><a:br/><a:r><a:t>end</a:t></a:r></a:p>`;
      const [shape] = yield* shapesOf(yield* deckWith(sp(paras)));
      expect(blocksToText(shape!._tag === "TextBox" ? shape!.content : [])).toBe("Slide 3\nend");
    }),
  );

  it.effect("lvl nests bullet lists, and nested lists round-trip", () =>
    Effect.gen(function* () {
      const [shape] = yield* shapesOf(
        yield* deckWith(
          sp(bu("a", 0) + bu("a1", 1) + bu("a1i", 2, true) + bu("a2", 1) + bu("b", 0)),
        ),
      );
      const nested = bulletList([
        [
          plainText("a"),
          bulletList([[plainText("a1"), orderedList([[plainText("a1i")]])], [plainText("a2")]]),
        ],
        [plainText("b")],
      ]);
      expect(shape!._tag === "TextBox" && shape!.content).toEqual([nested]);

      const back = yield* readBack([slide([textBox([nested])])]);
      expect(firstSlideShow(back.blocks)!.slides[0]!.shapes[0]).toMatchObject({
        content: [nested],
      });
    }),
  );
});

const to = (url: string, text: string, title?: string) => link([str(text)], url, title);
/** A run, with its link. */
const run = (text: string, click = "") => `<a:r><a:rPr>${click}</a:rPr><a:t>${text}</a:t></a:r>`;
const click = (attrs: string) => `<a:hlinkClick ${attrs}/>`;
/** An external relationship to `id`.example. */
const rel = (id: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://${id}.example" TargetMode="External"/>`;

describe("PPTX speaker notes and links", () => {
  it.effect("round-trips notes, and links in slides and notes", () =>
    Effect.gen(function* () {
      const slides = [
        slide(
          [
            textBox([
              para([
                str("see "),
                link([str("a"), strong([str("b")])], "https://example.com/?a=1&b=2", "A <tip>"),
                // next to each other, but not to the same place
                to("https://example.com/", "c"),
                to("#slide-2", "next"),
              ]),
              bulletList([[plainText("x")], [new Plain({ content: [to("mailto:a@b.c", "y")] })]]),
            ]),
          ],
          [para([str("say "), to("#slide-1", "this")]), bulletList([[plainText("z")]])],
        ),
        slide([
          textBox([para([to("#elsewhere", "not a slide"), to("#slide-3", "no such slide")])]),
        ]),
      ];
      const back = firstSlideShow((yield* readBack(slides)).blocks);
      expect(back?.slides.map((state) => state.notes)).toEqual(slides.map((state) => state.notes));
      expect(back?.slides.map((state) => state.shapes.map(unplaced))).toEqual(
        slides.map((state) => state.shapes),
      );
    }),
  );

  it.effect("names a linked slide without a folder, which LibreOffice needs", () =>
    Effect.gen(function* () {
      const content = yield* makePptxWriter().write(
        deckOf(slide([textBox([para([to("#slide-1", "here")])])])),
      );
      assert(Predicate.isTagged(content, "Bytes"));
      const rels = unzipSync(content.bytes)["ppt/slides/_rels/slide1.xml.rels"];
      expect(strFromU8(rels ?? new Uint8Array())).toContain('Target="slide1.xml"');
    }),
  );

  it.effect("a link inside a link, or to nowhere, is written as text", () =>
    Effect.gen(function* () {
      const inner = link([str("a"), to("https://b.example", "b")], "https://a.example");
      expect(yield* shapeBack([para([inner, to("", "c")])])).toEqual([
        para([link([str("a"), str("b")], "https://a.example"), str("c")]),
      ]);
    }),
  );

  it.effect("reads a whole shape's link, and leaves out links that are actions", () =>
    Effect.gen(function* () {
      const content = yield* makePptxWriter().write(deckOf(slide([textBox([])])));
      assert(Predicate.isTagged(content, "Bytes"));
      const files = unzipSync(content.bytes);
      files["ppt/slides/slide1.xml"] = strToU8(
        `<p:sld ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:cSld><p:spTree>` +
          `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s">${click('r:id="u"')}</p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>` +
          `<p:txBody><a:bodyPr/><a:p>${run("a")}<a:br/>${run("b", click('r:id="v"'))}</a:p></p:txBody></p:sp>` +
          sp(
            `<a:p>${run("next", click('r:id="" action="ppaction://hlinkshowjump?jump=nextslide"'))}` +
              `${run("gone", click('r:id="none"'))}${run("none", click('r:id="" action="ppaction://noaction"'))}</a:p>`,
          ) +
          `</p:spTree></p:cSld></p:sld>`,
      );
      files["ppt/slides/_rels/slide1.xml.rels"] = strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("u")}${rel("v")}</Relationships>`,
      );
      const [doc, found] = yield* collectDiagnostics(makePptxReader().read(bytes(zipSync(files))));
      expect(firstSlideShow(doc.blocks)?.slides[0]?.shapes).toEqual([
        textBox([
          para([
            link([str("a"), new LineBreak()], "https://u.example"),
            to("https://v.example", "b"),
          ]),
        ]),
        textBox([para([str("next"), str("gone"), str("none")])]),
      ]);
      expect(
        found.flatMap((data) => (data.code === "pptx.contentSkipped" ? [data.detail] : [])),
      ).toEqual(["links that are actions or lead nowhere are not read: 2 left out"]);
    }),
  );
});
