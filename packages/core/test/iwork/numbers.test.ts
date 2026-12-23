import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  bytes,
  collectDiagnostics,
  type Doc,
  rowEntries,
  rowsOf,
  type SheetCell,
} from "@thomasfosterau/effect-document";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Numbers from "../../src/iwork/numbers.ts";
import { ENUMS } from "../../src/iwork/schema.generated.ts";
import { lenField, record, varintField } from "./encode.ts";
import { fixture } from "./fixture.ts";

const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s));
const reference = (field: number, id: number) => lenField(field, varintField(1, id));

/** Little-endian bytes written by a `DataView` setter. */
const le = (size: number, write: (view: DataView) => void): number[] => {
  const view = new DataView(new ArrayBuffer(size));
  write(view);
  return Array.from(new Uint8Array(view.buffer));
};
const u32 = (n: number) => le(4, (v) => v.setUint32(0, n, true));
const f64 = (n: number) => le(8, (v) => v.setFloat64(0, n, true));

/** A decimal128: `coefficient` × 10^`exponent`. */
const decimal = (coefficient: bigint, exponent: number, negative = false) =>
  le(16, (v) => {
    const high =
      (coefficient >> 64n) | (BigInt(exponent + 0x1820) << 49n) | (negative ? 1n << 63n : 0n);
    v.setBigUint64(0, BigInt.asUintN(64, coefficient), true);
    v.setBigUint64(8, high, true);
  });

/** A stored cell: version 5, its type, its flags, and the fields the flags announce. */
const stored = (type: number, flags: number, fields: ReadonlyArray<number> = [], version = 5) => [
  version,
  type,
  ...Array.from({ length: 6 }, () => 0),
  ...u32(flags),
  ...fields,
];

/** A position without a stored cell. */
const GAP: ReadonlyArray<number> = [];

interface TableSpec {
  /** Each row's cells, {@link GAP} for one that holds nothing; an "absent" row is not stored. */
  readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>> | "absent">;
  readonly name?: string;
  readonly wide?: boolean;
  readonly old?: boolean;
  /** Fields added to the table model. */
  readonly model?: ReadonlyArray<number>;
}

/** A `TST.TileRowInfo` of these cells. */
const tileRow = (index: number, cells: ReadonlyArray<ReadonlyArray<number>>, wide: boolean) => {
  const buffer: number[] = [];
  const offsets = cells.flatMap((cell) => {
    const at = cell === GAP ? -1 : buffer.length / (wide ? 4 : 1);
    buffer.push(...cell);
    return le(2, (v) => v.setInt16(0, at, true));
  });
  return [
    ...varintField(1, index),
    ...lenField(6, buffer),
    ...lenField(7, offsets),
    ...varintField(8, wide ? 1 : 0),
  ];
};

/** The objects of one table, its `TST.TableInfoArchive` being object `id`. */
const tableObjects = (id: number, spec: TableSpec): number[] => {
  const columns = Math.max(0, ...spec.rows.map((r) => (r === "absent" ? 0 : r.length)));
  const tile = [
    ...spec.rows.flatMap((cells, i) =>
      cells === "absent" ? [] : lenField(5, tileRow(i, cells, spec.wide === true)),
    ),
    ...varintField(7, spec.old === true ? 0 : 1),
  ];
  const store = [
    ...lenField(3, lenField(1, [...varintField(1, 0), ...reference(2, id + 2)])),
    ...reference(4, id + 3),
    ...reference(17, id + 4),
  ];
  const model = [
    ...lenField(4, store),
    ...varintField(6, spec.rows.length),
    ...varintField(7, columns),
    ...lenField(8, utf8(spec.name ?? "Table")),
    ...(spec.model ?? []),
  ];
  // strings: key 1 in the list, key 2 in a segment of it; rich text: key 1
  const strings = [
    ...lenField(3, [...varintField(1, 1), ...lenField(3, utf8("one"))]),
    ...reference(4, id + 5),
  ];
  const segment = lenField(3, [...varintField(1, 2), ...lenField(3, utf8("two"))]);
  const rich = lenField(3, [...varintField(1, 1), ...reference(9, id + 6)]);
  return [
    ...record(id, [{ type: 6000, payload: reference(2, id + 1) }]),
    ...record(id + 1, [{ type: 6001, payload: model }]),
    ...record(id + 2, [{ type: 6002, payload: tile }]),
    ...record(id + 3, [{ type: 6005, payload: strings }]),
    ...record(id + 4, [{ type: 6005, payload: rich }]),
    ...record(id + 5, [{ type: 6011, payload: segment }]),
    ...record(id + 6, [{ type: 6218, payload: reference(1, id + 7) }]),
    ...record(id + 7, [{ type: 2001, payload: lenField(3, utf8("a\nb\uFFFC")) }]),
  ];
};

/** A one-sheet workbook of these tables, with `others` more objects on the sheet. */
const workbook = (tables: ReadonlyArray<TableSpec>, others: ReadonlyArray<number> = []) => {
  const ids = tables.map((_, i) => 100 * (i + 1));
  const sheet = [
    ...lenField(1, utf8("S")),
    ...[...ids, ...others].flatMap((id) => reference(2, id)),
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
        new Uint8Array(tables.flatMap((t, i) => tableObjects(ids[i] ?? 0, t))),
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
        "numbers.richTextFlattened: 1 rich text cell(s) read as plain text",
        "numbers.commentsSkipped: 1 cell comment(s) not read",
        "numbers.cellsSkipped: 2 cell(s) of an unknown kind left empty",
        "numbers.drawablesSkipped: 1 chart(s), image(s), shape(s) or text box(es) not read",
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

/** One axis of a merge's range: an index alone stands for a one-long range. */
const span = (field: number, [from = 0, to]: ReadonlyArray<number>) =>
  lenField(field, [...varintField(1, from), ...(to === undefined ? [] : varintField(2, to))]);

/** A merge kept as a range formula. */
const merge = (rows: ReadonlyArray<number>, cols: ReadonlyArray<number>) => {
  const node = [
    ...varintField(1, ENUMS["TSCE.ASTNodeArrayArchive.ASTNodeType"].COLON_TRACT_NODE),
    ...lenField(40, [...span(3, cols), ...span(4, rows)]),
  ];
  return lenField(3, [...varintField(1, 0), ...lenField(2, lenField(1, lenField(1, node)))]);
};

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
