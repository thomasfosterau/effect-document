/** PPTX pictures and tables: `p:pic` and `a:tbl`, read and written. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  addResource,
  Attributes,
  type Block,
  blocksToText,
  ColSpec,
  type Document,
  document,
  link,
  para,
  Picture,
  Resource,
  resourceOf,
  resourceUrl,
  type Shape,
  slide,
  slideShow,
  str,
  Table,
  TableCell,
  TableRow,
  TableShape,
  textBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, narrow, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics, type Content } from "@thomasfosterau/effect-document/Io";
import { Markdown } from "@thomasfosterau/effect-document/Profiles";
import { makePptxReader, makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";
import { unplaced } from "./unplaced.ts";

/** The header of a PNG of a size in pixels, all of it that is read. */
const png = (width: number, height: number): Uint8Array => {
  const data = new DataView(new ArrayBuffer(33));
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height].forEach((count, index) =>
    data.setUint32(index * 4, count),
  );
  return new Uint8Array(data.buffer);
};
const { resources, id } = addResource(
  {},
  new Resource({ mediaType: "image/png", bytes: png(192, 96) }),
);
const FILE = resourceUrl(id);

const write = (...shapes: ReadonlyArray<Shape>) =>
  collectDiagnostics(
    makePptxWriter().write(
      trustAs<FeaturesOf<typeof Pptx>>(document([slideShow([slide(shapes)])], {}, resources)),
    ),
  );
const partsOf = (content: Content) => {
  assert(Predicate.isTagged(content, "Bytes"));
  return unzipSync(content.bytes);
};
const shapesOf = (doc: Document): ReadonlyArray<Shape> =>
  doc.blocks.flatMap((block) =>
    Predicate.isTagged(block, "SlideShow")
      ? block.slides.flatMap((state) => state.shapes.map(unplaced))
      : [],
  );
const read = (content: Content) => collectDiagnostics(makePptxReader().read(content));

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS = "ppt/slides/_rels/slide1.xml.rels";
/** Read a slide of `shapes`; `rIdP` is a picture's file, `rIdX` one missing, `rIdL` an address. */
const readSlide = (shapes: string) =>
  Effect.gen(function* () {
    const [content] = yield* write();
    const parts = partsOf(content);
    const [doc, diagnostics] = yield* read(
      bytes(
        zipSync({
          ...parts,
          "ppt/media/a.png": png(2, 2),
          "ppt/slides/slide1.xml": strToU8(
            `<p:sld xmlns:p="p" xmlns:a="a" xmlns:r="r"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`,
          ),
          [RELS]: strToU8(
            strFromU8(parts[RELS] ?? new Uint8Array()).replace(
              "</Relationships>",
              `<Relationship Id="rIdP" Type="${REL}/image" Target="../media/a.png"/>` +
                `<Relationship Id="rIdX" Type="${REL}/image" Target="../media/none.png"/>` +
                `<Relationship Id="rIdL" Type="${REL}/image" Target="https://x.test/b.png" TargetMode="External"/>` +
                `<Relationship Id="rIdH" Type="${REL}/hyperlink" Target="https://x.test/" TargetMode="External"/></Relationships>`,
            ),
          ),
        }),
      ),
    );

    return {
      doc,
      shapes: shapesOf(doc),
      details: diagnostics.map((diagnostic) => diagnostic.detail),
    };
  });

const pic = (blip: string, about = "", nvPr = "", click = "") =>
  `<p:pic><p:nvPicPr><p:cNvPr id="2" ${about}>${click}</p:cNvPr><p:cNvPicPr/><p:nvPr>${nvPr}</p:nvPr></p:nvPicPr>` +
  `<p:blipFill><a:blip ${blip}/></p:blipFill><p:spPr><a:xfrm><a:ext cx="1828800" cy="914400"/></a:xfrm></p:spPr></p:pic>`;
const EMBED = `r:embed="rIdP"`;

const picturesOf = (shapes: ReadonlyArray<Shape>) =>
  shapes.flatMap((shape) => (Predicate.isTagged(shape, "Picture") ? [shape] : []));
const sizeOf = (picture: Picture) => Option.flatMap(picture.attr, (value) => value.data);
const sized = (data: Record<string, string>, src = FILE) =>
  new Picture({
    src,
    alt: Option.some("a & b"),
    attr: Option.some(Attributes.make({ data: Option.some(data) })),
  });

describe("PPTX pictures", () => {
  it.effect("reads a picture's file, text and size", () =>
    Effect.gen(function* () {
      const { doc, shapes, details } = yield* readSlide(
        pic(EMBED, `descr="a &amp; b" title="T"`) +
          `<p:grpSp>${pic(EMBED, `title="T"`)}</p:grpSp>` +
          pic(`r:link="rIdL"`),
      );
      const [one, grouped, linked] = picturesOf(shapes);
      assert(one !== undefined && grouped !== undefined && linked !== undefined);
      expect(one.alt).toEqual(Option.some("a & b"));
      expect(sizeOf(one)).toEqual(Option.some({ width: "2in", height: "1in" }));
      expect(Option.map(resourceOf(doc, one.src), (resource) => resource.bytes)).toEqual(
        Option.some(png(2, 2)),
      );
      // the group scales it, so what it says isn't its size
      expect([grouped.src, grouped.alt, grouped.attr]).toEqual([
        one.src,
        Option.some("T"),
        Option.none(),
      ]);
      expect(linked.src).toBe("https://x.test/b.png");
      expect(details).toEqual([]);
    }),
  );

  it.effect("reports what a picture loses", () =>
    Effect.gen(function* () {
      const { shapes, details } = yield* readSlide(
        pic(`r:embed="rIdX"`) +
          "<p:pic/>" +
          pic(EMBED, "", `<a:videoFile r:link="rIdH"/>`) +
          pic(EMBED, "", "", `<a:hlinkClick r:id="rIdH"/>`) +
          pic(EMBED, "", "", `<a:hlinkClick r:id="" action="ppaction://noaction"/>`),
      );
      // the still of a video, the picture with a link, and the last
      expect(picturesOf(shapes)).toHaveLength(3);
      expect(details).toEqual([
        "audio and video are not read: 1 left out",
        "links on pictures are not read: 1 left out",
        "pictures without a file are not read: 2 left out",
      ]);
    }),
  );

  it.effect("round-trips a picture, its file written once", () =>
    Effect.gen(function* () {
      const linked = sized({ width: "1in", height: "1in" }, "https://x.test/b.png");
      const pictures = [sized({ width: "2in", height: "0.5in" }), sized({ width: "1in" }), linked];
      const [content, diagnostics] = yield* write(...pictures);
      expect(diagnostics).toEqual([]);
      const media = Object.keys(partsOf(content)).filter((name) => name.includes("media"));
      expect(media).toEqual(["ppt/media/image1.png"]);
      const [doc] = yield* read(content);
      // a width alone keeps the file's shape
      expect(shapesOf(doc)).toEqual([
        pictures[0],
        sized({ width: "1in", height: "0.5in" }),
        linked,
      ]);
      expect(resourceOf(doc, FILE)).toMatchObject(
        Option.some({ mediaType: "image/png", bytes: png(192, 96) }),
      );
    }),
  );

  it.effect("fits shapes on the slide, each below the last", () =>
    Effect.gen(function* () {
      const [content] = yield* write(
        sized({ width: "20in", height: "15in" }),
        textBox([para([str("x")])]),
        sized({ width: "2in", height: "1in" }),
        sized({ width: "2in", height: "1in" }),
      );
      const xml = strFromU8(partsOf(content)["ppt/slides/slide1.xml"] ?? new Uint8Array());
      const boxes = Array.from(
        xml.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/g),
        ([, ...rest]) => rest.map(Number),
      );
      expect(boxes).toHaveLength(4);
      const [first] = boxes;
      // twenty inches by fifteen, made smaller
      expect((first?.[2] ?? 0) / (first?.[3] ?? 1)).toBeCloseTo(4 / 3, 4);
      const ends = boxes.map(([, yValue = 0, , height = 0]) => yValue + height);
      expect(ends.at(-1)).toBeLessThan(6_858_000);
      expect(boxes.slice(1).every(([, yValue = 0], index) => yValue > (ends[index] ?? 0))).toBe(
        true,
      );
    }),
  );

  it.effect("writes a picture without a file as its text, and reports it", () =>
    Effect.gen(function* () {
      const [content, diagnostics] = yield* write(
        sized({}, "resource:none"),
        sized({ loading: "lazy" }),
      );
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "pptx.imageMissing",
        "pptx.imageAttributesSkipped",
      ]);
      const [doc] = yield* read(content);
      expect(shapesOf(doc)[0]).toEqual(textBox([para([str("a & b")])]));
    }),
  );

  it("becomes an image when a deck becomes prose", () => {
    const { document: prose } = narrow(
      document([slideShow([slide([sized({}, "https://x.test/b.png")])])]),
      Markdown,
    );
    const [block] = prose.blocks;
    assert(block !== undefined && Predicate.isTagged(block, "Para"));
    expect(block.content).toMatchObject([
      { _tag: "Image", target: { url: "https://x.test/b.png" }, alt: [{ text: "a & b" }] },
    ]);
  });
});

const cellOf = (text: string, rest: Partial<TableCell> = {}) =>
  new TableCell({ content: text === "" ? [] : [para([str(text)])], ...rest });
const row = (...cells: ReadonlyArray<TableCell>) => new TableRow({ cells });
const tableBack = (table: Table) =>
  Effect.gen(function* () {
    const [content, diagnostics] = yield* write(new TableShape({ table }));
    const [doc] = yield* read(content);

    const shapes = shapesOf(doc);
    const back = shapes.at(-1);
    assert(back !== undefined && Predicate.isTagged(back, "TableShape"));
    return { back: back.table, shapes, codes: diagnostics.map((diagnostic) => diagnostic.code) };
  });
const CENTER = Option.some("center" as const);
const RIGHT = Option.some("right" as const);

/** What the cells of rows hold, but for how they look. */
const show = (rows: ReadonlyArray<TableRow>) =>
  rows.map(({ cells }) =>
    cells.map((cell) => [blocksToText(cell.content), cell.colSpan, cell.rowSpan]),
  );

/** An `a:tc` of a word. */
const tc = (text: string, attrs = "") =>
  `<a:tc ${attrs}><a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`;

describe("PPTX tables", () => {
  it.effect("round-trips merged cells, widths, alignment, a head and a foot", () =>
    Effect.gen(function* () {
      const table = new Table({
        colSpecs: [
          new ColSpec({ align: Option.none(), width: Option.some(0.5) }),
          new ColSpec({ align: RIGHT, width: Option.some(0.3) }),
          new ColSpec({ align: CENTER, width: Option.some(0.2) }),
        ],
        head: [row(cellOf("H", { colSpan: Option.some(2) }), cellOf("I"))],
        body: [
          row(
            cellOf("a", { rowSpan: Option.some(2), colSpan: Option.some(2) }),
            // what a cell has no text to show is kept all the same
            cellOf("", { align: RIGHT }),
          ),
          row(cellOf("b")),
          row(
            new TableCell({ content: [para([link([str("c")], "https://x.test/")])] }),
            cellOf("d"),
            cellOf("e"),
          ),
        ],
        foot: [row(cellOf("x"), cellOf("y"), cellOf("z"))],
      });
      const { back, codes } = yield* tableBack(table);
      expect(codes).toEqual([]);
      expect(show([...back.head, ...back.body, ...back.foot])).toEqual(
        show([...table.head, ...table.body, ...table.foot]),
      );
      expect([back.head.length, back.foot.length]).toEqual([1, 1]);
      expect(back.colSpecs.map((colSpec) => colSpec.width)).toEqual(
        table.colSpecs.map((colSpec) => colSpec.width),
      );
      expect(back.body[2]?.cells[0]).toEqual(table.body[2]?.cells[0]);
      // the last column's cells differ, so each has its own alignment
      expect(back.body[0]?.cells[1]?.align).toEqual(RIGHT);
      expect(back.body[1]?.cells[0]?.align).toEqual(CENTER);
    }),
  );

  it.effect("a table that says nothing of its columns reads back the same", () =>
    Effect.gen(function* () {
      const table = new Table({
        colSpecs: [],
        head: [],
        body: [
          row(cellOf("a"), cellOf("b"), cellOf("")),
          row(cellOf("c"), cellOf(""), cellOf("d")),
        ],
        foot: [],
      });
      expect((yield* tableBack(table)).back).toEqual(table);
    }),
  );

  it.effect("reports a caption and further rows of head", () =>
    Effect.gen(function* () {
      const { back, shapes, codes } = yield* tableBack(
        new Table({
          caption: Option.some([str("Caption")]),
          colSpecs: [],
          head: [row(cellOf("a")), row(cellOf("b"))],
          body: [row(cellOf("c"))],
          foot: [],
        }),
      );
      expect(codes).toEqual(["pptx.tableRowsFlattened", "pptx.tableCaption"]);
      expect([back.head.length, back.body.length]).toEqual([1, 2]);
      expect(shapes[0]).toEqual(textBox([para([str("Caption")])]));
    }),
  );

  it.effect("reads spans past the grid, and rows without cells or text", () =>
    Effect.gen(function* () {
      const { shapes } = yield* readSlide(
        `<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tblPr firstRow="1"/>` +
          `<a:tblGrid><a:gridCol w="0"/><a:gridCol/></a:tblGrid>` +
          `<a:tr>${tc("a", `gridSpan="9" rowSpan="9"`)}${tc("no", `hMerge="true"`)}</a:tr>` +
          `<a:tr>${tc("no", `vMerge="1"`)}<a:tc/></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
      );
      const [shape] = shapes;
      assert(shape !== undefined && Predicate.isTagged(shape, "TableShape"));
      const { table } = shape;
      expect(table.colSpecs).toEqual([]);
      expect(table.head).toEqual([
        row(cellOf("a", { colSpan: Option.some(2), rowSpan: Option.some(2) })),
      ]);
      expect(
        table.body.map((tableRow) =>
          tableRow.cells.map((cell): ReadonlyArray<Block> => cell.content),
        ),
      ).toEqual([[[]]]);
    }),
  );
});
