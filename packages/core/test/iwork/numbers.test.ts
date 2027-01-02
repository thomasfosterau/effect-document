import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Struct from "effect/Struct";
import { zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  cellAt,
  CellRichText,
  displayText,
  link,
  softBreak,
  str,
  strong,
  rowEntries,
  rowsOf,
  type SheetCell,
} from "@thomasfosterau/effect-document/Document";
import { type Doc } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Numbers from "../../src/iwork/numbers.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "../../src/iwork/schema.generated.ts";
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
  storedOld,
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
  const ids = tables.map((_, index) => 100 * (index + 1));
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
        new Uint8Array([
          ...tables.flatMap((table, index) => tableObjects(ids[index] ?? 0, table)),
          ...more,
        ]),
      ),
    }),
  );
};

/** A cell's value: an error's literal in brackets, a date as ISO text. */
const plain = (cell: SheetCell): string | number | boolean =>
  Predicate.isTagged(cell, "CellError")
    ? `<${cell.value}>`
    : Predicate.isTagged(cell, "CellDate")
      ? DateTime.formatIso(cell.value)
      : "value" in cell
        ? cell.value
        : "";

/** Each worksheet's name, merges and `[row, column, value]` cells. */
const sheetsOf = (doc: Doc<Numbers.NumbersFeature>) =>
  doc.blocks.map((block) => {
    assert(Predicate.isTagged(block, "Worksheet"));
    return {
      name: block.name,
      merges: block.merges.map((mergeRange) => [
        mergeRange.fromRow,
        mergeRange.fromCol,
        mergeRange.toRow,
        mergeRange.toCol,
      ]),
      cells: rowsOf(block).flatMap((row) =>
        rowEntries(row).map(([col, cell]) => [row.index, col, plain(cell)] as const),
      ),
    };
  });

const read = (input: ReturnType<typeof workbook>) =>
  Effect.map(collectDiagnostics(Numbers.makeNumbersReader().read(input)), ([doc, found]) => ({
    sheets: sheetsOf(doc),
    diagnostics: found.map((data) => `${data.code}: ${data.detail}`),
  }));

layer(NodeServices.layer)((it) => {
  it.effect("reads every table of a real document", () =>
    Effect.gen(function* () {
      const { sheets, diagnostics } = yield* read(bytes(yield* fixture("test-1.numbers")));
      // the counts and values are numbers-parser's
      expect(sheets.map((sheet) => [sheet.name, sheet.cells.length])).toEqual([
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
        workbook([
          {
            rows: [
              cases.map(([code, exponent, flag]) => stored(2, 0x1, decimal(code, exponent, flag))),
            ],
          },
        ]),
      );
      expect(sheets[0]?.cells.map(([, , value]) => value)).toEqual(
        cases.map((coefficients) => coefficients[3]),
      );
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

  it.effect("reads a table in the layout before Numbers 5", () =>
    Effect.gen(function* () {
      const key = [9, 9, 9, 9];
      const input = workbook([
        {
          old: true,
          rows: [
            [
              // every field before the string, in the order they are stored
              storedOld(3, 0x3f9e, [...Array.from({ length: 10 }, () => key).flat(), ...u32(1)]),
              storedOld(2, 0x2c, [...u32(1), ...key, ...f64(2.5), ...u32(1)]),
              storedOld(5, 0x44, [...key, ...f64(86_400)]),
              storedOld(6, 0x20, f64(1)),
              storedOld(7, 0x20, f64(43_200)),
              storedOld(9, 0x200, u32(1)),
              storedOld(8, 0),
              storedOld(0, 0x80, key),
              GAP,
            ],
            // earlier versions: the type is elsewhere, and the first's header is shorter
            [storedOld(3, 0x10, u32(2), 3), storedOld(2, 0x20, f64(7), 1)],
            // not a version of this layout, not a type, not a value
            [storedOld(2, 0x20, f64(1), 5), storedOld(12, 0), storedOld(2, 0x20, f64(NaN))],
          ],
          formats: [varintField(FIELDS["TSK.FormatStructArchive"].format_type, 258)],
        },
      ]);
      const { sheets, diagnostics } = yield* read(input);
      expect(sheets).toEqual([
        {
          name: "S",
          merges: [],
          cells: [
            [0, 0, "one"],
            [0, 1, 2.5],
            [0, 2, "2001-01-02T00:00:00.000Z"],
            [0, 3, true],
            [0, 4, 0.5],
            [0, 5, "a\nb"],
            [0, 6, "<#VALUE!>"],
            [1, 0, "two"],
            [1, 1, 7],
          ],
        },
      ]);
      expect(diagnostics).toEqual([
        "numbers.formulasFlattened: 2 formula(s) read as their last result",
        "numbers.durationsConverted: 1 duration(s) read as a number of days",
        "numbers.commentsSkipped: 1 cell comment(s) not read",
        "numbers.cellsSkipped: 3 cell(s) of an unknown kind left empty",
        "numbers.drawablesSkipped: 1 chart(s), image(s), shape(s) or text box(es) not read",
      ]);
      const doc = yield* Numbers.makeNumbersReader().read(input);
      const block = doc.blocks[0];
      assert(Predicate.isTagged(block, "Worksheet"));
      const position = cellAt(rowsOf(block)[0] ?? [], 1);
      expect(Option.map(position, displayText)).toEqual(Option.some("250%"));
    }),
  );

  it.effect("a cell of the older layout cut short fails the read", () =>
    Effect.gen(function* () {
      const input = workbook([{ old: true, rows: [[storedOld(2, 0x20, [0, 0])]] }]);
      const error = yield* Effect.flip(Numbers.makeNumbersReader().read(input));
      expect(error.reason).toContain("Truncated");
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
      expect(sheetsOf(doc).map((state) => state.cells)).toEqual([[], [[0, 0, "one"]]]);
      expect(found.map((data) => data.code)).toEqual(["numbers.tableMalformed"]);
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
      expect(sheet?.columns.map((column) => [column.width, column.hidden])).toEqual([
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
      expect(
        rowsOf(sheet).map((sheetRow) => [
          sheetRow.index,
          sheetRow.cells.length,
          sheetRow.height,
          sheetRow.hidden,
        ]),
      ).toEqual([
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
      expect(found.map((data) => `${data.code}: ${data.detail}`)).toEqual([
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

/** A `TSP.UUID` of a custom format. */
const uid = (count: number) => [...varintField(1, count), ...varintField(2, 9)];
const customised = (kind: number) => ({ format_type: kind, custom_uid: uid(1) });

// a cell of each kind with the format of key 1, its flag last
const number = (value: number) => stored(2, 0x2002, [...f64(value), ...u32(1)]);
const amount = (value: number) => stored(10, 0x4002, [...f64(value), ...u32(1)]);
const duration = (seconds: number) => stored(7, 0x10002, [...f64(seconds), ...u32(1)]);

describe("Numbers formats", () => {
  const FORMAT = FIELDS["TSK.FormatStructArchive"];
  type FormatSpec = Partial<Record<keyof typeof FORMAT, number | string | ReadonlyArray<number>>>;

  /** A `TSK.FormatStructArchive`; the scale is a double, and an array a message. */
  const format = (spec: FormatSpec) =>
    Struct.keys(spec).flatMap((name) => {
      const value = spec[name] ?? [];
      if (Predicate.isString(value)) return lenField(FORMAT[name], utf8(value));
      if (!Predicate.isNumber(value)) return lenField(FORMAT[name], value);
      return name === "scale_factor"
        ? fixedField(FORMAT[name], 1, double(value))
        : varintField(FORMAT[name], value);
    });

  /** The document's list of custom formats: one, of UUID 1, with `[type, limit, format]` rules. */
  const customs = (
    own: FormatSpec,
    rules: ReadonlyArray<readonly [type: number, limit: number, format: FormatSpec]>,
  ) => {
    const CUSTOM = FIELDS["TSK.CustomFormatArchive"];
    const RULE = FIELDS["TSK.CustomFormatArchive.Condition"];
    const custom = [
      ...lenField(CUSTOM.default_format, format(own)),
      ...rules.flatMap(([type, limit, spec]) =>
        lenField(CUSTOM.conditions, [
          ...varintField(RULE.condition_type, type),
          ...lenField(RULE.condition_format, format(spec)),
          ...fixedField(RULE.condition_value_dbl, 1, double(limit)),
        ]),
      ),
    ];
    const LIST = FIELDS["TSK.CustomFormatListArchive"];
    return record(900, [
      {
        type: TYPE_IDS["TSK.CustomFormatListArchive"][0],
        payload: [...lenField(LIST.uuids, uid(1)), ...lenField(LIST.custom_formats, custom)],
      },
    ]);
  };

  const date = stored(5, 0x8004, [...f64(3661), ...u32(1)]);
  const text = stored(3, 0x20008, [...u32(1), ...u32(1)]);

  /** The format code and the text of a one-cell table's cell, and whether it was reported. */
  const shown = (
    cell: ReadonlyArray<number>,
    spec: FormatSpec,
    more: ReadonlyArray<number> = [],
    options: Numbers.NumbersReaderOptions = {},
  ) =>
    Effect.map(
      collectDiagnostics(
        Numbers.makeNumbersReader(options).read(
          workbook([{ rows: [[cell]], formats: [format(spec)] }], [], { more }),
        ),
      ),
      ([doc, found]) => {
        const block = doc.blocks[0];
        assert(Predicate.isTagged(block, "Worksheet"));
        const position = cellAt(rowsOf(block)[0] ?? [], 0);
        const style = Option.flatMap(position, (sheetCell) => sheetCell.style);
        return [
          Option.getOrElse(
            Option.flatMap(style, (look) => look.numberFormat),
            () => "",
          ),
          Option.match(position, { onNone: () => "", onSome: displayText }),
          found.some((data) => data.code === "numbers.formatsApproximated"),
        ];
      },
    );

  it.effect.each<readonly [string, ReadonlyArray<number>, FormatSpec, string, string, boolean?]>([
    ["automatic decimals", number(1.5), { format_type: 256, decimal_places: 253 }, "", "1.5"],
    [
      "automatic decimals of thousands",
      number(1234.25),
      { format_type: 256, decimal_places: 253, show_thousands_separator: 1 },
      "#,##0.00",
      "1,234.25",
    ],
    [
      "red negatives in parentheses",
      number(-5),
      { format_type: 256, decimal_places: 1, negative_style: 3 },
      "0.0;[Red](0.0)",
      "(5.0)",
    ],
    ["a percentage", number(0.125), { format_type: 258, decimal_places: 253 }, "0.0%", "12.5%"],
    [
      "a currency with a symbol",
      amount(-6),
      { format_type: 257, decimal_places: 2, currency_code: "GBP" },
      "[$£]0.00",
      "-£6.00",
    ],
    [
      "a currency without one, for accounting",
      amount(-6),
      { format_type: 257, currency_code: "CHF", use_accounting_style: 1 },
      "[$CHF\u00A0]* 0;[$CHF\u00A0]* (0)",
      "CHF\u00A0(6)",
    ],
    ["an exponent", number(1200), { format_type: 259, decimal_places: 253 }, "0.0E+00", "1.2E+03"],
    ["sixteenths", number(2.5), { format_type: 262, fraction_accuracy: 16 }, "# ??/16", "2  8/16"],
    [
      "a fraction of two digits",
      number(0.25),
      { format_type: 262, fraction_accuracy: 0xfffffffe },
      "# ??/??",
      "  1/4 ",
    ],
    ["padded base 10", number(7), { format_type: 269, base: 10, base_places: 3 }, "000", "007"],
    ["another base", number(7), { format_type: 269, base: 2 }, "", "7", true],
    ["a rating", number(3), { format_type: 267 }, "", "3"],
    [
      "a date",
      date,
      { format_type: 261, date_time_format: "EEEE, d MMM y 'at' h:mm a" },
      'dddd, d mmm yyyy "at" h:mm AM/PM',
      "Monday, 1 Jan 2001 at 1:01 AM",
    ],
    [
      "a date with no hour of 24",
      date,
      { format_type: 261, date_time_format: "h:mm" },
      "",
      "2001-01-01 01:01:01",
      true,
    ],
    [
      "a week of the year",
      date,
      { format_type: 261, date_time_format: "w y" },
      "",
      "2001-01-01 01:01:01",
      true,
    ],
    [
      "a month Excel would take for minutes",
      date,
      { format_type: 261, date_time_format: "HH M" },
      "",
      "2001-01-01 01:01:01",
      true,
    ],
    [
      "a duration's chosen units",
      duration(90_061),
      { format_type: 268, duration_style: 0, duration_unit_largest: 4, duration_unit_smallest: 16 },
      "[h]:mm:ss",
      "25:01:01",
    ],
    [
      "a duration's automatic units, in words",
      duration(3660),
      { format_type: 268, duration_style: 2, use_automatic_duration_units: 1 },
      '[h]" hour" m" minute"',
      "1 hour 1 minute",
    ],
    [
      "days and hours, as hours",
      duration(90_000),
      { format_type: 268, duration_style: 1, use_automatic_duration_units: 1 },
      '[h]"h"',
      "25h",
      true,
    ],
    [
      "weeks, as days",
      duration(604_800),
      { format_type: 268, duration_style: 2, duration_unit_largest: 1, duration_unit_smallest: 1 },
      '0" days"',
      "7 days",
      true,
    ],
    [
      "a second and its thousandths",
      duration(1.5),
      { format_type: 268, duration_style: 1, use_automatic_duration_units: 1 },
      '[s].000"s"',
      "1.500s",
      true,
    ],
  ])("shows %s", ([, cell, spec, code, displayed, reported = false]) =>
    Effect.gen(function* () {
      expect(yield* shown(cell, spec)).toEqual([code, displayed, reported]);
    }),
  );

  it.effect.each<
    readonly [
      string,
      ReadonlyArray<number>,
      FormatSpec,
      ReadonlyArray<readonly [number, number, FormatSpec]>,
      string,
      string,
      boolean?,
    ]
  >([
    [
      "thousands of a currency, with quotes in its text",
      amount(1_234_000),
      {
        custom_format_string: "\u00A4#,###K 'it''s \"so\"'",
        currency_code: "USD",
        scale_factor: 0.001,
        show_thousands_separator: 1,
      },
      [],
      String.raw`[$$]#,##0,"K"" ""it's "\""so"\"""`,
      '$1,234K it\'s "so"',
    ],
    [
      "digits padded with zeros and spaces",
      number(2.5),
      { custom_format_string: "000.00", num_nonspace_integer_digits: 3 },
      [],
      "000.??",
      "002.5 ",
    ],
    [
      "no point after a whole number",
      number(2),
      { custom_format_string: "#.##%" },
      [],
      "0%",
      "200%",
    ],
    [
      "a fraction",
      number(0.5),
      { custom_format_string: "\uE420", fraction_accuracy: 2 },
      [],
      "# ?/2",
      " 1/2",
    ],
    [
      "hundreds, which Excel can't scale by",
      number(5),
      { custom_format_string: "#", scale_factor: 0.01 },
      [],
      "",
      "5",
      true,
    ],
    [
      "rules by sign",
      number(-5),
      { custom_format_string: "'none'" },
      [
        [1, 0, { custom_format_string: "'down '#" }],
        [3, 0, { custom_format_string: "'up '#" }],
      ],
      '"up "0;"down "0;"none"',
      "down 5",
    ],
    [
      "a default for negative numbers",
      number(-5),
      { custom_format_string: "#" },
      [[4, 0, { custom_format_string: "'+'#" }]],
      '"+"0;-0;"+"0',
      "-5",
    ],
    [
      "two rules and a default",
      number(12),
      { custom_format_string: "#" },
      [
        [3, 100, { custom_format_string: "'high'" }],
        [4, 10, { custom_format_string: "'mid '#" }],
      ],
      '[>100]"high";[>=10]"mid "0;0',
      "mid 12",
    ],
    [
      "one rule of three",
      number(3),
      { custom_format_string: "#" },
      [
        [0, 1, { custom_format_string: "'one'" }],
        [0, 2, { custom_format_string: "'two'" }],
        [2, 3, { custom_format_string: "'few '#" }],
      ],
      '"few "0;"few "0',
      "few 3",
      true,
    ],
  ])("shows a custom format: %s", ([, cell, own, rules, code, displayed, reported = false]) =>
    Effect.gen(function* () {
      expect(yield* shown(cell, customised(270), customs(own, rules))).toEqual([
        code,
        displayed,
        reported,
      ]);
    }),
  );

  it.effect("shows custom dates and text", () =>
    Effect.gen(function* () {
      expect(
        yield* shown(date, customised(272), customs({ custom_format_string: "HH:mm:ss.SS" }, [])),
      ).toEqual(["hh:mm:ss.00", "01:01:01.00", false]);
      expect(
        yield* shown(text, customised(271), customs({ custom_format_string: "[\uE421]" }, [])),
      ).toEqual(['"["@"]"', "[one]", false]);
    }),
  );

  it.effect("leaves formats out without `cellStyles`", () =>
    Effect.gen(function* () {
      expect(
        yield* shown(number(1), { format_type: 256, decimal_places: 2 }, [], {
          cellStyles: Option.some(false),
        }),
      ).toEqual(["", "1", false]);
    }),
  );
});
