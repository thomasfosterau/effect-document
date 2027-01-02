import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  Attributes,
  type Block,
  Border,
  Borders,
  blocksToText,
  FontProps,
  ColSpec,
  document,
  inlinesToText,
  para,
  str,
  strong,
  Style,
  Table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { type Docx, makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";

const write = (blocks: ReadonlyArray<Block>) =>
  makeDocxWriter().write(trustAs<FeaturesOf<typeof Docx>>(document(blocks)));
const roundtrip = (blocks: ReadonlyArray<Block>) =>
  Effect.flatMap(write(blocks), (content) => makeDocxReader().read(content));

const writer = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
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
        "word/styles.xml": strToU8(`<w:styles ${writer}>${styles}</w:styles>`),
        "word/document.xml": strToU8(`<w:document ${writer}><w:body>${body}</w:body></w:document>`),
      }),
    ),
  );
const predicate = (text: string, pPr = "") =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const captioned = (text: string, style = "Caption") =>
  predicate(text, `<w:pStyle w:val="${style}"/>`);
const picture = "<w:p><w:r><w:drawing/></w:r></w:p>";
const tc = (text: string, tcPr = "", pPr = "") =>
  `<w:tc><w:tcPr>${tcPr}</w:tcPr>${predicate(text, pPr)}</w:tc>`;
const tr = (cells: string, trPr = "") => `<w:tr><w:trPr>${trPr}</w:trPr>${cells}</w:tr>`;
const tbl = (rows: string, props = "") => `<w:tbl><w:tblPr>${props}</w:tblPr>${rows}</w:tbl>`;

/** The borders of a plain grid, which a table's cells say nothing of. */
const lines = (sides: ReadonlyArray<string>, size = 4) =>
  `<w:tblBorders>${sides.map((side) => `<w:${side} w:val="single" w:sz="${size}"/>`).join("")}</w:tblBorders>`;
const GRID = lines(["top", "left", "bottom", "right", "insideH", "insideV"]);

const tablesOf = (blocks: ReadonlyArray<Block>) =>
  blocks.filter((block): block is Table => Predicate.isTagged(block, "Table"));
/** Each cell as `text`, `text rRxC` when merged. */
const shape = (table: Table) =>
  [...table.head, ...table.body, ...table.foot].map((row) =>
    row.cells.map((cell) => {
      const [rows, cols] = [cell.rowSpan, cell.colSpan].map((option) =>
        Option.getOrElse(option, () => 1),
      );
      return `${blocksToText(cell.content)}${rows === 1 && cols === 1 ? "" : ` ${rows}x${cols}`}`;
    }),
  );
const captionsOf = (blocks: ReadonlyArray<Block>) =>
  tablesOf(blocks).map((table) =>
    Option.getOrElse(Option.map(table.caption, inlinesToText), () => ""),
  );

const cellOf = (
  text: string,
  rest: { rowSpan?: number; colSpan?: number; align?: "left" | "right" | "center" } = {},
) =>
  new TableCell({
    content: [para([str(text)])],
    rowSpan: Option.fromUndefinedOr(rest.rowSpan),
    colSpan: Option.fromUndefinedOr(rest.colSpan),
    align: Option.fromUndefinedOr(rest.align),
  });
const tableOf = (rows: ReadonlyArray<ReadonlyArray<TableCell>>, rest: Partial<Table> = {}) =>
  new Table({
    colSpecs: [],
    head: [],
    body: rows.map((cells) => new TableRow({ cells })),
    foot: [],
    ...rest,
  });

const styled = (style: Style) =>
  new TableCell({
    attr: Option.some(Attributes.make({ style: Option.some(style) })),
    content: [para([str("x")])],
  });

const line = (side: Partial<Border>) =>
  Option.some(Border.make({ line: "solid", width: Option.some(0.5), ...side }));

describe("DOCX tables", () => {
  it.effect("merged cells, widths, alignment and the caption round-trip", () =>
    Effect.gen(function* () {
      const written = tableOf(
        [
          [cellOf("a", { rowSpan: 2, colSpan: 2 }), cellOf("b")],
          [cellOf("c", { align: "left" })],
          [cellOf("d"), cellOf("e", { align: "center" }), cellOf("f")],
        ],
        {
          caption: Option.some([str("Sales "), strong([str("2026")])]),
          colSpecs: [
            new ColSpec({ width: Option.some(0.25) }),
            new ColSpec({ width: Option.some(0.125) }),
            new ColSpec({ width: Option.some(0.5), align: Option.some("right") }),
          ],
        },
      );
      const [read] = tablesOf((yield* roundtrip([written])).blocks);
      assert(read !== undefined);
      expect(shape(read)).toEqual([["a 2x2", "b"], ["c"], ["d", "e", "f"]]);
      expect(read.caption).toEqual(written.caption);
      expect(read.colSpecs.map((colSpec) => colSpec.width)).toEqual(
        written.colSpecs.map((colSpec) => colSpec.width),
      );
      expect(read.body.map((row) => row.cells.map((cell) => Option.getOrNull(cell.align)))).toEqual(
        [
          [null, "right"],
          ["left"],
          // the only cell of its column: the column's alignment
          [null, null, "right"],
        ],
      );
    }),
  );

  it.effect("a column's alignment is the one its body's cells share", () =>
    Effect.gen(function* () {
      const written = tableOf(
        [
          [cellOf("1"), cellOf("x")],
          [cellOf("2"), cellOf("y")],
        ],
        {
          head: [new TableRow({ cells: [cellOf("h", { align: "center" }), cellOf("i")] })],
          colSpecs: [new ColSpec({ align: Option.some("right") }), new ColSpec({})],
        },
      );
      const [read] = tablesOf((yield* roundtrip([written])).blocks);
      assert(read !== undefined);
      expect(read.colSpecs).toEqual(written.colSpecs);
      expect(read.head).toEqual(written.head);
      expect(read.body).toEqual(written.body);
    }),
  );

  it.effect("a merged cell past the end of a shorter row keeps its column", () =>
    Effect.gen(function* () {
      const written = tableOf([
        [cellOf("a"), cellOf("b"), cellOf("c", { rowSpan: 2 })],
        [cellOf("d")],
        [],
      ]);
      const [read] = tablesOf((yield* roundtrip([written])).blocks);
      assert(read !== undefined);
      expect(shape(read)).toEqual([["a", "b", "c 2x1"], ["d", ""], [""]]);
    }),
  );

  it.effect("a table at a cell's end has a paragraph after it, which is not read back", () =>
    Effect.gen(function* () {
      const outer = tableOf([
        [new TableCell({ content: [para([str("in")]), tableOf([[cellOf("nested")]])] })],
      ]);
      const out = yield* write([outer]);
      assert(Predicate.isTagged(out, "Bytes"));
      const xml = strFromU8(unzipSync(out.bytes)["word/document.xml"] ?? new Uint8Array());
      expect(xml).toContain("</w:tbl><w:p></w:p></w:tc>");
      expect((yield* roundtrip([outer])).blocks).toEqual([outer]);
    }),
  );

  it.effect("a vertical merge with nothing of its width above it is a cell of its own", () =>
    Effect.gen(function* () {
      const more = "<w:vMerge/>";
      const start = `<w:vMerge w:val="restart"/>`;
      const { blocks } = yield* readBody(
        tbl(
          tr(tc("a", more) + tc("b", `<w:gridSpan w:val="2"/>${start}`)) +
            tr(tc("", more) + tc("c", more) + tc("d")) +
            tr(tc("e") + tc("f", start)) +
            tr(tc("g", start) + tc("", more)),
        ),
      );
      expect(tablesOf(blocks).map(shape)).toEqual([
        [["a 2x1", "b 1x2"], ["c", "d"], ["e", "f 2x1"], ["g"]],
      ]);
    }),
  );

  it.effect(
    "columns a row skips are an empty cell, and only leading header rows are the head",
    () =>
      Effect.gen(function* () {
        const heads = "<w:tblHeader/>";
        const { blocks } = yield* readBody(
          tbl(
            tr(tc("a") + tc("b") + tc("c"), heads) +
              tr(tc("d"), `<w:gridBefore w:val="2"/>`) +
              tr(tc("e"), heads),
          ) + tbl(tr(tc("f"), `<w:tblHeader w:val="0"/>`)),
        );
        const [first, second] = tablesOf(blocks);
        assert(first !== undefined && second !== undefined);
        expect(shape(first)).toEqual([["a", "b", "c"], [" 1x2", "d"], ["e"]]);
        expect([first.head.length, second.head.length]).toEqual([1, 0]);
      }),
  );

  it.effect(
    "widths are of the page's text, and only of columns a cell or a fixed layout sizes",
    () =>
      Effect.gen(function* () {
        const grid = `<w:tblGrid><w:gridCol w:w="2500"/><w:gridCol w:w="5000"/></w:tblGrid>`;
        const page = `<w:sectPr><w:pgSz w:w="12000"/><w:pgMar w:left="1000" w:right="1000"/></w:sectPr>`;
        const row = (width: string) =>
          grid + tr(tc("a", width) + tc("b", `<w:tcW w:type="auto"/>`));
        const { blocks } = yield* readBody(
          tbl(row(`<w:tcW w:w="9" w:type="dxa"/>`)) +
            tbl(row(""), `<w:tblLayout w:type="fixed"/>`) +
            tbl(row("")) +
            page,
        );
        expect(
          tablesOf(blocks).map((table) =>
            table.colSpecs.map((colSpec) => Option.getOrNull(colSpec.width)),
          ),
        ).toEqual([[0.25, null], [0.25, 0.5], []]);
      }),
  );

  it.effect("a caption goes to the table it is next to, and not to one a picture has", () =>
    Effect.gen(function* () {
      const one = tbl(tr(tc("x")));
      const { blocks } = yield* readBody(
        captioned("Above") +
          one +
          predicate("text") +
          one +
          captioned("Below") +
          predicate("text") +
          picture +
          captioned("Of the picture") +
          one +
          captioned("Of the next") +
          one,
      );
      expect(captionsOf(blocks)).toEqual(["Above", "Below", "", "Of the next"]);
      expect(blocks.filter((block) => blocksToText([block]) === "Of the picture")).toHaveLength(1);
    }),
  );

  it.effect("a caption style is known by its name, and a table's title is its last resort", () =>
    Effect.gen(function* () {
      const titled = tbl(tr(tc("x")), `<w:tblCaption w:val="Title"/>`);
      const { blocks } = yield* readBody(
        captioned("Tabelle 1", "Beschriftung") + titled + predicate("text") + titled,
        `<w:style w:type="paragraph" w:styleId="Beschriftung"><w:name w:val="caption"/></w:style>`,
      );
      expect(captionsOf(blocks)).toEqual(["Tabelle 1", "Title"]);
    }),
  );

  it.effect("a cell's shading, borders, vertical alignment and wrapping round-trip", () =>
    Effect.gen(function* () {
      const look = Style.make({
        background: Option.some("#FFEE00"),
        verticalAlign: Option.some("middle"),
        wrap: Option.some(false),
        borders: Option.some(
          Borders.make({
            top: line({ line: "dash-dot", width: Option.some(2.25) }),
            // none, where one left out is the table's own
            right: line({ width: Option.some(0) }),
            left: line({ line: "double", color: Option.some("#102030") }),
          }),
        ),
      });
      const [read] = tablesOf((yield* roundtrip([tableOf([[styled(look), cellOf("y")]])])).blocks);
      expect(
        read?.body[0]?.cells.map((cell) => Option.flatMap(cell.attr, (attr) => attr.style)),
      ).toEqual([Option.some(look), Option.none()]);
    }),
  );

  it.effect(
    "reads a solid pattern's colour, strict names, and no automatic or theme-only fill",
    () =>
      Effect.gen(function* () {
        const { blocks } = yield* readBody(
          tbl(
            tr(
              tc("a", `<w:shd w:val="solid" w:color="00ff00" w:fill="auto"/>`) +
                tc(
                  "b",
                  `<w:tcBorders><w:start w:val="wave" w:sz="6" w:color="auto"/></w:tcBorders>`,
                ) +
                tc("c", `<w:shd w:val="clear" w:fill="auto"/><w:noWrap w:val="0"/><w:tcBorders/>`),
            ),
            GRID,
          ),
        );
        const [table] = tablesOf(blocks);
        expect(
          table?.body[0]?.cells.map((cell) => Option.flatMap(cell.attr, (attr) => attr.style)),
        ).toEqual([
          Option.some(Style.make({ background: Option.some("#00FF00") })),
          Option.some(
            Style.make({
              borders: Option.some(
                Borders.make({
                  left: Option.some(Border.make({ line: "solid", width: Option.some(0.75) })),
                }),
              ),
            }),
          ),
          Option.none(),
        ]);
      }),
  );

  it.effect("reports a foot, and the parts of a style Word's cells have no place for", () =>
    Effect.gen(function* () {
      const font = Style.make({
        font: Option.some(FontProps.make({ family: Option.some("Arial") })),
        align: Option.some("right"),
      });
      const written = tableOf([[styled(font)]], {
        foot: [new TableRow({ cells: [cellOf("total")] })],
      });
      const [content, notes] = yield* collectDiagnostics(write([written]));
      expect(notes.map((note) => [note.code, note.severity])).toEqual([
        ["docx.tableFoot", "converted"],
        ["docx.cellStyleSkipped", "dropped-formatting"],
      ]);
      const [table] = tablesOf((yield* makeDocxReader().read(content)).blocks);
      expect(table?.body.flatMap((row) => row.cells.map((cell) => cell.align))).toEqual([
        Option.some("right"),
        Option.none(),
      ]);
    }),
  );
});
