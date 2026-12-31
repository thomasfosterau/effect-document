import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { zipSync } from "fflate";
import { describe, expect, test } from "vite-plus/test";
import {
  bytes,
  CellFormula,
  collectDiagnostics,
  convert,
  rowsOf,
  type SheetCell,
} from "@thomasfosterau/effect-document";
import { Xlsx } from "@thomasfosterau/effect-document/ooxml";
import {
  excelFormula,
  type FormulaContext,
  formulaNodes,
  type ReferencedTable,
} from "../../src/iwork/formula.ts";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Numbers from "../../src/iwork/numbers.ts";
import { parseMessage } from "../../src/iwork/protobuf.ts";
import { ENUMS, FIELDS, FUNCTIONS } from "../../src/iwork/schema.generated.ts";
import { f64 as double, fixedField, lenField, record, varintField } from "./encode.ts";
import {
  decimal,
  f64,
  reference,
  stored,
  tableObjects,
  type TableSpec,
  u32,
  utf8,
} from "./table.ts";

const TYPE = ENUMS["TSCE.ASTNodeArrayArchive.ASTNodeType"];
const NODE = FIELDS["TSCE.ASTNodeArrayArchive.ASTNodeArchive"];
const TRACT = FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive"];
const STICKY = FIELDS["TSCE.ASTNodeArrayArchive.ASTStickyBits"];

const node = (type: keyof typeof TYPE, fields: ReadonlyArray<number> = []) =>
  lenField(1, [...varintField(NODE.AST_node_type, TYPE[type]), ...fields]);

const num = (count: number) =>
  node("NUMBER_NODE", fixedField(NODE.AST_number_node_number, 1, double(count)));
const text = (state: string) =>
  node("STRING_NODE", lenField(NODE.AST_string_node_string, utf8(state)));
const date = (seconds: number) =>
  node("DATE_NODE", fixedField(NODE.AST_date_node_dateNum, 1, double(seconds)));
const call = (name: string, args: number) =>
  node("FUNCTION_NODE", [
    ...varintField(
      NODE.AST_function_node_index,
      Number(Object.entries(FUNCTIONS).find(([, value]) => value === name)?.[0]),
    ),
    ...varintField(NODE.AST_function_node_numArgs, args),
  ]);
const array = (rows: number, columns: number) =>
  node("ARRAY_NODE", [
    ...varintField(NODE.AST_array_node_numCol, columns),
    ...varintField(NODE.AST_array_node_numRow, rows),
  ]);
const list = (args: number) => node("LIST_NODE", varintField(NODE.AST_list_node_numArgs, args));

/** One axis of a reference: an offset from the formula's cell, or a `$` index. */
type Axis = readonly [index: number, dollar?: "$"];
const zigzag = (count: number) => (count < 0 ? -2 * count - 1 : 2 * count);
const coordinate = (field: number, axis?: Axis) =>
  axis === undefined
    ? []
    : lenField(field, [...varintField(1, zigzag(axis[0])), ...varintField(2, axis[1] ? 1 : 0)]);

/** Names the table with this number, in a UUID as `TSP.CFUUIDArchive` splits it. */
const inTable = (owner?: number) =>
  owner === undefined
    ? []
    : lenField(
        NODE.AST_cross_table_reference_extra_info,
        lenField(1, [
          ...varintField(2, owner),
          ...varintField(3, 0),
          ...varintField(4, 7),
          ...varintField(5, 0),
        ]),
      );

const cell = (row?: Axis, column?: Axis, owner?: number) =>
  node("CELL_REFERENCE_NODE", [
    ...coordinate(NODE.AST_column, column),
    ...coordinate(NODE.AST_row, row),
    ...inTable(owner),
  ]);

/** A range on one axis: `$` indexes, or offsets from the formula's cell. */
const span = (absolute: number, relative: number, [from, to, dollar]: Span) =>
  lenField(dollar ? absolute : relative, [...varintField(1, from), ...varintField(2, to)]);
type Span = readonly [from: number, to: number, dollar?: "$"];

const range = (rows: Span, columns: Span, owner?: number) =>
  node("COLON_TRACT_NODE", [
    ...lenField(NODE.AST_colon_tract, [
      ...span(TRACT.absolute_row, TRACT.relative_row, rows),
      ...span(TRACT.absolute_column, TRACT.relative_column, columns),
    ]),
    ...lenField(NODE.AST_sticky_bits, [
      ...varintField(STICKY.begin_row_is_absolute, rows[2] ? 1 : 0),
      ...varintField(STICKY.end_row_is_absolute, rows[2] ? 1 : 0),
      ...varintField(STICKY.begin_column_is_absolute, columns[2] ? 1 : 0),
      ...varintField(STICKY.end_column_is_absolute, columns[2] ? 1 : 0),
    ]),
    ...inTable(owner),
  ]);
const ALL_ROWS: Span = [0x7fff_ffff, 0x7fff_ffff, "$"];

/** A table of 10 rows and 5 columns: a header row and column, and two footer rows. */
const table: ReferencedTable = {
  sheet: Option.none(),
  size: { rows: 10, columns: 5 },
  headerRows: 1,
  headerColumns: 1,
  footerRows: 2,
};
const context: FormulaContext = {
  row: 4,
  col: 2,
  tableOf: Option.match({
    onNone: () => Option.some(table),
    onSome: (id) =>
      id === "7:5" ? Option.some({ ...table, sheet: Option.some("It's::T") }) : Option.none(),
  }),
};

const excel = (...nodes: ReadonlyArray<ReadonlyArray<number>>) =>
  Option.getOrNull(
    excelFormula(formulaNodes(parseMessage(new Uint8Array(lenField(1, nodes.flat())))), context),
  );

describe("excelFormula", () => {
  test("puts parentheses where Excel would group otherwise, and nowhere else", () => {
    const [plus, minus, times, power, negate] = [
      node("ADDITION_NODE"),
      node("SUBTRACTION_NODE"),
      node("MULTIPLICATION_NODE"),
      node("POWER_NODE"),
      node("NEGATION_NODE"),
    ];
    expect(excel(num(1), num(2), plus, num(3), times)).toBe("(1+2)*3");
    expect(excel(num(1), num(2), num(3), times, plus)).toBe("1+2*3");
    expect(excel(num(1), num(2), minus, num(3), minus)).toBe("1-2-3");
    expect(excel(num(1), num(2), num(3), minus, minus)).toBe("1-(2-3)");
    // Excel reads -2^2 as 4, and 2^3^2 as 64
    expect(excel(num(2), num(2), power, negate)).toBe("-(2^2)");
    expect(excel(num(2), num(3), num(2), power, power)).toBe("2^(3^2)");
    expect(excel(num(1), num(2), plus, node("PERCENT_NODE"))).toBe("(1+2)%");
    // the parentheses someone typed are kept
    expect(excel(num(1), list(1), num(2), plus)).toBe("(1)+2");
  });

  test("places references by the formula's cell", () => {
    expect(excel(cell([-4], [1]))).toBe("D1");
    expect(excel(cell([0, "$"], [-2]))).toBe("A$1");
    expect(excel(range([0, 3, "$"], [0, 2]))).toBe("C$1:E$4");
    expect(excel(cell([-1], [0]), cell([1], [1]), node("COLON_NODE"))).toBe("C4:D6");
    expect(excel(cell([-5], [0]))).toBeNull();
  });

  test("a whole row or column is the table's body", () => {
    expect(excel(cell(undefined, [1]))).toBe("D$2:D$8");
    expect(excel(cell([0], undefined))).toBe("$B5:$E5");
    expect(excel(range(ALL_ROWS, [0, 1, "$"]))).toBe("$A$2:$B$8");
  });

  test("names the worksheet of another table, and refuses one it can't find", () => {
    expect(excel(cell([0], [0], 5))).toBe("'It''s::T'!C5");
    expect(excel(cell([0], [0], 6))).toBeNull();
  });

  test("writes constants as Excel does", () => {
    expect(excel(text('say "hi"'))).toBe('"say ""hi"""');
    expect(excel(text("x".repeat(256)))).toBeNull();
    expect(excel(num(1e-7))).toBe("1E-7");
    expect(excel(date(86_400))).toBe("DATE(2001,1,2)");
    expect(excel(date(3661), num(2), node("MULTIPLICATION_NODE"))).toBe(
      "(DATE(2001,1,1)+TIME(1,1,1))*2",
    );
    expect(excel(date(-1e11))).toBeNull();
    expect(excel(num(1), num(-2), text("a"), num(4), array(2, 2))).toBe('{1,-2;"a",4}');
    expect(excel(cell([0], [0]), num(2), array(1, 2))).toBeNull();
  });

  test("spells functions as Excel's files do, and refuses those it lacks", () => {
    expect(excel(num(1), node("EMPTY_ARGUMENT_NODE"), num(3), call("IF", 3))).toBe("IF(1,,3)");
    expect(excel(num(1), num(2), call("XOR", 2))).toBe("_xlfn.XOR(1,2)");
    expect(excel(num(1), call("BONDDURATION", 1))).toBe("DURATION(1)");
    expect(excel(num(1), call("DURATION", 1))).toBeNull();
    expect(excel(num(1), num(2), list(2))).toBeNull();
    expect(excel(node("DURATION_NODE"))).toBeNull();
    // more arguments than there are values, and values left over
    expect(excel(num(1), call("SUM", 2))).toBeNull();
    expect(excel(num(1), num(2))).toBeNull();
  });
});

/** The object of a workbook's sheet; its tables are the hundreds after it. */
const first = (sheet: number) => 1000 * (sheet + 1);

/** A workbook with a sheet of each name, holding these tables. */
const workbook = (sheets: ReadonlyArray<readonly [name: string, ReadonlyArray<TableSpec>]>) => {
  return bytes(
    zipSync({
      "Index/Document.iwa": chunk(
        new Uint8Array([
          ...record(1, [
            { type: 1, payload: sheets.flatMap((_, index) => reference(1, first(index))) },
          ]),
          ...sheets.flatMap(([name, tables], index) => [
            ...record(first(index), [
              {
                type: 2,
                payload: [
                  ...lenField(1, utf8(name)),
                  ...tables.flatMap((_, target) => reference(2, first(index) + 100 * (target + 1))),
                ],
              },
            ]),
            ...tables.flatMap((spec, target) =>
              tableObjects(first(index) + 100 * (target + 1), spec),
            ),
          ]),
        ]),
      ),
    }),
  );
};

const HAS_FORMULA = 0x200;
const number = (value: bigint, formula?: number) =>
  formula === undefined
    ? stored(2, 0x1, decimal(value, 0))
    : stored(2, 0x1 | HAS_FORMULA, [...decimal(value, 0), ...u32(formula)]);

const cellsOf = (input: ReturnType<typeof workbook>) =>
  Effect.map(collectDiagnostics(Numbers.makeNumbersReader().read(input)), ([doc, found]) => ({
    cells: doc.blocks.map((block) =>
      Predicate.isTagged(block, "Worksheet") ? rowsOf(block).map((row) => row.cells) : [],
    ),
    diagnostics: found.map((data) => `${data.code}: ${data.detail}`),
  }));

const formula = (source: string, result: CellFormula["result"]): SheetCell =>
  new CellFormula({ formula: source, result });

describe("Numbers formula cells", () => {
  const plusOne = [...cell([0], [-1]), ...num(1), ...node("ADDITION_NODE")];

  it.effect("are read with their results, and reported only when Excel can't have them", () =>
    Effect.gen(function* () {
      const { cells, diagnostics } = yield* cellsOf(
        workbook([
          [
            "S",
            [
              {
                rows: [
                  [number(1n), number(2n, 1), number(3n, 2)],
                  // a date has no place in a formula's result
                  [number(1n), stored(5, 0x4 | HAS_FORMULA, [...f64(0), ...u32(1)])],
                  [number(1n), stored(8, 0x800 | HAS_FORMULA, u32(1))],
                ],
                formulas: [plusOne, [...num(1), ...call("STRIPDURATION", 1)]],
              },
            ],
          ],
        ]),
      );
      expect(cells[0]?.[0]).toEqual([1, formula("A1+1", Option.some(2)), 3]);
      expect(cells[0]?.[1]?.[1]).toHaveProperty("_tag", "CellDate");
      expect(cells[0]?.[2]?.[1]).toMatchObject({
        formula: "A3+1",
        result: Option.some({ value: "#VALUE!" }),
      });
      expect(diagnostics).toEqual([
        "numbers.formulasFlattened: 2 formula(s) read as their last result",
      ]);
    }),
  );

  const refersTo = (owner: number): TableSpec => ({
    name: "A",
    rows: [[number(5n, 1)]],
    formulas: [cell([0], [0], owner)],
  });

  it.effect("refer to other tables by worksheet, under the names XLSX writes", () =>
    Effect.gen(function* () {
      const input = workbook([["S", [refersTo(5), { name: "B", rows: [[number(5n)]], owner: 5 }]]]);
      const { cells } = yield* cellsOf(input);
      expect(cells[0]?.[0]).toEqual([formula("'S::B'!A1", Option.some(5))]);
      const { content } = yield* convert({ from: Numbers.format, to: Xlsx.format, input });
      const back = yield* Xlsx.makeXlsxReader().read(content);
      const [sheet] = back.blocks;
      expect(Predicate.isTagged(sheet, "Worksheet") ? rowsOf(sheet)[0]?.cells : []).toEqual([
        formula("'S__B'!A1", Option.some(5)),
      ]);
    }),
  );

  it.effect("don't refer to a table whose worksheet shares its name", () =>
    Effect.gen(function* () {
      const { cells, diagnostics } = yield* cellsOf(
        workbook([
          ["S", [refersTo(5)]],
          ["T", [{ rows: [[number(4n)]] }]],
          ["t", [{ rows: [[number(5n)]], owner: 5 }]],
        ]),
      );
      expect(cells[0]?.[0]).toEqual([5]);
      expect(diagnostics).toHaveLength(1);
    }),
  );
});
