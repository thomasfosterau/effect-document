import { it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  cell,
  document,
  rowsOf,
  SheetColumn,
  Style,
  styledCell,
  Worksheet,
  worksheetFromRows,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics, contentToBytes } from "@thomasfosterau/effect-document/Io";
import {
  makeXlsxReader,
  makeXlsxWriter,
  type XlsxFeature,
  type XlsxReaderOptions,
} from "@thomasfosterau/effect-document/Xlsx";
import { isDateFormat } from "../../../src/ooxml/xlsx/dates.ts";

const day = (iso: string) => cell.date(DateTime.makeUnsafe(iso));

const written = (
  ...cells: Parameters<typeof worksheetFromRows>[1][number] & ReadonlyArray<unknown>
) => makeXlsxWriter().write(trustAs<XlsxFeature>(document([worksheetFromRows("S", [cells])])));

const cellsOf = (
  input: Parameters<ReturnType<typeof makeXlsxReader>["read"]>[0],
  options: XlsxReaderOptions = { cellStyles: Option.some(false) },
) =>
  Effect.map(makeXlsxReader(options).read(input), ({ blocks: [sheet] }) =>
    Predicate.isTagged(sheet, "Worksheet") ? rowsOf(sheet)[0]?.cells : [],
  );

/** `content` with one of its parts changed. */
const patched = (
  content: Parameters<typeof contentToBytes>[0],
  part: string,
  change: (xml: string) => string,
) => {
  const files = unzipSync(contentToBytes(content));
  return bytes(
    zipSync({ ...files, [part]: strToU8(change(strFromU8(files[part] ?? new Uint8Array()))) }),
  );
};

/** A workbook whose first cell is `xml`. */
const patchedCell = (xml: string) =>
  Effect.map(written(1), (content) =>
    patched(content, "xl/worksheets/sheet1.xml", (sheet) =>
      sheet.replace(/<c r="A1".*?<\/c>/, () => xml),
    ),
  );

/** What a cell with the ISO 8601 date `value` reads as. */
const isoDate = (value: string) =>
  Effect.flatMap(patchedCell(`<c r="A1" t="d"><v>${value}</v></c>`), (file) => cellsOf(file));

const serials = { cellDates: Option.some(false), cellStyles: Option.some(false) };

describe("isDateFormat", () => {
  test.each([
    ["yyyy-mm-dd", true],
    ["mmm", true],
    ["m/yy", true],
    ["mm", true],
    ["[$-409]d\\-mmm;@", true],
    ["h:mm AM/PM", false],
    ["mm:ss.0", false],
    ["[h]:mm:ss", false],
    ["General", false],
    ["0.00E+00", false],
    ['0 "days"', false],
    ["[Red]0\\d_y*m", false],
    ["0;yyyy", false],
  ])("%s: %s", (code, expected) => {
    expect(isDateFormat(code)).toBe(expected);
  });
});

describe("XLSX dates", () => {
  it.effect("round-trip, on either side of the leap day Excel made up", () =>
    Effect.gen(function* () {
      const dates = [
        "1900-01-01",
        "1900-02-28T12:00:00Z",
        "1900-03-01",
        "2024-02-29T23:59:59Z",
        "2024-02-29T01:02:03.456Z",
        "9999-12-31T23:59:59.999Z",
      ].map(day);
      expect(yield* cellsOf(yield* written(...dates))).toEqual(dates);
    }),
  );

  describe.each(["America/Los_Angeles", "Pacific/Kiritimati"])("on a computer in %s", (zone) => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });
    it.effect("read as the cell shows them", () =>
      Effect.gen(function* () {
        vi.stubEnv("TZ", zone);
        // oxlint-disable-next-line effect/use-clock-service -- checks that the time zone took effect
        expect(new Date(0).getTimezoneOffset()).not.toBe(0);
        expect(yield* isoDate("2023-03-15T10:30:00")).toEqual([day("2023-03-15T10:30:00Z")]);
        expect(yield* isoDate("2023-03-15")).toEqual([day("2023-03-15")]);
        expect(yield* isoDate("next week")).toEqual(["next week"]);
        expect(yield* cellsOf(yield* written(day("2023-03-15T10:30:00Z")))).toEqual([
          day("2023-03-15T10:30:00Z"),
        ]);
      }),
    );
  });

  it.effect("are the serials Excel gives them", () =>
    Effect.gen(function* () {
      const content = yield* written(
        day("1900-01-01"),
        day("1900-03-01"),
        day("2023-03-15T12:00Z"),
      );
      const xml = strFromU8(
        unzipSync(contentToBytes(content))["xl/worksheets/sheet1.xml"] ?? new Uint8Array(),
      );
      expect(Array.from(xml.matchAll(/<v>(.*?)<\/v>/g), (match) => match[1])).toEqual([
        "1",
        "61",
        "45000.5",
      ]);
    }),
  );

  it.effect("widen a column that has no width of its own, which is not read back as one", () =>
    Effect.gen(function* () {
      const sheet = new Worksheet({
        name: "S",
        columns: [new SheetColumn({ width: Option.some(5) })],
        rows: [[day("2024-01-02"), "x", day("2024-01-02"), day("2024-01-02T01:00Z")]],
        merges: [],
      });
      const content = yield* makeXlsxWriter().write(trustAs<XlsxFeature>(document([sheet])));
      const xml = strFromU8(
        unzipSync(contentToBytes(content))["xl/worksheets/sheet1.xml"] ?? new Uint8Array(),
      );
      expect(/<cols>.*<\/cols>/.exec(xml)?.[0]).toBe(
        `<cols><col min="1" max="1" width="5" customWidth="1"/>` +
          `<col min="3" max="3" width="10.7" bestFit="1"/><col min="4" max="4" width="19.7" bestFit="1"/></cols>`,
      );
      const { blocks } = yield* makeXlsxReader().read(content);
      expect(blocks).toMatchObject([{ columns: [{ width: Option.some(5) }] }]);
    }),
  );

  it.effect("outside Excel's years are text, and reported", () =>
    Effect.gen(function* () {
      const [content, found] = yield* collectDiagnostics(written(day("1899-12-31"), "x"));
      expect(yield* cellsOf(content)).toEqual(["1899-12-31T00:00:00.000Z", "x"]);
      expect(found.map((data) => [data.code, data.path])).toEqual([
        ["xlsx.dateOutOfRange", ["S", "A1"]],
      ]);
    }),
  );

  it.effect("are told from numbers by their format, built in or the workbook's own", () =>
    Effect.gen(function* () {
      // the sheet's cells use styles 0 to 3, given these formats
      const content = patched(
        patched(yield* written(day("2023-03-15")), "xl/worksheets/sheet1.xml", (xml) =>
          xml.replace(
            /<row.*<\/row>/,
            `<row r="1">${[0, 1, 2, 3].map((start) => `<c s="${start}"><v>45000</v></c>`).join("")}` +
              // Excel's 29 February 1900, a time alone and a formula's result
              `<c s="1"><v>60</v></c><c s="1"><v>0.5</v></c><c s="1"><f>A1</f><v>45000</v></c></row>`,
          ),
        ),
        "xl/styles.xml",
        (xml) =>
          xml
            .replace(
              /<numFmts.*<\/numFmts>/,
              `<numFmts><numFmt numFmtId="20" formatCode="d"/></numFmts>`,
            )
            .replace(
              /<cellXfs.*<\/cellXfs>/,
              `<cellXfs>${[0, 14, 20, 21].map((id) => `<xf numFmtId="${id}"/>`).join("")}</cellXfs>`,
            ),
      );
      const date = day("2023-03-15");
      expect(yield* cellsOf(content)).toEqual([
        45000,
        date,
        date,
        45000,
        60,
        0.5,
        cell.formula("A1", 45000),
      ]);
    }),
  );

  it.effect("stay serials of the 1900 system for a reader told not to read dates", () =>
    Effect.gen(function* () {
      const content = yield* written(day("2023-03-15T12:00Z"), 7, "x");
      expect(yield* cellsOf(content, serials)).toEqual([45000.5, 7, "x"]);
      // with its format, so it still shows the date
      const format = Style.make({ numberFormat: Option.some("yyyy\\-mm\\-dd\\ hh:mm:ss") });
      expect(yield* cellsOf(content, { cellDates: Option.some(false) })).toEqual([
        styledCell(45000.5, format),
        7,
        "x",
      ]);
      const mac = patched(content, "xl/workbook.xml", (xml) =>
        xml.replace("<sheets>", `<workbookPr date1904="1"/><sheets>`),
      );
      // the same number is 1462 days later there, and one that shows no date is only a number
      expect(yield* cellsOf(mac, serials)).toEqual([46462.5, 7, "x"]);
    }),
  );

  it.effect("count from 1904 where the workbook says so", () =>
    Effect.gen(function* () {
      const content = patched(yield* written(day("1900-01-01")), "xl/workbook.xml", (xml) =>
        xml.replace("<sheets>", `<workbookPr date1904="1"/><sheets>`),
      );
      expect(yield* cellsOf(content)).toEqual([day("1904-01-02")]);
    }),
  );
});
