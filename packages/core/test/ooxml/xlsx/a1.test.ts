/**
 * Tests for A1-notation coordinate helpers
 */

import * as Option from "effect/Option";
import { describe, expect, test } from "vite-plus/test";
import {
  colToIndex,
  indexToCol,
  parseA1,
  parseA1Absolute,
  parseA1Range,
  toA1,
} from "../../../src/ooxml/xlsx/index.ts";

test("a row or column too long to be a finite number is not a reference", () => {
  const row = `A${"9".repeat(400)}`;
  const column = `${"Z".repeat(400)}1`;
  expect([parseA1(row), parseA1Absolute(column), parseA1Range(`A1:${row}`)]).toEqual([
    Option.none(),
    Option.none(),
    Option.none(),
  ]);
});

describe("indexToCol / colToIndex", () => {
  test("converts single-letter columns", () => {
    expect(indexToCol(0)).toBe("A");
    expect(indexToCol(1)).toBe("B");
    expect(indexToCol(25)).toBe("Z");
    expect(colToIndex("A")).toBe(0);
    expect(colToIndex("Z")).toBe(25);
  });

  test("converts multi-letter columns", () => {
    expect(indexToCol(26)).toBe("AA");
    expect(indexToCol(27)).toBe("AB");
    expect(indexToCol(51)).toBe("AZ");
    expect(indexToCol(52)).toBe("BA");
    expect(indexToCol(701)).toBe("ZZ");
    expect(indexToCol(702)).toBe("AAA");
    expect(colToIndex("AA")).toBe(26);
    expect(colToIndex("ZZ")).toBe(701);
    expect(colToIndex("AAA")).toBe(702);
  });

  test("round-trips all columns up to ZZZ", () => {
    for (let index = 0; index < 18278; index++) {
      expect(colToIndex(indexToCol(index))).toBe(index);
    }
  });
});

describe("toA1 / parseA1", () => {
  test("renders cell references", () => {
    expect(toA1(0, 0)).toBe("A1");
    expect(toA1(1, 2)).toBe("B3");
    expect(toA1(26, 99)).toBe("AA100");
  });

  test("parses cell references", () => {
    expect(parseA1("A1")).toEqual(Option.some({ col: 0, row: 0 }));
    expect(parseA1("B3")).toEqual(Option.some({ col: 1, row: 2 }));
    expect(parseA1("AA100")).toEqual(Option.some({ col: 26, row: 99 }));
  });

  test("returns none for invalid references", () => {
    expect(parseA1("")).toEqual(Option.none());
    expect(parseA1("123")).toEqual(Option.none());
    expect(parseA1("ABC")).toEqual(Option.none());
    expect(parseA1("a1")).toEqual(Option.none());
    expect(parseA1("A1B2")).toEqual(Option.none());
    expect(parseA1("A0")).toEqual(Option.none());
    expect(parseA1("$A$1")).toEqual(Option.none());
  });

  test("round-trips coordinates", () => {
    for (const [col, row] of [
      [0, 0],
      [5, 10],
      [26, 0],
      [100, 1000],
      [702, 1048575],
    ] as const) {
      expect(parseA1(toA1(col, row))).toEqual(Option.some({ col, row }));
    }
  });
});

describe("absolute references and ranges", () => {
  test("parses $ markers", () => {
    expect(parseA1Absolute("$B3")).toEqual(
      Option.some({
        col: 1,
        row: 2,
        colAbsolute: true,
        rowAbsolute: false,
      }),
    );
    expect(parseA1Absolute("B$3")).toEqual(
      Option.some({
        col: 1,
        row: 2,
        colAbsolute: false,
        rowAbsolute: true,
      }),
    );
    expect(parseA1Absolute("$AA$100")).toEqual(
      Option.some({
        col: 26,
        row: 99,
        colAbsolute: true,
        rowAbsolute: true,
      }),
    );
    expect(parseA1Absolute("$$A1")).toEqual(Option.none());
  });

  test("parses ranges, with a lone cell as a 1x1 range", () => {
    const a1 = { col: 0, row: 0, colAbsolute: false, rowAbsolute: false };
    expect(parseA1Range("A1:$C$4")).toEqual(
      Option.some({
        start: a1,
        end: { col: 2, row: 3, colAbsolute: true, rowAbsolute: true },
      }),
    );
    expect(parseA1Range("A1")).toEqual(Option.some({ start: a1, end: a1 }));
    expect(parseA1Range("A1:")).toEqual(Option.none());
    expect(parseA1Range("A1:B2:C3")).toEqual(Option.none());
  });
});
