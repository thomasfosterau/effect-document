import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { assert, describe, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  ColSpec,
  document,
  header,
  inlinesToText,
  para,
  str,
  Table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import { makeRtfReader, makeRtfWriter, Rtf } from "../../src/rtf/index.ts";

const doc = (blocks: ReadonlyArray<Block>) => trustAs<FeaturesOf<typeof Rtf>>(document(blocks));
const textPara = (content: string) => para([str(content)]);
const read = (body: string) =>
  Effect.map(makeRtfReader().read(text(`{\\rtf1 ${body}}`)), ({ blocks }) => blocks);

/** A cell as its text, with its alignment and spans; a table in it is in brackets. */
const outlineCell = ({ content, align, rowSpan, colSpan }: TableCell): string =>
  outline(content).join("/") +
  Option.match(align, { onNone: () => "", onSome: (name) => ` ${name}` }) +
  Option.match(rowSpan, { onNone: () => "", onSome: (count) => ` ${count}down` }) +
  Option.match(colSpan, { onNone: () => "", onSome: (count) => ` ${count}across` });
const outlineRows = (rows: ReadonlyArray<TableRow>) =>
  rows.map((row) => row.cells.map(outlineCell).join(" | ")).join(" ; ");
const outlineTable = ({ caption, head, body }: Table): string =>
  `[${Option.match(caption, { onNone: () => "", onSome: (content) => `${inlinesToText(content)}: ` })}` +
  `${Array.isReadonlyArrayNonEmpty(head) ? `${outlineRows(head)} = ` : ""}${outlineRows(body)}]`;
/** Blocks as short strings, to compare a whole structure at once. */
const outline = (blocks: ReadonlyArray<Block>): ReadonlyArray<string> =>
  blocks.map((block) =>
    Predicate.isTagged(block, "Table") ? outlineTable(block) : blocksToText([block]),
  );
const readOutline = (body: string) => Effect.map(read(body), outline);

/** A row of cells, its cell properties given. */
const rowOf = (definition: string, ...cells: ReadonlyArray<string>) =>
  `\\trowd${definition}\\pard\\intbl ${cells.map((cell) => `${cell}\\cell `).join("")}\\row`;
/** A row of one cell, with a row property. */
const singleRow = (word: string, cell: string) =>
  `\\trowd${word}\\cellx1000\\intbl ${cell}\\cell\\row`;

describe("RTF tables: reading", () => {
  it.effect("cells and rows become a table between the paragraphs around it", () =>
    Effect.gen(function* () {
      expect(
        yield* readOutline(
          "\\pard before\\par\\trowd\\cellx4000\\cellx8000" +
            "\\pard\\intbl a\\par two\\cell b\\cell\\row\\pard\\intbl c\\cell\\cell\\row\\pard after\\par",
        ),
      ).toEqual(["before", "[a/two | b ; c | ]", "after"]);
    }),
  );

  it.effect("cells merged across and down become spans", () =>
    Effect.gen(function* () {
      expect(
        yield* readOutline(
          rowOf("\\clmgf\\cellx1000\\clmrg\\cellx2000\\clvmgf\\cellx3000", "wide", "", "tall") +
            rowOf("\\cellx1000\\cellx2000\\clvmrg\\cellx3000", "a", "b", ""),
        ),
      ).toEqual(["[wide 2across | tall 2down ; a | b]"]);
      // a merge with nothing to join is a cell of its own
      expect(yield* readOutline(rowOf("\\clmrg\\cellx1000\\clvmrg\\cellx2000", "a", "b"))).toEqual([
        "[a | b]",
      ]);
    }),
  );

  it.effect("a cell as wide as two of another row spans them, however the edges round", () =>
    Effect.gen(function* () {
      expect(
        yield* readOutline(
          "\\trowd\\cellx1000\\cellx2000\\intbl a\\cell b\\cell\\row" +
            "\\trowd\\cellx2006\\intbl wide\\cell\\row",
        ),
      ).toEqual(["[a | b ; wide 2across]"]);
    }),
  );

  it.effect("a row that starts further in leaves its first columns blank", () =>
    Effect.gen(function* () {
      expect(
        yield* readOutline(
          "\\trowd\\cellx1000\\cellx2000\\intbl a\\cell b\\cell\\row" +
            "\\trowd\\trleft1000\\cellx2000\\intbl c\\cell\\row",
        ),
      ).toEqual(["[a | b ;  | c]"]);
    }),
  );

  it.effect("the leading header rows are the head", () =>
    Effect.gen(function* () {
      expect(
        yield* readOutline(
          singleRow("\\trhdr", "h") +
            singleRow("\\trhdr0", "a") +
            singleRow("\\trhdr", "b") +
            singleRow("", "c"),
        ),
      ).toEqual(["[h = a ; b ; c]"]);
    }),
  );

  it.effect(
    "an alignment the body's cells share is the column's, and widths are of the text's",
    () =>
      Effect.gen(function* () {
        const [found] = yield* read(
          "\\paperw10000\\margl1000\\margr1000\\trowd\\trhdr\\cellx2000\\cellx6000" +
            "\\pard\\intbl name\\cell\\qc total\\cell\\row" +
            "\\trowd\\cellx2000\\cellx6000\\pard\\intbl a\\cell\\qr 1\\cell\\row",
        );
        assert(found?._tag === "Table");
        expect(found.colSpecs).toEqual([
          new ColSpec({ width: Option.some(0.25) }),
          new ColSpec({ align: Option.some("right"), width: Option.some(0.5) }),
        ]);
        expect(outlineTable(found)).toBe("[name | total center = a | 1]");
      }),
  );

  it.effect("tables in cells, as LibreOffice writes them", () =>
    Effect.gen(function* () {
      const nested =
        "{\\*\\nesttableprops\\trowd\\cellx500\\cellx900\\nestrow}{\\nonesttables\\par}";
      const inner = "\\pard\\plain\\intbl\\itap2\\ql";
      expect(
        yield* readOutline(
          "\\trowd\\cellx1000\\cellx2000\\pard\\intbl top\\par" +
            `${inner} 1\\nestcell ${inner} 2\\nestcell${nested}` +
            `${inner} 3\\nestcell ${inner} 4\\nestcell${nested}` +
            "\\pard\\plain\\intbl under\\cell\\trowd\\cellx1000\\cellx2000\\pard\\intbl side\\cell\\row",
        ),
      ).toEqual(["[top/[1 | 2 ; 3 | 4]/under | side]"]);
    }),
  );

  it.effect("a paragraph keeps two tables apart, and one styled as a caption is the table's", () =>
    Effect.gen(function* () {
      const table = "\\trowd\\cellx1000\\pard\\intbl a\\cell\\row";
      expect(yield* readOutline(`${table}\\pard\\par${table}`)).toEqual(["[a]", "[a]"]);
      expect(yield* readOutline(`${table}${table}`)).toEqual(["[a ; a]"]);
      const styles = "{\\stylesheet{\\s0 Normal;}{\\s5 Caption;}}";
      expect(yield* readOutline(`${styles}\\pard\\s5 Table 1\\par${table}`)).toEqual([
        "[Table 1: a]",
      ]);
      // a figure's caption is a paragraph
      expect(yield* readOutline(`${styles}\\pard\\s5 Figure 1\\par\\pard b\\par${table}`)).toEqual([
        "Figure 1",
        "b",
        "[a]",
      ]);
    }),
  );
});

describe("RTF tables: malformed", () => {
  it.effect.each([
    {
      why: "no row definition or \\intbl",
      body: "a\\cell b\\cell\\row c\\cell\\row d\\par",
      is: ["[a | b ; c]", "d"],
    },
    { why: "text after the last cell mark", body: "\\intbl a\\cell b\\row", is: ["[a | b]"] },
    {
      why: "a last row without its \\row",
      body: "\\intbl a\\cell\\row b\\cell c",
      is: ["[a ; b | c]"],
    },
    { why: "a cell that never ends", body: "\\intbl a\\par b", is: ["a", "b"] },
    { why: "a row mark with no cells", body: "a\\row b\\par", is: ["a", "b"] },
    {
      why: "fewer edges than cells",
      body: "\\trowd\\cellx1000\\intbl a\\cell b\\cell\\row",
      is: ["[a | b]"],
    },
    {
      why: "edges that go backwards",
      body: "\\trowd\\cellx2000\\cellx1000\\intbl a\\cell b\\cell\\row",
      is: ["[a | b]"],
    },
    {
      why: "a table in a header",
      body: "{\\header\\trowd\\pard\\intbl x\\cell\\row}a\\par",
      is: ["a"],
    },
    {
      why: "a table in a footnote in a cell",
      body: "\\intbl a{\\footnote\\pard x\\cell\\row}\\cell\\row",
      is: ["[a]"],
    },
    {
      why: "nested rows without the outer cell's end",
      body: "\\intbl\\itap2 a\\nestcell{\\*\\nesttableprops\\nestrow}",
      is: ["[a]"],
    },
  ])("$why", ({ body, is }) =>
    Effect.gen(function* () {
      expect(yield* readOutline(body)).toEqual(is);
    }),
  );

  it.effect("tables nested past the limit fail, and levels with no cells don't count", () =>
    Effect.gen(function* () {
      expect(yield* readOutline("\\intbl\\itap2000000000 a\\nestcell\\nestrow")).toEqual(["[a]"]);
      const levels = Array.range(2, 128).toReversed();
      const deep = levels.map((depth) => `\\itap${depth} a\\nestcell\\nestrow`).join("");
      expect((yield* Effect.flip(read(deep))).code).toEqual(Option.some("LimitExceeded"));
    }),
  );
});

const cell = (content: ReadonlyArray<Block>, options: Partial<TableCell> = {}) =>
  new TableCell({ ...options, content });

const textRow = (content: string) => new TableRow({ cells: [cell([textPara(content)])] });

describe("RTF tables: writing", () => {
  it.effect("spans, head, alignment, widths, caption and tables in cells read back", () =>
    Effect.gen(function* () {
      const inner = new Table({
        colSpecs: [],
        head: [],
        body: [new TableRow({ cells: [cell([textPara("i")]), cell([textPara("j")])] })],
        foot: [],
      });
      const input = [
        new Table({
          caption: Option.some([str("Spending")]),
          colSpecs: [
            new ColSpec({ width: Option.some(0.5) }),
            new ColSpec({ align: Option.some("right"), width: Option.some(0.25) }),
            new ColSpec({ align: Option.some("center"), width: Option.some(0.125) }),
          ],
          head: [
            new TableRow({
              cells: [cell([textPara("h")]), cell([textPara("wide")], { colSpan: Option.some(2) })],
            }),
            new TableRow({
              cells: [
                cell([textPara("h")]),
                cell([textPara("left")], { align: Option.some("left") }),
                cell([textPara("centre")]),
              ],
            }),
          ],
          body: [
            new TableRow({
              cells: [
                cell([textPara("tall"), inner], { rowSpan: Option.some(2) }),
                cell([textPara("1")]),
                cell([textPara("2")]),
              ],
            }),
            new TableRow({ cells: [cell([]), cell([header(2, [str("3")])])] }),
            new TableRow({
              cells: [cell([textPara("x")]), cell([textPara("4")]), cell([textPara("5")])],
            }),
          ],
          foot: [],
        }),
        // next to the first, so something has to keep them apart
        inner,
        textPara("after"),
      ];
      const out = yield* makeRtfWriter().write(doc(input));
      const back = yield* makeRtfReader().read(out);
      expect(back.blocks).toEqual(input);
      expect(Rtf.is(back)).toBe(true);
    }),
  );

  it.effect("a foot is written as body rows, and reported", () =>
    Effect.gen(function* () {
      const [out, found] = yield* collectDiagnostics(
        makeRtfWriter().write(
          doc([
            new Table({ colSpecs: [], head: [], body: [textRow("a")], foot: [textRow("sum")] }),
          ]),
        ),
      );
      expect(found).toMatchObject([{ code: "rtf.tableFoot", severity: "converted" }]);
      expect(outline((yield* makeRtfReader().read(text(contentToText(out)))).blocks)).toEqual([
        "[a ; sum]",
      ]);
    }),
  );
});
