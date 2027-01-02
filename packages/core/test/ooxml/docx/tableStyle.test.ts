import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  type Block,
  type Border,
  type Document,
  document,
  para,
  str,
  table,
  type TableCell,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { type Docx, makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";

const text = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const readBody = (body: string, styles = "") =>
  makeDocxReader().read(
    bytes(
      zipSync({
        "_rels/.rels": strToU8(
          `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
        ),
        "word/_rels/document.xml.rels": strToU8(
          `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
        ),
        "word/styles.xml": strToU8(`<w:styles ${text}>${styles}</w:styles>`),
        "word/document.xml": strToU8(`<w:document ${text}><w:body>${body}</w:body></w:document>`),
      }),
    ),
  );

const line = (side: string, size = 8) => `<w:${side} w:val="single" w:sz="${size}"/>`;
const SIDES = ["top", "left", "bottom", "right", "insideH", "insideV"];
const grid = (size = 4) =>
  `<w:tblBorders>${SIDES.map((side) => line(side, size)).join("")}</w:tblBorders>`;
const fill = (rgb: string) => `<w:tcPr><w:shd w:val="clear" w:fill="${rgb}"/></w:tcPr>`;
const part = (type: string, inner: string) =>
  `<w:tblStylePr w:type="${type}">${inner}</w:tblStylePr>`;
const style = (id: string, inner: string, attrs = "") =>
  `<w:style w:type="table" w:styleId="${id}" ${attrs}>${inner}</w:style>`;
/** A table of `rows` by `columns` cells, with the properties `props`; `cell` is one cell's own. */
const tbl = (rows: number, columns: number, props: string, cell = "") =>
  `<w:tbl><w:tblPr>${props}</w:tblPr>` +
  `<w:tr><w:tc><w:tcPr>${cell}</w:tcPr><w:p/></w:tc>${"<w:tc><w:p/></w:tc>".repeat(columns - 1)}</w:tr>` +
  `<w:tr>${"<w:tc><w:p/></w:tc>".repeat(columns)}</w:tr>`.repeat(rows - 1) +
  `</w:tbl>`;
const styled = (id: string, look: string) =>
  `<w:tblStyle w:val="${id}"/><w:tblLook w:val="${look}"/>`;

const widthOf = (border: Option.Option<Border>) =>
  Option.match(border, {
    onNone: () => "-",
    onSome: ({ width }) => String(Option.getOrElse(width, () => "?")),
  });
/** A cell's look: the widths of its borders clockwise from the top (`-` for a grid's line), and its fill. */
const lookOf = (cell: TableCell): string =>
  Option.match(
    Option.flatMap(cell.attr, (attr) => attr.style),
    {
      onNone: () => "",
      onSome: ({ borders, background }) =>
        [
          ...Option.toArray(borders).map((border) =>
            [border.top, border.right, border.bottom, border.left].map(widthOf).join(" "),
          ),
          ...Option.toArray(background),
        ].join(" "),
    },
  );
const looksOf = ({ blocks }: Document): ReadonlyArray<ReadonlyArray<string>> => {
  const [first] = blocks;
  assert(first !== undefined && Predicate.isTagged(first, "Table"));
  return [...first.head, ...first.body].map((row) => row.cells.map(lookOf));
};
const rewrite = (doc: Document) =>
  Effect.flatMap(makeDocxWriter().write(trustAs<FeaturesOf<typeof Docx>>(doc)), (content) =>
    makeDocxReader().read(content),
  );

const BANDED = style(
  "Banded",
  `<w:tblPr><w:tblStyleRowBandSize w:val="1"/></w:tblPr>` +
    ["firstRow", "lastRow", "firstCol", "lastCol", "nwCell"]
      .map((type, index) => part(type, fill(`00000${index + 1}`)))
      .join("") +
    part("band1Horz", fill("0000AA")) +
    part("band2Horz", fill("0000BB")) +
    part("band1Vert", fill("0000CC")),
);

describe("DOCX table styles", () => {
  it.effect.each([
    {
      name: "a plain grid says nothing",
      props: grid(),
      expected: [
        ["", ""],
        ["", ""],
      ],
    },
    {
      name: "a table without lines has none",
      props: "",
      expected: [
        ["0 0 0 0", "0 0 0 0"],
        ["0 0 0 0", "0 0 0 0"],
      ],
    },
    {
      name: "the outer borders are those of the cells at the edges",
      props: `<w:tblBorders>${["top", "left", "bottom", "right"].map((side) => line(side)).join("")}</w:tblBorders>`,
      expected: [
        ["1 0 0 1", "1 1 0 0"],
        ["0 0 1 1", "0 1 1 0"],
      ],
    },
    {
      name: "the table's borders come before its style's",
      props: `<w:tblStyle w:val="Heavy"/><w:tblBorders>${line("top", 4)}</w:tblBorders>`,
      expected: [
        ["- 3 3 3", "- 3 3 3"],
        ["3 3 3 3", "3 3 3 3"],
      ],
    },
    {
      name: "a style has what the one it is based on has",
      props: `<w:tblStyle w:val="Based"/>`,
      expected: [
        ["3 3 3 3 #ABCDEF", "3 3 3 3 #ABCDEF"],
        ["3 3 3 3 #ABCDEF", "3 3 3 3 #ABCDEF"],
      ],
    },
  ])("$name", ({ props, expected }) =>
    Effect.gen(function* () {
      // the last two are based on each other, which must end
      const styles =
        style("Heavy", `<w:tblPr>${grid(24)}</w:tblPr>`) +
        style("Thick", `<w:basedOn w:val="Based"/><w:tblPr>${grid(24)}</w:tblPr>`) +
        style("Based", `<w:basedOn w:val="Thick"/>${fill("ABCDEF")}`);
      const doc = yield* readBody(tbl(2, 2, props), styles);
      expect(looksOf(doc)).toEqual(expected);
      expect(looksOf(yield* rewrite(doc))).toEqual(expected);
    }),
  );

  it.effect("uses the document's default table style", () =>
    Effect.gen(function* () {
      const doc = yield* readBody(
        tbl(1, 1, ""),
        style("Usual", `<w:tblPr>${grid()}</w:tblPr>`, `w:default="1"`),
      );
      expect(looksOf(doc)).toEqual([[""]]);
    }),
  );

  it.effect("a cell's own look comes before its table's, side by side", () =>
    Effect.gen(function* () {
      const own = `<w:tcBorders>${line("top", 16)}</w:tcBorders><w:shd w:val="clear" w:fill="auto"/>`;
      const doc = yield* readBody(tbl(1, 2, styled("Banded", "0000") + grid(), own), BANDED);
      expect(looksOf(doc)).toEqual([["2 - - -", "#0000AA"]]);
    }),
  );

  it.effect.each([
    {
      name: "bands of rows after the first",
      look: "0420",
      expected: ["111", "AAA", "BBB", "AAA"],
    },
    {
      name: "columns before rows, and a corner before both",
      look: "07E0",
      expected: ["514", "3.4", "3.4", "324"],
    },
    { name: "bands of columns", look: "0200", expected: ["C.C", "C.C", "C.C", "C.C"] },
  ])("$name", ({ look, expected }) =>
    Effect.gen(function* () {
      const doc = yield* readBody(tbl(4, 3, styled("Banded", look) + grid()), BANDED);
      expect(looksOf(doc).map((row) => row.map((cell) => cell.slice(-1) || ".").join(""))).toEqual(
        expected,
      );
    }),
  );

  it.effect("a part's borders are around the part, not each of its cells", () =>
    Effect.gen(function* () {
      const around = `<w:tcPr><w:tcBorders>${["top", "left", "bottom", "right"].map((side) => line(side)).join("")}</w:tcBorders></w:tcPr>`;
      const doc = yield* readBody(
        tbl(2, 3, `<w:tblStyle w:val="Head"/><w:tblLook w:firstRow="1" w:noHBand="true"/>`),
        style("Head", part("firstRow", around)),
      );
      expect(looksOf(doc)).toEqual([
        ["1 0 1 1", "1 0 1 0", "1 1 1 0"],
        ["0 0 0 0", "0 0 0 0", "0 0 0 0"],
      ]);
    }),
  );
});

const tags = (blocks: ReadonlyArray<Block>) => blocks.map((block) => block._tag);

describe("DOCX tables in a row", () => {
  const one = table({ rows: [[[para([str("x")])]]] });

  it.effect("are written with a paragraph between them, which is not read back", () =>
    Effect.gen(function* () {
      const nested = table({ rows: [[[one, one]]] });
      const content = yield* makeDocxWriter().write(
        trustAs<FeaturesOf<typeof Docx>>(document([one, one, nested])),
      );
      assert(Predicate.isTagged(content, "Bytes"));
      const xml = strFromU8(unzipSync(content.bytes)["word/document.xml"] ?? new Uint8Array());
      expect(xml).not.toContain("</w:tbl><w:tbl>");
      const { blocks } = yield* makeDocxReader().read(content);
      expect(tags(blocks)).toEqual(["Table", "Table", "Table"]);
      const last = blocks[2];
      assert(last !== undefined && Predicate.isTagged(last, "Table"));
      expect(tags(last.body[0]?.cells[0]?.content ?? [])).toEqual(["Table", "Table"]);
    }),
  );

  it.effect.each([
    { name: "text", between: [para([str("and")])] },
    { name: "a blank line", between: [para([])] },
    { name: "two blank lines", between: [para([]), para([])] },
  ])("keep $name between them", ({ between }) =>
    Effect.gen(function* () {
      const { blocks } = yield* rewrite(document([one, ...between, one]));
      expect(tags(blocks)).toEqual(["Table", ...between.map(() => "Para"), "Table"]);
    }),
  );
});
