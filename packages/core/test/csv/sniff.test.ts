import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { assert, describe, expect, test } from "vite-plus/test";
import { text } from "../../src/io/index.ts";
import {
  type CsvDialect,
  readCsvRows,
  SNIFF_SAMPLE_BYTES,
  sniffCsv,
  sniffDialect,
  sniffTsv,
} from "../../src/csv/index.ts";

const sniffed = (input: string) => sniffDialect(input);

/** A table of `rows` data rows under a header, in `dialect`, its last field quoted when it holds the separator. */
const table = (dialect: CsvDialect, rows: number): string => {
  const { separator, linebreak: nl } = dialect;
  const data = Array.from({ length: rows }, (_, index) =>
    [`item ${index}`, String(index * 3), `"a${separator}b"`].join(separator),
  );
  return [["name", "qty", "note"].join(separator), ...data].join(nl) + nl;
};

const COMMA: CsvDialect = { separator: ",", linebreak: "\n", wrapper: '"', doubleWrapper: '""' };
const SEMICOLON: CsvDialect = { ...COMMA, separator: ";", linebreak: "\r\n" };
const TAB: CsvDialect = { ...COMMA, separator: "\t" };
const PIPE: CsvDialect = { ...COMMA, separator: "|", linebreak: "\r" };
const DIALECTS: ReadonlyArray<readonly [string, CsvDialect]> = [
  ["comma, LF", COMMA],
  ["semicolon, CRLF", SEMICOLON],
  ["tab, LF", TAB],
  ["pipe, CR", PIPE],
];

/** A sniffer's confidence, or 0 when it says no. */
const confidenceOf = (sniff: ReturnType<typeof sniffCsv>): number =>
  Option.match(sniff, { onNone: () => 0, onSome: (state) => state.confidence });

describe("sniffDialect", () => {
  it.effect.each(DIALECTS)("finds the %s dialect and the header", ([, dialect]) =>
    Effect.gen(function* () {
      const found = yield* sniffed(table(dialect, 20));
      assert(Option.isSome(found), "expected a dialect");
      expect(found.value.options).toEqual({
        dialect: Option.some(dialect),
        skipRows: Option.some(0),
        treatFirstRowAsHeader: Option.some(true),
      });
      expect(found.value.confidence).toBeGreaterThan(0.9);
    }),
  );

  it.effect("skips a preamble before the table", () =>
    Effect.gen(function* () {
      const dialect = COMMA;
      const found = yield* sniffed(
        `Exported 2026-11-11\nby the report tool\n${table(dialect, 10)}`,
      );
      assert(Option.isSome(found), "expected a dialect");
      expect(found.value.options.skipRows).toEqual(Option.some(2));
      expect(found.value.evidence).toContain("2 preamble line(s)");
    }),
  );

  it.effect("says there is no header when the first row is like the rest", () =>
    Effect.gen(function* () {
      const found = yield* sniffed("a,b\nc,d\ne,f\n");
      assert(Option.isSome(found), "expected a dialect");
      expect(found.value.options.treatFirstRowAsHeader).toEqual(Option.some(false));
    }),
  );

  it.effect("on a sample of a large file, agrees with reading the whole file", () =>
    Effect.gen(function* () {
      const dialect = SEMICOLON;
      const big = table(dialect, 5000);
      expect(big.length).toBeGreaterThan(SNIFF_SAMPLE_BYTES);
      const found = yield* sniffed(big);
      assert(Option.isSome(found), "expected a dialect");
      const withSniffed = yield* readCsvRows(big, found.value.options);
      const withTruth = yield* readCsvRows(big, {
        dialect: Option.some(dialect),
        skipRows: Option.some(0),
        treatFirstRowAsHeader: Option.some(true),
      });
      expect(withSniffed).toEqual(withTruth);
    }),
  );

  it.effect("finds nothing in text no separator splits", () =>
    Effect.gen(function* () {
      expect(Option.isNone(yield* sniffed("one line of prose\nand another\n"))).toBe(true);
    }),
  );
});

describe("sniffCsv / sniffTsv", () => {
  test("are sure of consistent rows of their own separator only", () => {
    const csv = text(table(COMMA, 5));
    const tsv = text(table(TAB, 5));
    expect(confidenceOf(sniffCsv(csv))).toBeGreaterThan(0.8);
    expect(confidenceOf(sniffTsv(tsv))).toBeGreaterThan(0.8);
    expect(confidenceOf(sniffTsv(csv))).toBeLessThan(0.2);
  });

  test("refuse binary content", () => {
    const bytes = { _tag: "Bytes" as const, bytes: new Uint8Array([97, 0, 44, 98]) };
    expect(Option.isNone(sniffCsv(bytes))).toBe(true);
  });
});
