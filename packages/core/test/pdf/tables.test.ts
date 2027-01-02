/** Tables: written as tagged rows over as many pages as they need, and read back from the tags. */

import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  bulletList,
  ColSpec,
  document,
  header,
  para,
  str,
  Table,
  table,
  TableCell,
  TableRow,
  tableText,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { type PdfFeature, makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import { PdfFile } from "../../src/pdf/cos/index.ts";
import { readPages } from "../../src/pdf/reader.ts";

const write = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    const content = yield* makePdfWriter().write(trustAs<PdfFeature>(document(blocks)));
    assert(Predicate.isTagged(content, "Bytes"));

    return content.bytes;
  });

const roundTrip = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    return (yield* makePdfReader().read(bytes(yield* write(blocks)))).blocks;
  });

const tableIn = (blocks: ReadonlyArray<Block>): Table =>
  Option.getOrElse(
    Array.findFirst(blocks, (block) => Predicate.isTagged(block, "Table")),
    () => assert.fail("no table"),
  );

const paragraph = (text: string) => para([str(text)]);
/** A table of paragraphs. */
const textTable = (rows: ReadonlyArray<ReadonlyArray<string>>, headers?: ReadonlyArray<string>) =>
  table({
    headers: Option.fromUndefinedOr(headers),
    rows: rows.map((cells) => cells.map((text) => [paragraph(text)])),
  });
const long = (word: string) => Array.makeBy(900, () => word).join(" ");
const cell = (text: string, fields: Partial<TableCell> = {}) =>
  new TableCell({ ...fields, content: text === "" ? [] : [paragraph(text)] });
const row = (...cells: ReadonlyArray<TableCell | string>) =>
  new TableRow({ cells: cells.map((one) => (Predicate.isString(one) ? cell(one) : one)) });
const some = Option.some;

describe("tables", () => {
  it.effect("keep their head, foot, caption, merged cells and alignments", () =>
    Effect.gen(function* () {
      const original = new Table({
        caption: some([str("Sales by region")]),
        colSpecs: [new ColSpec({}), new ColSpec({ align: some("right") })],
        head: [
          row(cell("Region", { rowSpan: some(2) }), cell("Year", { colSpan: some(2) })),
          row("2025", "2026"),
        ],
        body: [
          row("North", "1", cell("2", { align: some("center") })),
          row("South", cell("3", { align: some("left") }), ""),
        ],
        foot: [row("All", "4", "2")],
      });
      const back = tableIn(yield* roundTrip([paragraph("Before."), original, paragraph("After.")]));
      expect(back.caption.pipe(Option.map((inlines) => blocksToText([para(inlines)])))).toEqual(
        some("Sales by region"),
      );
      expect(tableText(back)).toEqual(tableText(original));
      expect([back.head.length, back.body.length, back.foot.length]).toEqual([2, 2, 1]);
      expect(back.head[0]?.cells.map((one) => [one.rowSpan, one.colSpan])).toEqual([
        [some(2), Option.none()],
        [Option.none(), some(2)],
      ]);
      // the second column's alignment isn't all its cells', so it is each one's
      expect(
        back.body.map(({ cells }) => cells.map(({ align }) => Option.getOrNull(align))),
      ).toEqual([
        [null, "right", "center"],
        [null, null, null],
      ]);
    }),
  );

  it.effect("give a column the alignment that all its cells have", () =>
    Effect.gen(function* () {
      const back = tableIn(
        yield* roundTrip([
          new Table({
            caption: Option.none(),
            colSpecs: [new ColSpec({}), new ColSpec({ align: some("right") })],
            head: [row("Item", cell("Price", { align: some("left") }))],
            body: [row("Tea", "3"), row("Cake", "12")],
            foot: [],
          }),
        ]),
      );
      expect(back.colSpecs.map(({ align }) => Option.getOrNull(align))).toEqual([null, "right"]);
      expect(back.head[0]?.cells.map(({ align }) => Option.getOrNull(align))).toEqual([
        null,
        "left",
      ]);
      expect(back.body.every(({ cells }) => cells.every(({ align }) => Option.isNone(align)))).toBe(
        true,
      );
    }),
  );

  it.effect("keep lists, headings and other tables in their cells", () =>
    Effect.gen(function* () {
      const inner = textTable([["a", "b"]]);
      const back = tableIn(
        yield* roundTrip([
          new Table({
            caption: Option.none(),
            colSpecs: [],
            head: [],
            body: [
              new TableRow({
                cells: [
                  new TableCell({
                    content: [
                      header(2, [str("H")]),
                      bulletList([[paragraph("x")], [paragraph("y")]]),
                    ],
                  }),
                  new TableCell({ content: [paragraph("outer"), inner] }),
                ],
              }),
            ],
            foot: [],
          }),
        ]),
      );
      const contents = back.body[0]?.cells.map(({ content }) => content) ?? [];
      expect(contents.map((content) => content.map(({ _tag }) => _tag))).toEqual([
        ["Header", "BulletList"],
        ["Para", "Table"],
      ]);
      expect(tableText(tableIn(contents[1] ?? []))).toEqual([["a", "b"]]);
    }),
  );

  it.effect("go on over pages, with the head shown on each and read once", () =>
    Effect.gen(function* () {
      const rows = Array.makeBy(120, (index) => [`row ${index}`, `value ${index}`]);
      const original = textTable(rows, ["Name", "Value"]);
      const data = yield* write([original]);
      const back = tableIn((yield* makePdfReader().read(bytes(data))).blocks);
      expect(tableText(back)).toEqual([["Name", "Value"], ...rows]);
      const pages = readPages(PdfFile.open(data));
      expect(pages.length).toBeGreaterThan(2);
      pages.forEach(({ glyphs }) => {
        expect(glyphs.map(({ text }) => text).join("")).toContain("NameValue");
      });
    }),
  );

  it.effect("break a row that no page has room for, each cell on its own", () =>
    Effect.gen(function* () {
      const back = tableIn(
        yield* roundTrip([
          textTable([
            [long("left"), long("right")],
            ["c", "d"],
          ]),
        ]),
      );
      expect(tableText(back)).toEqual([
        [long("left"), long("right")],
        ["c", "d"],
      ]);
    }),
  );

  it.effect("stay within the page however many columns they have", () =>
    Effect.gen(function* () {
      const cells = Array.makeBy(40, (index) => `column${index}`);
      const data = yield* write([textTable([cells]), paragraph("After.")]);
      const [page] = readPages(PdfFile.open(data));
      assert(page !== undefined);
      expect(page.glyphs.every((glyph) => glyph.x < 540)).toBe(true);
      const back = (yield* makePdfReader().read(bytes(data))).blocks;
      expect(tableText(tableIn(back))[0]?.length).toBe(40);
    }),
  );
});
