import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  bytes,
  CellRichText,
  collectDiagnostics,
  type Doc,
  link,
  softBreak,
  str,
  strong,
  rowEntries,
  rowsOf,
  type SheetCell,
} from "@thomasfosterau/effect-document";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Numbers from "../../src/iwork/numbers.ts";
import { ENUMS, FIELDS } from "../../src/iwork/schema.generated.ts";
import { f64 as double, fixedField, lenField, record, varintField } from "./encode.ts";
import { fixture } from "./fixture.ts";
import { characterStyle, hyperlink, listStyle, storage } from "./storage.ts";
import {
  utf8,
  reference,
  u32,
  f64,
  decimal,
  GAP,
  stored,
  tableObjects,
  merge,
  type TableSpec,
} from "./table.ts";

/** A one-sheet workbook of these tables, with `others` more objects on the sheet and `more` in the file. */
const workbook = (
  tables: ReadonlyArray<TableSpec>,
  others: ReadonlyArray<number> = [],
  { hidden = false, more = [] }: { hidden?: boolean; more?: ReadonlyArray<number> } = {},
) => {
  const ids = tables.map((_, i) => 100 * (i + 1));
  const sheet = [
    ...lenField(1, utf8("S")),
    ...[...ids, ...others].flatMap((id) => reference(2, id)),
    ...varintField(FIELDS["TN.SheetArchive"].is_hidden, hidden ? 1 : 0),
  ];
  return bytes(
    zipSync({
      "Index/Document.iwa": chunk(
        new Uint8Array([
          ...record(1, [{ type: 1, payload: reference(1, 2) }]),
          ...record(2, [{ type: 2, payload: sheet }]),
        ]),
      ),
      "Index/Tables/Tables.iwa": chunk(
        new Uint8Array([...tables.flatMap((t, i) => tableObjects(ids[i] ?? 0, t)), ...more]),
      ),
    }),
  );
};

/** A cell's value: an error's literal in brackets, a date as ISO text. */
const plain = (cell: SheetCell): string | number | boolean =>
  Predicate.isTagged(cell, "CellError")
    ? `<${cell.value}>`
    : Predicate.isTagged(cell, "CellDate")
      ? cell.value.toISOString()
      : "value" in cell
        ? cell.value
        : "";

/** Each worksheet's name, merges and `[row, column, value]` cells. */
const sheetsOf = (doc: Doc<Numbers.NumbersFeature>) =>
  doc.blocks.map((block) => {
    assert(Predicate.isTagged(block, "Worksheet"));
    return {
      name: block.name,
      merges: block.merges.map((m) => [m.fromRow, m.fromCol, m.toRow, m.toCol]),
      cells: rowsOf(block).flatMap((row) =>
        rowEntries(row).map(([col, cell]) => [row.index, col, plain(cell)] as const),
      ),
    };
  });

const read = (input: ReturnType<typeof workbook>) =>
  Effect.map(collectDiagnostics(Numbers.makeNumbersReader().read(input)), ([doc, found]) => ({
    sheets: sheetsOf(doc),
    diagnostics: found.map((d) => `${d.code}: ${d.detail}`),
  }));

layer(NodeServices.layer)((it) => {
  it.effect("reads every table of a real document", () =>
    Effect.gen(function* () {
      const { sheets, diagnostics } = yield* read(bytes(yield* fixture("test-1.numbers")));
      // the counts and values are numbers-parser's
      expect(sheets.map((s) => [s.name, s.cells.length])).toEqual([
        ["ZZZ_Sheet_1::ZZZ_Table_1", 14],
        ["ZZZ_Sheet_1::ZZZ_Table_2", 15],
        ["ZZZ_Sheet_2", 21],
      ]);
      expect(sheets[0]?.cells.slice(0, 5)).toEqual([
        [0, 1, "YYY_COL_1"],
        [0, 2, "YYY_COL_2"],
        [1, 0, "YYY_ROW_1"],
        [1, 1, "YYY_1_1"],
        [1, 2, "YYY_1_2"],
      ]);
      expect(diagnostics).toEqual([]);
    }),
  );
});

describe("Numbers cells", () => {
  it.effect("reads each type, and reports what it converts or leaves out", () =>
    Effect.gen(function* () {
      const { sheets, diagnostics } = yield* read(
        workbook(
          [
            {
              rows: [
                [stored(3, 0x8, u32(1)), stored(3, 0x8, u32(2)), stored(9, 0x10, u32(1))],
                "absent",
                [GAP, stored(6, 0x2, f64(1)), stored(6, 0x2, f64(0))],
                [stored(5, 0x4, f64(86_400.5)), stored(7, 0x2, f64(43_200)), stored(8, 0x800)],
                // a formula and a comment, an empty cell, an unknown type and an unknown version
                [
                  stored(2, 0x80201, decimal(5n, 0)),
                  stored(0, 0),
                  stored(77, 0),
                  stored(2, 0, [], 4),
                ],
              ],
            },
          ],
          [999],
        ),
      );
      expect(sheets).toEqual([
        {
          name: "S",
          merges: [],
          cells: [
            [0, 0, "one"],
            [0, 1, "two"],
            [0, 2, "a\nb"],
            [2, 1, true],
            [2, 2, false],
            [3, 0, "2001-01-02T00:00:00.500Z"],
            [3, 1, 0.5],
            [3, 2, "<#VALUE!>"],
            [4, 0, 5],
          ],
        },
      ]);
      expect(diagnostics).toEqual([
        "numbers.formulasFlattened: 1 formula(s) read as their last result",
        "numbers.durationsConverted: 1 duration(s) read as a number of days",
        "numbers.commentsSkipped: 1 cell comment(s) not read",
        "numbers.cellsSkipped: 2 cell(s) of an unknown kind left empty",
        "numbers.drawablesSkipped: 2 chart(s), image(s), shape(s) or text box(es) not read",
      ]);
    }),
  );

  it.effect("reads a decimal as the nearest double, on both paths", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<readonly [bigint, number, boolean, number]> = [
        [1n, -1, false, 0.1],
        [123_456_789_012_345n, -10, true, -12_345.6789012345],
        [9_007_199_254_740_991n, 0, false, 9_007_199_254_740_991],
        [9_007_199_254_740_993n, 0, false, 9_007_199_254_740_992],
        [12_345_678_901_234_567_890_123_456_789_012n, -30, false, 12.345678901234567],
        [5n, 20, false, 5e20],
        [1n, -30, false, 1e-30],
        [0n, 0, true, 0],
      ];
      const { sheets } = yield* read(
        workbook([{ rows: [cases.map(([c, e, n]) => stored(2, 0x1, decimal(c, e, n)))] }]),
      );
      expect(sheets[0]?.cells.map(([, , value]) => value)).toEqual(cases.map((c) => c[3]));
    }),
  );

  it.effect("scales wide offsets, and names several tables after their sheet", () =>
    Effect.gen(function* () {
      const rows = [[stored(3, 0x8, u32(1)), GAP, stored(3, 0x8, u32(2))]];
      const { sheets } = yield* read(
        workbook([
          { rows, wide: true, name: "A" },
          { rows, name: "B" },
        ]),
      );
      const cells = [
        [0, 0, "one"],
        [0, 2, "two"],
      ];
      expect(sheets).toEqual([
        { name: "S::A", merges: [], cells },
        { name: "S::B", merges: [], cells },
      ]);
    }),
  );

  it.effect("leaves a table in the old layout empty, and reports it", () =>
    Effect.gen(function* () {
      const { sheets, diagnostics } = yield* read(
        workbook([{ rows: [[stored(2, 0)]], old: true }]),
      );
      expect(sheets).toEqual([{ name: "S", merges: [], cells: [] }]);
      expect(diagnostics).toEqual([
        "numbers.tablesSkipped: 1 table(s) saved by Numbers before version 5 left empty",
      ]);
    }),
  );

  it.effect("a cell cut short fails the read, or its table when lenient", () =>
    Effect.gen(function* () {
      const input = workbook([
        { rows: [[stored(2, 0x1, [0, 0])]], name: "Cut" },
        { rows: [[stored(3, 0x8, u32(1))]], name: "Whole" },
      ]);
      const error = yield* Effect.flip(Numbers.makeNumbersReader().read(input));
      expect(error.reason).toContain("Truncated");
      const [doc, found] = yield* collectDiagnostics(
        Numbers.makeNumbersReader({ lenient: Option.some(true) }).read(input),
      );
      expect(sheetsOf(doc).map((s) => s.cells)).toEqual([[], [[0, 0, "one"]]]);
      expect(found.map((d) => d.code)).toEqual(["numbers.tableMalformed"]);
    }),
  );
});

describe("Numbers merges", () => {
  it.effect("come from the merge formulas, those outside the table left out", () =>
    Effect.gen(function* () {
      const one = stored(3, 0x8, u32(1));
      const formulas = [...merge([0, 1], [0, 1]), ...merge([2], [0, 2]), ...merge([0, 9], [0, 0])];
      const { sheets } = yield* read(
        workbook([
          {
            rows: [[one, GAP, GAP], "absent", [one]],
            model: lenField(47, lenField(2, formulas)),
          },
        ]),
      );
      expect(sheets[0]?.merges).toEqual([
        [0, 0, 1, 1],
        [2, 0, 2, 2],
      ]);
    }),
  );
});

/** The worksheets a workbook reads as. */
const worksheets = (input: ReturnType<typeof workbook>) =>
  Effect.map(Numbers.makeNumbersReader().read(input), (doc) =>
    doc.blocks.flatMap((block) => (Predicate.isTagged(block, "Worksheet") ? [block] : [])),
  );

describe("Numbers layout", () => {
  const one = stored(3, 0x8, u32(1));
  const STATE = FIELDS["TST.HiddenStateExtentArchive.RowOrColumnState"];

  it.effect("has a width for every column, the table's default where it has none", () =>
    Effect.gen(function* () {
      const [sheet] = yield* worksheets(
        workbook([
          {
            rows: [[one, one, one, one]],
            model: fixedField(FIELDS["TST.TableModelArchive"].default_column_width, 1, double(105)),
            columnLayout: {
              // the second is hidden as old versions did it, the last is past the table's edge
              headers: [
                [0, 0],
                [1, 52.5, 1],
                [2, Infinity],
                [9, 40],
              ],
              hidden: [[3, STATE.user_hidden]],
            },
          },
        ]),
      );
      expect(sheet?.columns.map((c) => [c.width, c.hidden])).toEqual([
        [Option.some(20), Option.none()],
        [Option.some(10), Option.some(true)],
        [Option.some(20), Option.none()],
        [Option.some(20), Option.some(true)],
      ]);
    }),
  );

  it.effect("keeps set heights and hidden rows, with or without cells", () =>
    Effect.gen(function* () {
      const [sheet] = yield* worksheets(
        workbook([
          {
            rows: [[one], "absent", "absent", [one], [one]],
            rowLayout: {
              headers: [
                [2, 30.1],
                [3, 24],
                [4, 0],
                [9, 40],
              ],
              hidden: [
                [1, STATE.filtered],
                [3, STATE.pivot_hidden],
                [9, STATE.user_hidden],
              ],
            },
          },
        ]),
      );
      assert(sheet !== undefined);
      expect(rowsOf(sheet).map((r) => [r.index, r.cells.length, r.height, r.hidden])).toEqual([
        [0, 1, Option.none(), Option.none()],
        [1, 0, Option.none(), Option.some(true)],
        [2, 0, Option.some(30.1), Option.none()],
        [3, 1, Option.some(24), Option.some(true)],
        [4, 1, Option.none(), Option.none()],
      ]);
    }),
  );

  it.effect("hides a hidden sheet's worksheets", () =>
    Effect.gen(function* () {
      const [sheet] = yield* worksheets(workbook([{ rows: [[one]] }], [], { hidden: true }));
      expect(sheet?.visibility).toEqual(Option.some("hidden"));
    }),
  );
});

describe("Numbers rich text", () => {
  const cell = stored(9, 0x10, u32(1));
  const LABEL = ENUMS["TSWP.ListStyleArchive.LabelType"];

  it.effect("keeps styles and links, and reports lists read without their labels", () =>
    Effect.gen(function* () {
      const input = workbook(
        [
          {
            rows: [[cell]],
            text: (id) =>
              storage(id, "go on\nsite\u2028end", {
                characters: [[3, 900], [5]],
                fields: [[6, 901], [10]],
                lists: [[0, 902]],
              }),
          },
        ],
        [],
        {
          more: [
            ...characterStyle(900, { properties: { bold: 1 } }),
            ...hyperlink(901, "https://example.com"),
            ...listStyle(902, [LABEL.kString]),
          ],
        },
      );
      const [doc, found] = yield* collectDiagnostics(Numbers.makeNumbersReader().read(input));
      const [sheet] = doc.blocks;
      assert(Predicate.isTagged(sheet, "Worksheet"));
      expect(rowsOf(sheet)[0]?.cells).toEqual([
        new CellRichText({
          runs: [
            str("go "),
            strong([str("on")]),
            softBreak(),
            link([str("site")], "https://example.com"),
            softBreak(),
            str("end"),
          ],
        }),
      ]);
      expect(found.map((d) => `${d.code}: ${d.detail}`)).toEqual([
        "numbers.richTextFlattened: 1 rich text cell(s) read without their list labels",
      ]);
    }),
  );

  it.effect("is a plain cell when nothing in it is styled", () =>
    Effect.gen(function* () {
      const { sheets, diagnostics } = yield* read(
        workbook([{ rows: [[cell]], text: (id) => storage(id, "a\nb") }]),
      );
      expect(sheets[0]?.cells).toEqual([[0, 0, "a\nb"]]);
      expect(diagnostics).toEqual([]);
    }),
  );
});
