import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect, test } from "vite-plus/test";
import {
  CellRichText,
  document,
  link,
  rowsOf,
  SheetColumn,
  SheetRow,
  str,
  withSheetLayout,
  Worksheet,
  worksheet,
  worksheetFromRows,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, type Content } from "@thomasfosterau/effect-document/Io";
import { makeXlsxReader, makeXlsxWriter, type XlsxFeature } from "../../../src/ooxml/xlsx/index.ts";

/** The bytes of written content. */
const bytesOf = (content: Content): Uint8Array => {
  assert(Predicate.isTagged(content, "Bytes"), "the XLSX writer writes bytes");
  return content.bytes;
};

/** A part of a written workbook, as text. */
const partOf = (data: Uint8Array, path: string): string =>
  strFromU8(unzipSync(data)[path] ?? new Uint8Array());

/** `data` with its first worksheet part passed through `edit`. */
const editSheet = (data: Uint8Array, edit: (xml: string) => string): Uint8Array => {
  const path = "xl/worksheets/sheet1.xml";
  return zipSync({ ...unzipSync(data), [path]: strToU8(edit(partOf(data, path))) });
};

/** The worksheets a read gives. */
const sheetsOf = (data: Uint8Array) =>
  Effect.map(makeXlsxReader().read(bytes(data)), (doc): ReadonlyArray<Worksheet> =>
    doc.blocks.filter((block): block is Worksheet => Predicate.isTagged(block, "Worksheet")),
  );

/** `blocks` written as a workbook. */
const write = (blocks: ReadonlyArray<Worksheet>) =>
  Effect.map(makeXlsxWriter().write(trustAs<XlsxFeature>(document(blocks))), bytesOf);

/** Each row's index and whether it is hidden. */
const hiddenRows = (ws: Worksheet) =>
  rowsOf(ws).map((sheetRow) => [sheetRow.index, Option.contains(sheetRow.hidden, true)]);

/** A sheet with a hidden row holding a cell, a hidden row with none, and two hidden columns. */
const HIDDEN = withSheetLayout(
  worksheetFromRows("S", [
    ["shown"],
    new SheetRow({ index: 1, cells: ["hidden"], hidden: Option.some(true) }),
    new SheetRow({ index: 3, cells: [], height: Option.some(20), hidden: Option.some(true) }),
    ["after"],
  ]),
  [
    new SheetColumn({ width: Option.some(12) }),
    new SheetColumn({ hidden: Option.some(true) }),
    new SheetColumn({ width: Option.some(8), hidden: Option.some(true) }),
  ],
  [],
);

describe("XLSX hidden rows and columns", () => {
  it.effect('round-trip with hidden="1", an empty hidden row included', () =>
    Effect.gen(function* () {
      const written = yield* write([HIDDEN]);
      const xml = partOf(written, "xl/worksheets/sheet1.xml");
      expect(xml).toContain('<row r="2" hidden="1">');
      expect(xml).toContain('<row r="4" ht="20" customHeight="1" hidden="1"></row>');
      expect(xml).toContain(
        '<cols><col min="1" max="1" width="12" customWidth="1"/><col min="2" max="2" hidden="1"/><col min="3" max="3" width="8" customWidth="1" hidden="1"/></cols>',
      );
      const [back] = yield* sheetsOf(written);
      assert(back !== undefined);
      expect(hiddenRows(back)).toEqual(hiddenRows(HIDDEN));
      expect(rowsOf(back)[2]?.height).toEqual(Option.some(20));
      expect(back.columns).toEqual(HIDDEN.columns);
      // the row after a hidden one still follows on, so it stays plain
      expect(Array.isArray(back.rows.at(-1))).toBe(true);
    }),
  );

  it.effect("the scanner's path and the tree's read the same hidden rows", () =>
    Effect.gen(function* () {
      const written = yield* write([HIDDEN]);
      // a comment before sheetData leaves the whole part to the tree path
      const [viaTree] = yield* sheetsOf(
        editSheet(written, (xml) => xml.replace("<sheetData>", "<!-- tree --><sheetData>")),
      );
      const [viaScanner] = yield* sheetsOf(written);
      assert(viaTree !== undefined && viaScanner !== undefined);
      expect(hiddenRows(viaTree)).toEqual(hiddenRows(viaScanner));
      expect(hiddenRows(viaScanner)).toEqual(hiddenRows(HIDDEN));
    }),
  );

  it.effect('reads hidden="true" and leaves hidden="0" shown', () =>
    Effect.gen(function* () {
      const written = yield* write([worksheet("S", [["a"], ["b"], ["c"]])]);
      const edited = editSheet(written, (xml) =>
        xml
          .replace('<row r="1">', '<row r="1" hidden="0">')
          .replace('<row r="2">', `<row r="2" hidden='true'>`)
          .replace("<sheetData>", '<cols><col min="2" max="3" hidden="true"/></cols><sheetData>'),
      );
      const [back] = yield* sheetsOf(edited);
      assert(back !== undefined);
      expect(hiddenRows(back)).toEqual([
        [0, false],
        [1, true],
        [2, false],
      ]);
      expect(back.columns).toEqual([
        new SheetColumn({}),
        new SheetColumn({ hidden: Option.some(true) }),
        new SheetColumn({ hidden: Option.some(true) }),
      ]);
    }),
  );
});

it.effect("a hidden row keeps its hidden mark when the reader links one of its cells", () =>
  Effect.gen(function* () {
    const linkedCell = new CellRichText({ runs: [link([str("site")], "https://example.com")] });
    const sheet = worksheetFromRows("S", [
      ["shown"],
      new SheetRow({ index: 1, cells: [linkedCell], hidden: Option.some(true) }),
    ]);
    const [back] = yield* sheetsOf(yield* write([sheet]));
    assert(back !== undefined);
    const row = rowsOf(back)[1];
    expect(row?.hidden).toEqual(Option.some(true));
    expect(row?.cells).toEqual([linkedCell]);
  }),
);

describe("XLSX hidden worksheets", () => {
  const shown = worksheet("Shown", [["a"]]);
  const hidden = withSheetLayout(worksheet("Hidden", [["b"]]), [], [], "hidden");
  const veryHidden = withSheetLayout(worksheet("Very", [["c"]]), [], [], "veryHidden");

  it.effect("round-trip state, opening on the first shown sheet when the first is hidden", () =>
    Effect.gen(function* () {
      const written = yield* write([hidden, shown, veryHidden]);
      const workbook = partOf(written, "xl/workbook.xml");
      expect(workbook).toContain('<sheet name="Hidden" sheetId="1" state="hidden" r:id="rId1"/>');
      expect(workbook).toContain('<sheet name="Shown" sheetId="2" r:id="rId2"/>');
      expect(workbook).toContain('state="veryHidden"');
      expect(workbook).toContain('<bookViews><workbookView activeTab="1"/></bookViews><sheets>');
      const back = yield* sheetsOf(written);
      expect(back.map((ws) => [ws.name, ws.visibility])).toEqual([
        ["Hidden", Option.some("hidden")],
        ["Shown", Option.none()],
        ["Very", Option.some("veryHidden")],
      ]);
    }),
  );

  it.effect("a workbook whose first sheet is shown has no bookViews", () =>
    Effect.gen(function* () {
      const workbook = partOf(yield* write([shown, hidden]), "xl/workbook.xml");
      expect(workbook).not.toContain("bookViews");
    }),
  );

  it.effect("the writer refuses a workbook with every sheet hidden", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        makeXlsxWriter().write(trustAs<XlsxFeature>(document([hidden, veryHidden]))),
      );
      expect(error.reason).toContain("every worksheet is hidden");
    }),
  );

  test("withSheetLayout keeps a sheet's visibility unless given another", () => {
    expect(
      withSheetLayout(hidden, [new SheetColumn({ width: Option.some(9) })], []).visibility,
    ).toEqual(Option.some("hidden"));
    expect(withSheetLayout(hidden, [], [], "veryHidden").visibility).toEqual(
      Option.some("veryHidden"),
    );
    expect(withSheetLayout(shown, [], []).visibility).toEqual(Option.none());
  });
});
