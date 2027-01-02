import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, test } from "vite-plus/test";
import {
  Border,
  type BorderLine,
  Borders,
  cell,
  Document,
  document,
  FontProps,
  MergeRange,
  type RowCell,
  SheetColumn,
  str,
  strong,
  Style,
  styledCell,
  Worksheet,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  collectDiagnostics,
  type Content,
  contentToBytes,
} from "@thomasfosterau/effect-document/Io";
import {
  makeXlsxReader,
  makeXlsxWriter,
  type XlsxFeature,
  type XlsxReaderOptions,
} from "@thomasfosterau/effect-document/Xlsx";
import { argbOf, colorOf, paletteOf } from "../../../src/ooxml/xlsx/colors.ts";

const format = (code: string) => Style.make({ numberFormat: Option.some(code) });
const font = (props: Parameters<typeof FontProps.make>[0]) =>
  Style.make({ font: Option.some(FontProps.make(props)) });
const edge = (line: BorderLine, width?: number, color?: string) =>
  Option.some(
    Border.make({
      line,
      width: Option.fromUndefinedOr(width),
      color: Option.fromUndefinedOr(color),
    }),
  );
const bordered = (sides: Parameters<typeof Borders.make>[0]) =>
  styledCell(1, Style.make({ borders: Option.some(Borders.make(sides)) }));
const filled = (color: string) => styledCell(1, Style.make({ background: Option.some(color) }));
// oxlint-disable-next-line effect/use-clock-service -- a fixed date
const DAY = cell.date(DateTime.makeUnsafe("2024-01-02"));

const written = (cells: ReadonlyArray<RowCell>, columns: ReadonlyArray<SheetColumn> = []) =>
  makeXlsxWriter().write(
    trustAs<XlsxFeature>(
      document([new Worksheet({ name: "S", columns, rows: [cells], merges: [] })]),
    ),
  );

const partsOf = (content: Content) => unzipSync(contentToBytes(content));
const partOf = (content: Content, part: string) =>
  strFromU8(partsOf(content)[part] ?? new Uint8Array());

const sheetOf = (content: Content) =>
  Effect.map(makeXlsxReader().read(content), ({ blocks: [sheet] }) =>
    Predicate.isTagged(sheet, "Worksheet")
      ? { cells: sheet.rows[0], columns: sheet.columns }
      : { cells: [], columns: [] },
  );

/** A workbook whose cells, one to a style, are 1, with `styles` and a theme for its parts. */
const styledBook = (styles: string, count: number, theme: string) =>
  Effect.map(written([1]), (content) =>
    bytes(
      zipSync({
        ...partsOf(content),
        "xl/worksheets/sheet1.xml": strToU8(
          `<worksheet xmlns="x"><sheetData><row r="1">${Array.from({ length: count }, (_, index) => `<c s="${index}"><v>1</v></c>`).join("")}</row></sheetData></worksheet>`,
        ),
        "xl/styles.xml": strToU8(`<styleSheet xmlns="x">${styles}</styleSheet>`),
        "xl/theme/theme1.xml": strToU8(theme),
        "xl/_rels/workbook.xml.rels": strToU8(
          partOf(content, "xl/_rels/workbook.xml.rels").replace(
            "</Relationships>",
            `<Relationship Id="t" Type="http://x/theme" Target="theme/theme1.xml"/></Relationships>`,
          ),
        ),
      }),
    ),
  );

const THEME =
  `<a:theme xmlns:a="a"><a:themeElements><a:clrScheme>` +
  `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
  `<a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1>` +
  `</a:clrScheme></a:themeElements></a:theme>`;

describe("XLSX cell styles", () => {
  it.effect("round-trip, on every kind of cell", () =>
    Effect.gen(function* () {
      const all = Style.make({
        font: Option.some(
          FontProps.make({
            family: Option.some("A & B"),
            size: Option.some(14.5),
            bold: Option.some(true),
            italic: Option.some(true),
            underline: Option.some(true),
            strike: Option.some(true),
            color: Option.some("#C00000"),
          }),
        ),
        background: Option.some("#FFFF00"),
        align: Option.some("center"),
        verticalAlign: Option.some("middle"),
        wrap: Option.some(true),
        borders: Option.some(
          Borders.make({ top: edge("solid", 0.75, "#112233"), left: edge("dash-dot", 1.5) }),
        ),
        numberFormat: Option.some('0.00" <kg>"'),
      });
      const cells = [
        ...["text", 1.5, true, cell.error("#N/A"), cell.formula("A1", 2)].map((current) =>
          styledCell(current, all),
        ),
        styledCell(cell.richText([str("a"), strong([str("b")])]), all),
        styledCell(DAY, format("d mmmm yyyy")),
        styledCell("top", Style.make({ verticalAlign: Option.some("top") })),
        styledCell(0.25, format("0%")),
        "plain",
      ];
      expect((yield* sheetOf(yield* written(cells))).cells).toEqual(cells);
    }),
  );

  it.effect("are written once each, with Excel's own numbers for its own formats", () =>
    Effect.gen(function* () {
      const xml = partOf(
        yield* written([
          styledCell(1, format("0%")),
          styledCell(2, font({ bold: Option.some(true) })),
          styledCell(3, font({ bold: Option.some(true) })),
          styledCell(4, format("0.000")),
          DAY,
        ]),
        "xl/styles.xml",
      );
      expect(
        Array.from(xml.matchAll(/numFmtId="(\d+)" fontId="(\d+)" \S+ \S+ xfId/g), (match) =>
          match.slice(1),
        ),
      ).toEqual([
        ["0", "0"],
        ["9", "0"],
        ["0", "1"],
        ["164", "0"],
        ["165", "0"],
      ]);
      expect(xml.match(/<font>/g)).toHaveLength(2);
    }),
  );

  it.effect("say only what differs from the workbook's default cell", () =>
    Effect.gen(function* () {
      const fonts =
        `<fonts><font><sz val="10"/><name val="Arial"/><b/><color theme="1"/></font>` +
        `<font><sz val="10"/><name val="Arial"/><b val="0"/><u val="none"/><color rgb="FF000000"/></font></fonts>`;
      const fills =
        `<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"><fgColor rgb="FF112233"/></patternFill></fill>` +
        `<fill><patternFill patternType="solid"><fgColor theme="4" tint="0.79998168889431442"/></patternFill></fill>` +
        `<fill><patternFill patternType="solid"><fgColor indexed="10"/></patternFill></fill></fills>`;
      const xfs =
        `<cellXfs><xf/><xf fontId="1"/><xf fillId="1"/><xf fillId="2"/><xf fillId="3"/>` +
        `<xf><alignment horizontal="general" vertical="bottom"/></xf><xf numFmtId="0"/><xf fontId="9" numFmtId="99"/></cellXfs>`;
      const { cells } = yield* sheetOf(yield* styledBook(fonts + fills + xfs, 8, THEME));
      expect(cells).toEqual([
        1,
        styledCell(1, font({ bold: Option.some(false) })),
        1,
        filled("#DCE6F2"),
        filled("#FF0000"),
        1,
        1,
        // a font that is not there has none of the default's marks
        styledCell(1, font({ bold: Option.some(false) })),
      ]);
    }),
  );

  it.effect("draw a border in the line of Excel's nearest its width", () =>
    Effect.gen(function* () {
      const content = yield* written([
        bordered({ top: edge("solid"), bottom: edge("solid", 0.1) }),
        bordered({ top: edge("solid", 1.2), bottom: edge("solid", 9) }),
        bordered({ top: edge("dotted", 4), bottom: edge("double", 1) }),
        bordered({ top: edge("solid", 0) }),
      ]);
      expect((yield* sheetOf(content)).cells).toEqual([
        bordered({ top: edge("solid", 0.75), bottom: edge("solid", 0.25) }),
        bordered({ top: edge("solid", 1.5), bottom: edge("solid", 2.25) }),
        bordered({ top: edge("dotted", 0.75), bottom: edge("double", 2.25) }),
        1,
      ]);
    }),
  );

  it.effect("read a border's strict sides, theme colours and slanted line", () =>
    Effect.gen(function* () {
      const borders =
        `<borders><border><left/><right/></border><border><start style="slantDashDot"><color theme="4"/></start>` +
        `<end style="thin"><color auto="1"/></end><top style="none"/><diagonal style="thin"/></border>` +
        `<border><diagonal style="thin"/></border></borders>`;
      const xfs = `<cellXfs><xf/><xf borderId="1"/><xf borderId="2"/></cellXfs>`;
      const { cells } = yield* sheetOf(yield* styledBook(borders + xfs, 3, THEME));
      expect(cells).toEqual([
        1,
        bordered({ left: edge("dash-dot", 1.5, "#4F81BD"), right: edge("solid", 0.75) }),
        1,
      ]);
    }),
  );

  it.effect("start from the document's font, which a cell's own adds to", () =>
    Effect.gen(function* () {
      const arial = FontProps.make({
        family: Option.some("Arial"),
        size: Option.some(10),
        bold: Option.some(true),
      });
      const cells = [
        "plain",
        styledCell(1, font({ color: Option.some("#FF0000"), bold: Option.some(false) })),
        styledCell(2, font({ family: Option.some("Calibri"), size: Option.some(11) })),
        cell.richText([str("a"), strong([str("b")])]),
      ];
      const sheet = new Worksheet({ name: "S", columns: [], rows: [cells], merges: [] });
      const content = yield* makeXlsxWriter().write(
        trustAs<XlsxFeature>(new Document({ meta: {}, blocks: [sheet], font: Option.some(arial) })),
      );
      const { font: read, blocks } = yield* makeXlsxReader().read(content);
      expect(read).toEqual(Option.some(arial));
      expect(blocks).toMatchObject([{ rows: [cells] }]);
      expect(partOf(content, "xl/styles.xml")).toContain(
        `<fonts count="3"><font><b/><sz val="10"/><name val="Arial"/></font>` +
          `<font><sz val="10"/><color rgb="FFFF0000"/><name val="Arial"/></font>`,
      );
      expect(partOf(content, "xl/sharedStrings.xml")).toContain(
        `<rPr><b/><sz val="10"/><rFont val="Arial"/></rPr>`,
      );
      const plain = yield* makeXlsxReader({ cellStyles: Option.some(false) }).read(content);
      expect(plain.font).toEqual(Option.none());
    }),
  );

  it.effect("have no font of the document's for Excel's usual black Calibri 11", () =>
    Effect.gen(function* () {
      const fonts = `<fonts><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font></fonts><cellXfs><xf/></cellXfs>`;
      const doc = yield* makeXlsxReader().read(yield* styledBook(fonts, 1, THEME));
      expect(doc.font).toEqual(Option.none());
    }),
  );

  it.effect("of columns round-trip, and those of blank cells are written", () =>
    Effect.gen(function* () {
      const percent = format("0%");
      const columns = [
        new SheetColumn({ style: Option.some(percent) }),
        new SheetColumn({ style: Option.some(percent) }),
        new SheetColumn({ width: Option.some(20) }),
      ];
      const yellow = Style.make({ background: Option.some("#FFFF00") });
      const content = yield* written([1, styledCell(cell.blank(), yellow), "x"], columns);
      expect(yield* sheetOf(content)).toEqual({ cells: [1, undefined, "x"], columns });
      expect(partOf(content, "xl/worksheets/sheet1.xml")).toContain(
        `<cols><col min="1" max="2" style="2"/>`,
      );
      expect(partOf(content, "xl/worksheets/sheet1.xml")).toContain(`<c r="B1" s="1"/>`);
    }),
  );

  it.effect("of blank cells are read when asked for, the covered cells of a merge among them", () =>
    Effect.gen(function* () {
      const right = styledCell(
        cell.blank(),
        Style.make({ borders: Option.some(Borders.make({ right: edge("solid", 0.75) })) }),
      );
      const sheet = new Worksheet({
        name: "S",
        columns: [],
        rows: [
          ["a", right, cell.blank()],
          [undefined, right],
        ],
        merges: [new MergeRange({ fromRow: 0, fromCol: 0, toRow: 0, toCol: 1 })],
      });
      const content = yield* makeXlsxWriter().write(trustAs<XlsxFeature>(document([sheet])));
      const read = (options: XlsxReaderOptions) =>
        Effect.map(makeXlsxReader(options).read(content), ({ blocks: [first] }) =>
          Predicate.isTagged(first, "Worksheet") ? first.rows : [],
        );
      const blankCells = Option.some(true);
      // a blank cell without a style is still none
      expect(yield* read({ blankCells })).toEqual([
        ["a", right],
        [undefined, right],
      ]);
      expect(yield* read({})).toEqual([["a"]]);
      expect(yield* read({ blankCells, cellStyles: Option.some(false) })).toEqual([["a"]]);
      expect(yield* read({ blankCells, formatted: Option.some(true) })).toHaveLength(2);
      const tooMany = yield* Effect.flip(read({ blankCells, maxCells: Option.some(3) }));
      expect(tooMany.reason).toContain("3");
    }),
  );

  it.effect("give a rich cell's marked runs its font, which Excel would not", () =>
    Effect.gen(function* () {
      const red = font({ color: Option.some("#FF0000"), size: Option.some(20) });
      const content = yield* written([
        styledCell(cell.richText([str("a"), strong([str("b")])]), red),
      ]);
      expect(partOf(content, "xl/sharedStrings.xml")).toContain(
        `<rPr><b/><sz val="20"/><color rgb="FFFF0000"/></rPr>`,
      );
    }),
  );

  it.effect("Excel can't hold are left out, and reported", () =>
    Effect.gen(function* () {
      const [content, found] = yield* collectDiagnostics(
        written([
          styledCell(1, font({ color: Option.some("teal"), size: Option.some(1000) })),
          styledCell(2, format("0".repeat(256))),
          bordered({ top: edge("solid", 0.75, "teal") }),
          // a format that shows a date over a number, and the other way round
          styledCell(45000, format("yyyy")),
          styledCell(DAY, format("0.00")),
        ]),
      );
      expect(found.map((data) => [data.code, data.path])).toEqual([
        ["xlsx.dateFormatMismatch", ["S", "D1"]],
        ["xlsx.dateFormatMismatch", ["S", "E1"]],
        ["xlsx.styleDropped", []],
      ]);
      expect((yield* sheetOf(content)).cells).toEqual([
        1,
        2,
        bordered({ top: edge("solid", 0.75) }),
        // oxlint-disable-next-line effect/use-clock-service -- a fixed date
        styledCell(cell.date(DateTime.makeUnsafe("2023-03-15")), format("yyyy")),
        DAY,
      ]);
    }),
  );

  it.effect("give the text Excel displays, for a reader that is told to read it", () =>
    Effect.gen(function* () {
      const percent = Style.make({
        numberFormat: Option.some("0.0%"),
        background: Option.some("#FFFF00"),
      });
      const content = yield* written([
        styledCell(0.256, percent),
        styledCell(DAY, format("d mmm yyyy")),
        styledCell(cell.formula("A1*2", 0.512), format("0%")),
        cell.formula("A1"),
        0.1 + 0.2,
        1.5,
        true,
        "x",
        cell.error("#N/A"),
      ]);
      const read = (settings: XlsxReaderOptions, input = content) =>
        Effect.map(
          makeXlsxReader({ ...settings, formatted: Option.some(true) }).read(input),
          ({ blocks: [sheet] }) => (Predicate.isTagged(sheet, "Worksheet") ? sheet.rows[0] : []),
        );
      const rest = [
        "2 Jan 2024",
        "51%",
        cell.formula("A1"),
        "0.3",
        1.5,
        "TRUE",
        "x",
        cell.error("#N/A"),
      ];
      const yellow = Style.make({ background: Option.some("#FFFF00") });
      expect(yield* read({})).toEqual([styledCell("25.6%", yellow), ...rest]);
      expect(yield* read({ cellStyles: Option.some(false) })).toEqual(["25.6%", ...rest]);
      // the same serial, counted from 1904
      const files = partsOf(content);
      const old = bytes(
        zipSync({
          ...files,
          "xl/workbook.xml": strToU8(
            partOf(content, "xl/workbook.xml").replace(
              "<sheets>",
              `<workbookPr date1904="1"/><sheets>`,
            ),
          ),
        }),
      );
      expect(yield* read({}, old)).toContainEqual("3 Jan 2028");
    }),
  );

  it.effect("are left out by a reader that is told to", () =>
    Effect.gen(function* () {
      const content = yield* written([styledCell(1, format("0%")), styledCell(DAY, format("d/m"))]);
      const { blocks } = yield* makeXlsxReader({ cellStyles: Option.some(false) }).read(content);
      expect(blocks).toMatchObject([{ rows: [[1, DAY]] }]);
    }),
  );
});

test("a style the schema does not allow is refused", () => {
  const none = Option.none();
  const unset = { bold: none, italic: none, underline: none, strike: none, color: none };
  const unsized = Option.some({ ...unset, family: none, size: Option.some(Number.NaN) });
  const look = {
    background: none,
    align: none,
    verticalAlign: none,
    wrap: none,
    borders: none,
    numberFormat: none,
  };
  expect(() => styledCell(1, { ...look, font: unsized })).toThrow("validation");
});

describe("colours", () => {
  const none = paletteOf(Option.none(), Option.none());

  test.each([
    ["#abc", "FFAABBCC"],
    ["#A1B2C3", "FFA1B2C3"],
    ["A1B2C3", "FFA1B2C3"],
    ["#A1B2C380", "FFA1B2C3"],
    ["80A1B2C3", "FFA1B2C3"],
    ["rgb(1, 2, 300)", "FF0102FF"],
  ])("%s is written as %s", (color, argb) => {
    expect(argbOf(color)).toEqual(Option.some(argb));
  });

  test.each([
    [{ rgb: "FF00FF00", tint: "-0.5" }, Option.some("#008000")],
    [{ rgb: "FF808080", tint: "0.5" }, Option.some("#C0C0C0")],
    [{ indexed: "63" }, Option.some("#333333")],
    [{ indexed: "64" }, Option.none()],
    [{ theme: "4" }, Option.none()],
    [{ auto: "1" }, Option.none()],
    [{ rgb: "nonsense" }, Option.none()],
  ])("%o is read as %o", (attrs, color) => {
    expect(colorOf({ name: "color", ns: "", attrs, children: [], text: "" }, none)).toEqual(color);
  });
});
