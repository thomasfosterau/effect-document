import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Equivalence from "effect/Equivalence";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { pipe } from "effect/Function";
import {
  cell,
  document,
  Document,
  encodeDocument,
  type SheetCell,
  SheetRow,
  type WorksheetRow,
  isPlainRow,
  rowCellsOf,
  rowEntries,
  sheetRow,
  sparseRow,
  Worksheet,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  isTruncated,
  type DocumentParseError,
  text,
  SourcePosition,
} from "@thomasfosterau/effect-document/Io";
import {
  type CsvDialect,
  type CsvFeature,
  type ScannedTable,
  type CsvReaderOptions,
  type CsvWriterOptions,
  Rfc4180Dialect,
  StandardDialect,
  TsvDialect,
  formatCsvNumber,
  inferCell,
  makeCsvReader,
  makeCsvWriter,
  readCsvRows,
  renderCsvStream,
  renderField,
  renderTable,
  scanCsv,
  scanCsvStream,
  synthesizeDocument,
} from "../../src/csv/index.ts";

/** A printed number with its last digit nudged each way: decimals that no longer print as written. */
const nudged = (state: string): Array<string> => {
  const last = state.charCodeAt(state.length - 1) - 48;
  return [last - 1, last + 1, last + 2]
    .filter((delta) => delta >= 1 && delta <= 9)
    .map((delta) => state.slice(0, -1) + String(delta));
};

/** A number's significant digits: from the first non-zero digit to the last. */
const significantDigits = (digits: string) => digits.replace(/^0+/, "").replace(/0+$/, "");

/** A CSV row's cells as nodes: the reader writes every field, so a row has no gaps. */
const cellsOf = (row: WorksheetRow) => rowEntries(row).map(([, sheetCell]) => sheetCell);

/** A document's first worksheet; fails the test when it has none. */
const firstWorksheet = (doc: Document): Worksheet => {
  const ws = doc.blocks.find((block) => Predicate.isTagged(block, "Worksheet"));
  assert(ws !== undefined && Predicate.isTagged(ws, "Worksheet"), "no worksheet");
  return ws;
};

// value-by-value inference on headerless input, unless a test says otherwise
const readValues = (input: string, options?: CsvReaderOptions) =>
  Effect.gen(function* () {
    return firstWorksheet(
      yield* makeCsvReader({
        treatFirstRowAsHeader: Option.some(false),
        inference: Option.some("cell"),
        ...options,
      }).read(text(input)),
    ).rows.map((row) =>
      cellsOf(row).map((sheetCell) => ("value" in sheetCell ? sheetCell.value : null)),
    );
  });

/** The cell values the reader gives a small typed table under `options`. */
const defaultValues = (options?: CsvReaderOptions) =>
  Effect.gen(function* () {
    const doc = yield* makeCsvReader(options).read(text("id,code,n\n1,007,2.5\n2,8,3\n"));

    return firstWorksheet(doc).rows.map((row) =>
      cellsOf(row).map((sheetCell) => ("value" in sheetCell ? sheetCell.value : null)),
    );
  });

/** The cell values the reader gives `input` under `options`, header sniffing included. */
const sniffedValues = (input: string, options?: CsvReaderOptions) =>
  Effect.gen(function* () {
    return firstWorksheet(yield* makeCsvReader(options).read(text(input))).rows.map((row) =>
      cellsOf(row).map((sheetCell) => ("value" in sheetCell ? sheetCell.value : null)),
    );
  });

describe("CSV reader", () => {
  it.effect("infers number/boolean/blank cells", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader({ treatFirstRowAsHeader: Option.some(false) }).read(
        text("alice,30,true\nbob,,false\n"),
      );
      const ws = firstWorksheet(doc);
      expect(cellsOf(ws.rows[0]!).map((sheetCell) => sheetCell._tag)).toEqual([
        "CellText",
        "CellNumber",
        "CellBoolean",
      ]);
      expect(cellsOf(ws.rows[1]!)[1]!._tag).toBe("CellBlank");
    }),
  );

  it.effect("inferTypes: false keeps every value as text", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader({ inferTypes: Option.some(false) }).read(text("1,true\n"));
      const ws = firstWorksheet(doc);
      expect(
        cellsOf(ws.rows[0]!).every((sheetCell) => Predicate.isTagged(sheetCell, "CellText")),
      ).toBe(true);
    }),
  );

  it.effect("header row is read as text cells", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader({ treatFirstRowAsHeader: Option.some(true) }).read(
        text("name,age\nalice,30\n"),
      );
      const ws = firstWorksheet(doc);
      expect(cellsOf(ws.rows[0]!).map((sheetCell) => sheetCell._tag)).toEqual([
        "CellText",
        "CellText",
      ]);
      expect(cellsOf(ws.rows[1]!)[1]).toMatchObject({ _tag: "CellNumber", value: 30 });
    }),
  );

  it.effect("produces a document conforming to the CSV profile", () =>
    Effect.gen(function* () {
      const reader = makeCsvReader();
      const doc = yield* reader.read(text("a,1\nb,2\n"));
      expect(reader.profile.is(doc)).toBe(true);
    }),
  );

  test("classifies numbers as the plain-decimal grammar does", () => {
    // The reference is the grammar as a regular expression with the
    // digits check, the classifier's general path: the allocation-free
    // matcher of the default syntax must agree with it on every value.
    const grammar = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
    const reference = (raw: string): SheetCell => {
      if (raw === "") return cell.blank();
      const lower = raw.toLowerCase();
      if (lower === "true" || lower === "false") return cell.boolean(lower === "true");
      const match = grammar.exec(raw);
      if (match === null) return cell.text(raw);
      const [, sign, int = "", frac = "", exp = "0"] = match;
      const value = Number(`${sign}${int}.${frac || "0"}e${exp}`);
      const shortest = Math.abs(value).toExponential().replace(/e.*$/, "").replace(".", "");
      return significantDigits(shortest) === significantDigits(int + frac)
        ? cell.number(value)
        : cell.text(raw);
    };
    // a Lehmer generator, so the values are the same on every run
    let seed = 2026;
    const next = (count: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % count;
    };
    const alphabet = "0123456789-+.eE x";
    const samples = globalThis.Array.from({ length: 20000 }, () =>
      globalThis.Array.from({ length: 1 + next(20) }, () => alphabet[next(alphabet.length)]).join(
        "",
      ),
    );
    for (const raw of [...samples, "-", "-0", "0.0", "1e", "1e+", "1e-5", "-0e0", "9".repeat(16)]) {
      expect(inferCell(raw), raw).toEqual(reference(raw));
    }
    // long decimals (16 digits and more), which the classifier reads from
    // their digits without `Number`: printed doubles at every magnitude, the
    // same with a last digit nudged or a digit added (no longer the shortest
    // form), random digit strings, and integers about 2^53
    const unit = () => next(2147483647) / 2147483647;
    const randomDigits = (): string => {
      const sum = 15 + next(4);
      const digits = String(1 + next(9)) + Array.makeBy(sum - 1, () => String(next(10))).join("");
      const point = next(sum + 1);
      return point === sum
        ? digits
        : point === 0
          ? `0.${"0".repeat(next(4))}${digits}`
          : `${digits.slice(0, point)}.${digits.slice(point)}`;
    };
    const long = Array.flatten(
      Array.makeBy(12000, () => {
        const printed = String((next(2) === 0 ? -1 : 1) * unit() * 10 ** (next(34) - 12));
        return [printed, ...nudged(printed), `${printed}1`, `${printed}0`, randomDigits()];
      }),
    );
    const nearTwo53 = Array.makeBy(2000, (index) => String(2 ** 53 + index - 1000));
    // powers of two and the doubles either side of them, where the gap to the
    // next double up is twice the gap down (decimal.ts's ulpOf)
    const nearPowers = Array.makeBy(140, (index) => 2 ** (index - 70)).flatMap((point) =>
      [
        point,
        point * (1 + 2 ** -52),
        point * (1 - 2 ** -53),
        point * 3,
        point * (3 + 2 ** -51),
      ].map(String),
    );
    const mismatches = [
      ...long,
      ...nearTwo53,
      ...nearPowers,
      "0.10000000000000001",
      "9007199254740993",
    ].filter((raw) => !Equal.equals(inferCell(raw), reference(raw)));
    expect(mismatches.slice(0, 5)).toEqual([]);
    // with exactNumbers off, whatever the grammar matches is `Number` of it,
    // its digits held or not; anything else is as before
    const lossy = (raw: string): SheetCell =>
      grammar.test(raw) ? cell.number(Number(raw)) : reference(raw);
    const lossyMismatches = [...samples, ...long, ...nearTwo53, "0.10000000000000001"].filter(
      (raw) => !Equal.equals(inferCell(raw, { exactNumbers: Option.some(false) }), lossy(raw)),
    );
    expect(lossyMismatches.slice(0, 5)).toEqual([]);
  });

  it.effect("exactNumbers: false reads digits a double cannot hold as numbers", () =>
    Effect.gen(function* () {
      const csv = "id,x\n12345678901234567890,0.10000000000000001\n";
      expect(yield* readCsvRows(csv, { treatFirstRowAsHeader: Option.some(true) })).toEqual({
        headers: Option.some(["id", "x"]),
        rows: [["12345678901234567890", "0.10000000000000001"]],
      });
      expect(
        yield* readCsvRows(csv, {
          exactNumbers: Option.some(false),
          treatFirstRowAsHeader: Option.some(true),
        }),
      ).toEqual({
        headers: Option.some(["id", "x"]),
        rows: [[Number("12345678901234567890"), 0.1]],
      });
    }),
  );

  it.effect("types a column as every non-null value in it is typed, else as text", () =>
    Effect.gen(function* () {
      // a reference from per-cell inference: a column keeps a type only if all
      // its non-null values have it; a text column keeps nulls as blanks
      const pools = [
        ["1", "-2", "3.5", "1e3", "0", "", "12345678901234567890"],
        ["true", "false", "TRUE", ""],
        ["a", "b", "", "1"],
        ["", ""],
        ["7", "8", "9"],
      ];
      let seed = 11;
      const next = (count: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % count;
      };
      const rows = Array.makeBy(300, () => pools.map((pool) => pool[next(pool.length)] ?? ""));
      const csv = ["c0,c1,c2,c3,c4", ...rows.map((row) => row.join(","))].join("\n") + "\n";
      const doc = yield* makeCsvReader({ treatFirstRowAsHeader: Option.some(true) }).read(
        text(csv),
      );
      const read = firstWorksheet(doc)
        .rows.slice(1)
        .map((row) => cellsOf(row));
      const kinds = pools.map((_, index) => {
        const tags = Array.dedupe(
          rows.map((row) => inferCell(row[index] ?? "")._tag).filter((tag) => tag !== "CellBlank"),
        );
        return tags.length === 1 ? tags[0] : "CellText";
      });
      const expected = rows.map((row) =>
        row.map((raw, index) => {
          const inferred = inferCell(raw);
          if (Predicate.isTagged(inferred, "CellBlank")) return inferred;
          return kinds[index] === "CellText" ? cell.text(raw) : inferred;
        }),
      );
      expect(read).toEqual(expected);
    }),
  );

  it.effect("reads only plain decimals as numbers", () =>
    Effect.gen(function* () {
      expect(inferCell("007")).toEqual(cell.text("007"));
      const values = [
        "007",
        "02134",
        "0x1F",
        "0b11",
        "+1",
        " 12 ",
        "1.",
        ".5",
        "Infinity",
        "12345678901234567890",
        "1234567890.12345",
        "0",
        "-12.5",
        "1e3",
        "1000000000000000000000",
        "0.000123",
      ];
      expect((yield* readValues(values.join(",")))[0]).toEqual([
        "007",
        "02134",
        "0x1F",
        "0b11",
        "+1",
        " 12 ",
        "1.",
        ".5",
        "Infinity",
        "12345678901234567890",
        1234567890.12345,
        0,
        -12.5,
        1000,
        1e21,
        0.000123,
      ]);
    }),
  );

  it.effect("keeps a value a number only when a double holds its digits", () =>
    Effect.gen(function* () {
      const values = [
        "0.30000000000000004",
        "9007199254740992",
        "9007199254740993",
        "1e400",
        "7.10",
      ];
      expect((yield* readValues(values.join(",")))[0]).toEqual([
        0.30000000000000004,
        9007199254740992,
        "9007199254740993",
        "1e400",
        7.1,
      ]);
    }),
  );

  it.effect("booleans are case-insensitive and configurable", () =>
    Effect.gen(function* () {
      expect(yield* readValues("TRUE,False,yes\n")).toEqual([[true, false, "yes"]]);
      expect(
        yield* readValues("TRUE,true\n", { booleansCaseSensitive: Option.some(true) }),
      ).toEqual([["TRUE", true]]);
      expect(yield* readValues("yes,NO,true\n", { booleans: Option.some(["yes", "no"]) })).toEqual([
        [true, false, "true"],
      ]);
      expect(yield* readValues("true\n", { booleans: Option.some(false) })).toEqual([["true"]]);
    }),
  );

  it.effect("decimalChar, groupChar and percent", () =>
    Effect.gen(function* () {
      const options: CsvReaderOptions = {
        dialect: Option.some({ ...TsvDialect }),
        decimalChar: Option.some(","),
        groupChar: Option.some("."),
        percent: Option.some(true),
      };
      expect(yield* readValues("1.234,56\t1234,5\t12%\t7%\t1.23,4\t12,34.5\n", options)).toEqual([
        [1234.56, 1234.5, 0.12, 0.07, "1.23,4", "12,34.5"],
      ]);
      expect(yield* readValues('"1,234.56",12%\n', { groupChar: Option.some(",") })).toEqual([
        [1234.56, "12%"],
      ]);
    }),
  );

  it.effect("nullValues become blank cells", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader({
        nullValues: Option.some(["", "NA", "NULL"]),
        treatFirstRowAsHeader: Option.some(false),
      }).read(text("NA,NULL,,na\n"));
      expect(cellsOf(firstWorksheet(doc).rows[0]!).map((sheetCell) => sheetCell._tag)).toEqual([
        "CellBlank",
        "CellBlank",
        "CellBlank",
        "CellText",
      ]);
    }),
  );

  it.effect("column inference types a column by all its values", () =>
    Effect.gen(function* () {
      const input = "1,true,a,1\n2,false,,x\n,TRUE,b,3\n";
      expect(yield* readValues(input, { inference: Option.some("column") })).toEqual([
        [1, true, "a", "1"],
        [2, false, null, "x"],
        [null, true, "b", "3"],
      ]);
      expect(yield* readValues(input, { inference: Option.some("cell") })).toEqual([
        [1, true, "a", 1],
        [2, false, null, "x"],
        [null, true, "b", 3],
      ]);
      // the header row is excluded from inference
      expect(
        yield* readValues("id,ok\n1,true\n", {
          inference: Option.some("column"),
          treatFirstRowAsHeader: Option.some(true),
        }),
      ).toEqual([
        ["id", "ok"],
        [1, true],
      ]);
    }),
  );

  it.effect("by default the header row is sniffed and each column is typed as a whole", () =>
    Effect.gen(function* () {
      const expected = [
        ["id", "code", "n"],
        // `007` keeps the whole code column text, so `8` stays as written too
        [1, "007", 2.5],
        [2, "8", 3],
      ];
      expect(yield* defaultValues()).toEqual(expected);
      // an option forwarded as `none` means the default
      expect(
        yield* defaultValues({ treatFirstRowAsHeader: Option.none(), inference: Option.none() }),
      ).toEqual(expected);
      expect(yield* defaultValues({ inference: Option.some("cell") })).toEqual([
        ["id", "code", "n"],
        [1, "007", 2.5],
        [2, 8, 3],
      ]);
      expect((yield* defaultValues({ treatFirstRowAsHeader: Option.some(false) }))[1]).toEqual([
        "1",
        "007",
        "2.5",
      ]);
    }),
  );

  it.effect("header sniffing: a typed first row is data, an all-text file has no header", () =>
    Effect.gen(function* () {
      // no text first row: headerless numbers
      expect(yield* sniffedValues("1,2\n3,4\n")).toEqual([
        [1, 2],
        [3, 4],
      ]);
      // every column text: nothing tells a header apart, so the first row is data
      expect(yield* sniffedValues("name,city\nalice,paris\n")).toEqual([
        ["name", "city"],
        ["alice", "paris"],
      ]);
      // a blank in the first row: not a header, so the numbers make that column text
      expect(yield* sniffedValues("id,\n1,2\n")).toEqual([
        ["id", null],
        ["1", 2],
      ]);
      // one row: no data to compare against
      expect(yield* sniffedValues("a,b\n")).toEqual([["a", "b"]]);
      // an explicit setting overrides the sniff either way
      expect(
        yield* sniffedValues("1,2\n3,4\n", { treatFirstRowAsHeader: Option.some(true) }),
      ).toEqual([
        ["1", "2"],
        [3, 4],
      ]);
      expect(
        yield* sniffedValues("id,n\n1,2\n", { treatFirstRowAsHeader: Option.some(false) }),
      ).toEqual([
        ["id", "n"],
        ["1", "2"],
      ]);
    }),
  );

  it.effect("readStream yields rows", () =>
    Effect.gen(function* () {
      const readStream = yield* Effect.fromOption(
        makeCsvReader({ treatFirstRowAsHeader: Option.some(false) }).readStream,
      );
      const rows = yield* Stream.runCollect(readStream(text("a,b\nc,d\n")));
      expect([...rows]).toEqual([
        ["a", "b"],
        ["c", "d"],
      ]);
    }),
  );
});

// the grammar under test, on headerless input unless a test says otherwise
const scannedRows = (input: string, options?: Parameters<typeof scanCsv>[2]) =>
  Effect.gen(function* () {
    return (yield* scanCsv(input, undefined, {
      treatFirstRowAsHeader: Option.some(false),
      ...options,
    })).rows;
  });

describe("CSV scanner", () => {
  it.effect("quoted fields may contain separators, doubled quotes and line breaks", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows('a,"b,""c""\nd"\ne,f')).toEqual([
        ["a", 'b,"c"\nd'],
        ["e", "f"],
      ]);
    }),
  );

  it.effect("a wrapper inside an unquoted field is literal", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows('12" pizza,3\n6" sub,2\n')).toEqual([
        ['12" pizza', "3"],
        ['6" sub', "2"],
      ]);
      expect(yield* scannedRows('"a"b,c')).toEqual([["ab", "c"]]);
    }),
  );

  it.effect("quoteAnywhere: quoted and unquoted segments mix within a field", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows('x"y,z"w,""', { quoteAnywhere: Option.some(true) })).toEqual([
        ["xy,zw", ""],
      ]);
    }),
  );

  it.effect("an empty wrapper turns quoting off", () =>
    Effect.gen(function* () {
      const dialect = { ...StandardDialect, wrapper: "", doubleWrapper: "" };
      expect(
        (yield* scanCsv('"a,b"\n', dialect, { treatFirstRowAsHeader: Option.some(false) })).rows,
      ).toEqual([['"a', 'b"']]);
    }),
  );

  it.effect("multi-character separators are matched whole", () =>
    Effect.gen(function* () {
      const dialect = { ...StandardDialect, separator: "||" };
      expect(
        (yield* scanCsv("a|b||c\n|||\n", dialect, { treatFirstRowAsHeader: Option.some(false) }))
          .rows,
      ).toEqual([
        ["a|b", "c"],
        ["", "|"],
      ]);
    }),
  );

  it.effect("skipRows counts CRLF, LF and bare CR line endings", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows("junk\rmore\r\na,b\rc,d\r", { skipRows: Option.some(2) })).toEqual([
        ["a", "b"],
        ["c", "d"],
      ]);
    }),
  );

  it.effect("trimWhitespace keeps whitespace inside quotes", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows(' " a " , b \n', { trimWhitespace: Option.some(true) })).toEqual([
        [" a ", "b"],
      ]);
      expect(
        (yield* scanCsv('\t" a "\t\n', TsvDialect, {
          trimWhitespace: Option.some(true),
          treatFirstRowAsHeader: Option.some(false),
        })).rows,
      ).toEqual([["", " a ", ""]]);
    }),
  );

  it.effect("providedHeaders replace the header row", () =>
    Effect.gen(function* () {
      const table = yield* scanCsv("h1,h2\n1,2\n", undefined, {
        treatFirstRowAsHeader: Option.some(true),
        providedHeaders: Option.some(["x", "y"]),
      });
      expect(table).toEqual({ headers: Option.some(["x", "y"]), rows: [["1", "2"]] });
    }),
  );

  it.effect("ignores a leading byte order mark", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows("﻿a,b\n")).toEqual([["a", "b"]]);
    }),
  );

  it.effect("accepts LF, CRLF and bare CR line endings", () =>
    Effect.gen(function* () {
      expect(yield* scannedRows("a,b\r\nc,d\re,f\n")).toEqual([
        ["a", "b"],
        ["c", "d"],
        ["e", "f"],
      ]);
    }),
  );

  it.effect("skips blank and comment lines, trims, and skips leading rows", () =>
    Effect.gen(function* () {
      const input = "title line\n# a comment\n  \n a , b \n";
      expect(
        yield* scannedRows(input, {
          skipRows: Option.some(1),
          lineCommentMarker: Option.some("#"),
          trimWhitespace: Option.some(true),
        }),
      ).toEqual([["a", "b"]]);
      expect(yield* scannedRows("a\n\nb\n", { filterEmpty: Option.some(false) })).toEqual([
        ["a"],
        [""],
        ["b"],
      ]);
    }),
  );

  it.effect("uses the dialect separator", () =>
    Effect.gen(function* () {
      expect(
        (yield* scanCsv("a\tb,c\n", TsvDialect, { treatFirstRowAsHeader: Option.some(false) }))
          .rows,
      ).toEqual([["a", "b,c"]]);
    }),
  );

  it.effect("a TSV line of tabs is a row of empty fields, not a blank line", () =>
    Effect.gen(function* () {
      expect(
        (yield* scanCsv("a\tb\n\t\nc\td\n", TsvDialect, {
          treatFirstRowAsHeader: Option.some(false),
        })).rows,
      ).toEqual([
        ["a", "b"],
        ["", ""],
        ["c", "d"],
      ]);
    }),
  );

  it.effect("an unclosed quote fails with its line and column", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(scanCsv('a,b\nc,"d\ne\n'));
      expect(Result.isFailure(result)).toBe(true);
      assert(Result.isFailure(result));
      expect(result.failure.reason).toContain("closing quote");
      expect(result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(3), column: Option.some(0) })),
      );
    }),
  );

  it.effect("rejects rows with the wrong column count", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        scanCsv("a,b\n1\n", undefined, { treatFirstRowAsHeader: Option.some(true) }),
      );
      expect(Result.isFailure(result) && result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(1) })),
      );
    }),
  );

  it.effect("without headers, rows must match the first row's width", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(scanCsv("a,b\nc\n"));
      expect(Result.isFailure(result) && result.failure.reason).toBe(
        "Row 1 has 1 columns, expected 2",
      );
      expect(yield* scannedRows("a,b\nc\n", { allowVariableColumns: Option.some(true) })).toEqual([
        ["a", "b"],
        ["c"],
      ]);
    }),
  );

  it.effect("column-count errors report the source row", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        scanCsv('# note\n\na,"b\nc"\r\nd\n', undefined, { lineCommentMarker: Option.some("#") }),
      );
      expect(Result.isFailure(result) && result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(4) })),
      );
    }),
  );

  it.effect("validating column counts stays linear in the input", () =>
    Effect.gen(function* () {
      const body = Array.makeBy(2000, (index) => `${index},x${index},"q ${index}"`).join("\n");
      const csv = `a,b,c\n${body}\nlast,row,here\n`;
      // count every source position read, by the grammar or by a row-position
      // lookup (a counter, not `vi.spyOn`: recording each call's arguments
      // exhausts memory on the quadratic path)
      const charCodeAt = String.prototype.charCodeAt;
      let reads = 0;
      String.prototype.charCodeAt = function (this: string, index: number): number {
        reads++;
        return charCodeAt.call(this, index);
      };
      const table = yield* pipe(
        scanCsv(csv, undefined, { treatFirstRowAsHeader: Option.some(true) }),
        Effect.ensuring(
          Effect.sync(() => {
            String.prototype.charCodeAt = charCodeAt;
          }),
        ),
      );
      expect(table.rows).toHaveLength(2001);
      // linear: a few reads per character (about two today); the quadratic row
      // lookup this guards against made about a thousand
      expect(reads).toBeLessThan(10 * csv.length);
    }),
  );
});

const collect = (chunks: ReadonlyArray<string>, options?: Parameters<typeof scanCsvStream>[2]) =>
  Effect.result(
    Stream.runCollect(
      scanCsvStream(Stream.fromIterable(chunks), undefined, {
        treatFirstRowAsHeader: Option.some(false),
        ...options,
      }),
    ),
  );

const chunksOf = (source: string, size: number): ReadonlyArray<string> =>
  Array.makeBy(Math.ceil(source.length / size), (index) =>
    source.slice(index * size, (index + 1) * size),
  );
/** A scan's rows, or its failure's reason and position. */
const outcome = (
  result: Result.Result<ReadonlyArray<ReadonlyArray<string>>, DocumentParseError>,
):
  | { readonly rows: ReadonlyArray<ReadonlyArray<string>> }
  | Pick<DocumentParseError, "reason" | "position"> =>
  Result.match(result, {
    onSuccess: (rows) => ({ rows: [...rows] }),
    onFailure: ({ reason, position }) => ({ reason, position }),
  });
const scanWhole = (source: string, options: Parameters<typeof scanCsv>[2]) =>
  Effect.result(
    Effect.map(scanCsv(source, undefined, options), (scannedTable) => scannedTable.rows),
  );

/** A scan's rows, or its failure's reason. */
const scanOutcome = (result: Result.Result<ScannedTable, DocumentParseError>) =>
  Result.match(result, {
    onSuccess: (scannedTable): Result.Result<ReadonlyArray<ReadonlyArray<string>>, string> =>
      Result.succeed(scannedTable.rows),
    onFailure: (error) => Result.fail(error.reason),
  });

const sameRows = Array.makeEquivalence(Array.makeEquivalence(Equivalence.String));

/** Whether two scans have the same rows, or fail for the same reason. */
const sameOutcome = (
  left: Result.Result<ReadonlyArray<ReadonlyArray<string>>, string>,
  right: Result.Result<ReadonlyArray<ReadonlyArray<string>>, string>,
): boolean =>
  Result.isSuccess(left) && Result.isSuccess(right)
    ? sameRows(left.success, right.success)
    : Result.isFailure(left) && Result.isFailure(right) && left.failure === right.failure;

describe("CSV scanner fast path", () => {
  // `scanCsv` scans common dialects by hand (src/fast.ts) and anything else
  // with the grammar. `skipRows: 1` after a junk first line forces the
  // grammar on the same rows, so the two must agree: the same rows, or the
  // same failure.
  const dialects: ReadonlyArray<CsvDialect> = [
    StandardDialect,
    TsvDialect,
    { ...StandardDialect, separator: ";" },
    { ...StandardDialect, wrapper: "'", doubleWrapper: "''" },
    { ...StandardDialect, wrapper: "", doubleWrapper: "" },
  ];
  // a Lehmer generator, so the inputs are the same on every run
  let seed = 7;
  const next = (count: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % count;
  };
  const alphabet = ["a", "b", ",", ";", "\t", '"', "'", "\r", "\n", " ", "\r\n", "é"];
  const samples = [
    ...Array.makeBy(4000, () =>
      Array.makeBy(next(24), () => alphabet[next(alphabet.length)] ?? "").join(""),
    ),
    // records about as wide as the widest row literal (src/row.ts), and wider
    ...Array.makeBy(200, () =>
      Array.makeBy(3, () => Array.makeBy(28 + next(8), () => "a").join(",")).join(
        alphabet[7 + next(2)] ?? "\n",
      ),
    ),
  ];
  it.effect.each([true, false])("agrees with the grammar (filterEmpty: %s)", (filterEmpty) =>
    Effect.gen(function* () {
      const options = {
        allowVariableColumns: Option.some(true),
        filterEmpty: Option.some(filterEmpty),
      };
      const disagreements = yield* Effect.forEach(
        dialects.flatMap((dialect) => samples.map((source) => ({ dialect, source }))),
        ({ dialect, source }) =>
          Effect.gen(function* () {
            const fast = scanOutcome(yield* Effect.result(scanCsv(source, dialect, options)));
            const grammar = scanOutcome(
              yield* Effect.result(
                scanCsv(`junk\n${source}`, dialect, { ...options, skipRows: Option.some(1) }),
              ),
            );

            return sameOutcome(fast, grammar)
              ? []
              : [{ dialect: dialect.separator + dialect.wrapper, source, fast, grammar }];
          }),
        { concurrency: 1 },
      );
      expect(disagreements.flat().slice(0, 3)).toEqual([]);
    }),
  );

  it.effect("an unclosed quote still fails where the grammar says", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(scanCsv('a,b\n"open,c\n'));
      // the grammar's position: the end of the input, where the closing quote was due
      expect(Result.isFailure(result) && result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(2), column: Option.some(0) })),
      );
      expect(Result.isFailure(result) && result.failure.reason).toContain("Unclosed quoted field");
    }),
  );
});

/** A read's encoded document, or its failure's reason. */
const readOutcome = (options: CsvReaderOptions, csv: string) =>
  Effect.gen(function* () {
    return Result.match(
      yield* Effect.result(
        Effect.flatMap(makeCsvReader(options).read(text(csv)), (doc) => encodeDocument(doc)),
      ),
      {
        onSuccess: (doc) => ({ doc }),
        onFailure: (error) => ({
          reason: Predicate.isTagged(error, "DocumentParseError") ? error.reason : error.message,
        }),
      },
    );
  });

/** A general-path outcome with the junk line's offset taken out of its row numbers. */
const unshift = <O extends object>(value: O): O =>
  "reason" in value && Predicate.isString(value.reason)
    ? {
        ...value,
        reason: value.reason.replace(
          /^Row (\d+)/,
          (_match: string, name: string) => `Row ${Number(name) - 1}`,
        ),
      }
    : value;

describe("CSV reader fast path", () => {
  // `read` types rows in one pass (src/fused.ts) when it can, and otherwise
  // takes the general path; `skipRows: 1` after a junk first line forces the
  // general path on the same rows, so the two must give the same document,
  // or the same failure.
  let seed = 19;
  const next = (count: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % count;
  };
  const pools = [
    ["1", "2.5", "-3", "", "1e2"],
    ["true", "false", ""],
    ["a", "b c", '"q, r"', ""],
    ["1", "2", "x"],
    ["", ""],
    ["true", "1"],
    ["0.14285714285714285", "0.10000000000000001", "12345678901234567890", "1.50000000000000000"],
  ];
  const table = (): string => {
    // now and then a table wider than the widest row literal (src/row.ts)
    const width = next(10) === 0 ? 30 + next(6) : 1 + next(4);
    const columns = Array.makeBy(width, () => pools[next(pools.length)] ?? []);
    const header = next(2) === 0 ? [columns.map((_, index) => `h${index}`)] : [];
    const rows = Array.makeBy(next(6), () => {
      const row = columns.map((pool) => pool[next(pool.length)] ?? "");
      // now and then a row of another width
      return next(12) === 0 ? row.slice(1) : row;
    });
    return [...header, ...rows]
      .map((result) => result.join(","))
      .join(next(2) === 0 ? "\n" : "\r\n");
  };
  const optionSets: ReadonlyArray<CsvReaderOptions> = [
    {},
    { treatFirstRowAsHeader: Option.some(true) },
    { treatFirstRowAsHeader: Option.some(false) },
    { inference: Option.some("cell") },
    { inferTypes: Option.some(false) },
    { inferTypes: Option.some(false), treatFirstRowAsHeader: Option.some(true) },
    { allowVariableColumns: Option.some(true) },
    {
      allowVariableColumns: Option.some(true),
      treatFirstRowAsHeader: Option.some(true),
      inference: Option.some("cell"),
    },
    { exactNumbers: Option.some(false) },
    {
      exactNumbers: Option.some(false),
      inference: Option.some("cell"),
      treatFirstRowAsHeader: Option.some(false),
    },
  ];
  const decodeJson = Schema.decodeResult(Document);
  const toJson = Schema.encodeSync(Document);
  it.effect(
    "its documents, taken unchecked (worksheetOfTrustedRows), are what the schema accepts",
    () =>
      Effect.gen(function* () {
        // the reader builds its rows unchecked, so a row the schema would reject
        // would pass silently: a decode of each document's encoding checks every
        // cell, on both paths
        const tables = Array.makeBy(400, table);
        const reads = optionSets.flatMap((options) =>
          tables.flatMap((csv) =>
            [csv, `junk\n${csv}`].map((source, index) => ({
              options: index === 0 ? options : { ...options, skipRows: Option.some(1) },
              source,
            })),
          ),
        );
        const docs = (yield* Effect.forEach(
          reads,
          ({ options, source }) =>
            Effect.map(Effect.result(makeCsvReader(options).read(text(source))), (result) =>
              Result.isSuccess(result) ? [result.success] : [],
            ),
          { concurrency: 1 },
        )).flat();
        expect(docs.length).toBeGreaterThan(1000);
        const rejected = docs.filter((doc) => Result.isFailure(decodeJson(toJson(doc))));
        expect(rejected).toEqual([]);
      }),
  );

  it.effect("gives the general path's document or failure", () =>
    Effect.gen(function* () {
      const tables = Array.makeBy(1500, table);
      const cases = optionSets.flatMap((options) => tables.map((csv) => ({ options, csv })));
      const fast = yield* Effect.forEach(cases, ({ options, csv }) => readOutcome(options, csv), {
        concurrency: 1,
      });
      const general = (yield* Effect.forEach(
        cases,
        ({ options, csv }) => readOutcome({ ...options, skipRows: Option.some(1) }, `junk\n${csv}`),
        { concurrency: 1 },
      )).map(unshift);
      expect(fast).toEqual(general);
    }),
  );
});

/** A read's rows as plain values (a blank's `null`, a cell's value), or its failure's reason. */
const readValuesOutcome = (options: CsvReaderOptions, csv: string) =>
  Effect.gen(function* () {
    return Result.match(yield* Effect.result(makeCsvReader(options).read(text(csv))), {
      onSuccess: (doc) => ({
        rows: firstWorksheet(doc).rows.map((row) =>
          cellsOf(row).map((sheetCell) => ("value" in sheetCell ? sheetCell.value : null)),
        ),
      }),
      onFailure: (error) => ({ reason: error.reason }),
    });
  });

/** `readCsvRows`' header and rows as one list of rows, or its failure's reason. */
const rowsOutcome = (options: CsvReaderOptions, csv: string) =>
  Effect.gen(function* () {
    return Result.match(yield* Effect.result(readCsvRows(csv, options)), {
      onSuccess: ({ headers, rows }) => ({ rows: [...Option.toArray(headers), ...rows] }),
      onFailure: (error) => ({ reason: error.reason }),
    });
  });

/** Four rows of `w` numbers, integers and halves among them. */
const numberRows = (weight: number) =>
  Array.makeBy(4, (index) =>
    Array.makeBy(weight, (code) => (index * 41 + code) / 4 + (code % 2 === 0 ? 0 : 0.5)),
  );

/** Each row's values, a blank as an empty string. */
const rowsIn = (doc: Document) =>
  firstWorksheet(doc).rows.map((row) =>
    cellsOf(row).map((sheetCell) => ("value" in sheetCell ? sheetCell.value : "")),
  );

describe("CSV preview (maxRows)", () => {
  // pieces that stress what ends a record: quotes that open a field or don't,
  // each line break, blank and comment lines, an unclosed quote
  const PIECES = [
    "a",
    "b",
    ",",
    ",",
    "\t",
    '"',
    '""',
    '"x\ny"',
    "\n",
    "\n",
    "\r\n",
    "\r",
    " ",
    "#c",
  ];
  const inputs = globalThis.Array.from({ length: 600 }, (_, seed) => {
    let state = seed + 1;
    return globalThis.Array.from({ length: 4 + (seed % 24) }, () => {
      state = (state * 48271) % 2147483647;
      return PIECES[state % PIECES.length]!;
    }).join("");
  });

  const DIALECTS: ReadonlyArray<readonly [string, CsvReaderOptions]> = [
    ["default", {}],
    ["blank lines kept", { filterEmpty: Option.some(false) }],
    ["quote anywhere", { quoteAnywhere: Option.some(true) }],
    ["skipRows", { skipRows: Option.some(1) }],
    ["comments", { lineCommentMarker: Option.some("#") }],
    ["TSV", { dialect: Option.some(TsvDialect) }],
  ];

  it.effect.each(DIALECTS)("reads the first rows of a full read (%s)", ([_, dialect]) =>
    Effect.gen(function* () {
      const options = {
        ...dialect,
        inferTypes: Option.some(false),
        treatFirstRowAsHeader: Option.some(false),
        allowVariableColumns: Option.some(true),
      };
      const checked = yield* Effect.forEach(
        inputs,
        (input) =>
          Effect.gen(function* () {
            const full = yield* Effect.option(makeCsvReader(options).read(text(input)));
            if (Option.isNone(full)) return 0;
            const all = rowsIn(full.value);
            yield* Effect.forEach(
              [0, 1, 2, 3, all.length],
              (maxRows) =>
                Effect.gen(function* () {
                  const preview = yield* makeCsvReader({
                    ...options,
                    maxRows: Option.some(maxRows),
                  }).read(text(input));
                  expect([input, maxRows, rowsIn(preview), isTruncated(preview)]).toEqual([
                    input,
                    maxRows,
                    all.slice(0, maxRows),
                    all.length > maxRows,
                  ]);
                }),
              { concurrency: 1, discard: true },
            );

            return 1;
          }),
        { concurrency: 1 },
      );
      expect(checked.filter((count) => count === 1).length).toBeGreaterThan(100);
    }),
  );

  // records that end just before, on and just after the first window (64 KiB) of the input
  const EDGES: ReadonlyArray<readonly [string, CsvReaderOptions, string]> = [
    ["default", {}, "\n"],
    ["CRLF", {}, "\r\n"],
    ["comments", { lineCommentMarker: Option.some("##") }, "\n"],
  ];
  it.effect.each(EDGES)(
    "agrees across the edge of its window, for text and bytes (%s)",
    ([_, options, eol]) =>
      Effect.forEach(
        Array.range(65_520, 65_540),
        (width) =>
          Effect.gen(function* () {
            const reader = makeCsvReader({
              ...options,
              inferTypes: Option.some(false),
              maxRows: Option.some(1),
            });
            const field = `${"x".repeat(width - 3)}é`;
            const tails = [
              ["", false],
              ["##c", !("lineCommentMarker" in options)],
              ["é", true],
            ] as const;
            yield* Effect.forEach(
              tails,
              ([tail, more]) =>
                Effect.gen(function* () {
                  const input = `${field}${eol}${tail}`;
                  const docs = [
                    yield* reader.read(text(input)),
                    yield* reader.read(bytes(new TextEncoder().encode(input))),
                  ];
                  expect(
                    docs.map((doc) => [rowsIn(doc)[0]?.[0] === field, isTruncated(doc)]),
                  ).toEqual([
                    [true, more],
                    [true, more],
                  ]);
                }),
              { concurrency: 1, discard: true },
            );
          }),
        { concurrency: 1, discard: true },
      ),
  );

  it.effect("decodes only what the records need of a large byte input", () =>
    Effect.gen(function* () {
      const data = new TextEncoder().encode("a,b\n1,2\n".repeat(1_000_000));
      const taken = vi.spyOn(data, "subarray");
      const doc = yield* makeCsvReader({ maxRows: Option.some(2) }).read(bytes(data));
      expect(isTruncated(doc)).toBe(true);
      expect(taken.mock.calls.every(([, to]) => to !== undefined && to < 100_000)).toBe(true);
    }),
  );

  it.effect("reports a malformed record among the first ones, and ignores one after them", () =>
    Effect.gen(function* () {
      const reader = makeCsvReader({ maxRows: Option.some(1) });
      const open = text('"open\nb\n');
      const failed = yield* Effect.flip(reader.read(open));
      const full = yield* Effect.flip(makeCsvReader().read(open));
      expect(failed.position).toEqual(full.position);
      expect(isTruncated(yield* reader.read(text('a\n"open\n')))).toBe(true);
    }),
  );
});

describe("readCsvRows", () => {
  // the scan copies a row by a literal of its width up to 32, and slices a
  // wider one (src/row.ts); rows of numbers have literals of their own
  it.effect.each(Array.makeBy(40, (index) => index + 1))(
    "copies a row of width %i out of the scan",
    (weight) =>
      Effect.gen(function* () {
        // rows of numbers, then a wider one and a narrower one
        const expected = [
          ...numberRows(weight),
          [...Array.makeBy(weight, () => 1.25), 7],
          Array.makeBy(weight - 1, (index) => index + 0.75),
        ].filter(Array.isArrayNonEmpty);
        const csv = expected.map((row) => row.join(",")).join("\n");
        const options = {
          treatFirstRowAsHeader: Option.some(false),
          allowVariableColumns: Option.some(true),
        };
        expect((yield* readCsvRows(csv, options)).rows).toEqual(expected);
        const doc = yield* makeCsvReader(options).read(text(csv));
        expect(firstWorksheet(doc).rows.map(rowCellsOf)).toEqual(expected);
        // a CSV document's rows are plain rows
        expect(firstWorksheet(doc).rows.every(isPlainRow)).toBe(true);
        const words = Array.makeBy(weight, (index) => `w${index}`);
        const scanned = yield* scanCsv(`${words.join(",")}\n${words.join(",")}\n`);
        expect(scanned.rows).toEqual([words, words]);
      }),
  );

  it.effect("reads a header and typed values", () =>
    Effect.gen(function* () {
      expect(yield* readCsvRows("name,age,member\nada,36,true\nbob,,false\n")).toEqual({
        headers: Option.some(["name", "age", "member"]),
        rows: [
          ["ada", 36, true],
          ["bob", null, false],
        ],
      });
    }),
  );

  it.effect("keeps every value a string with inferTypes off", () =>
    Effect.gen(function* () {
      expect(
        yield* readCsvRows("a,b\n1,\n", {
          inferTypes: Option.some(false),
          treatFirstRowAsHeader: Option.some(true),
        }),
      ).toEqual({ headers: Option.some(["a", "b"]), rows: [["1", ""]] });
    }),
  );

  it.effect("types a column as read does: a column with text in it is text", () =>
    Effect.gen(function* () {
      expect(
        yield* readCsvRows("1\n2\nx\n", { treatFirstRowAsHeader: Option.some(false) }),
      ).toEqual({
        headers: Option.none(),
        rows: [["1"], ["2"], ["x"]],
      });
      expect(
        yield* readCsvRows("1\n2\nx\n", {
          treatFirstRowAsHeader: Option.some(false),
          inference: Option.some("cell"),
        }),
      ).toEqual({ headers: Option.none(), rows: [[1], [2], ["x"]] });
    }),
  );

  it.effect("takes provided headers and the reader's null and boolean spellings", () =>
    Effect.gen(function* () {
      expect(
        yield* readCsvRows("1,yes\nNA,no\n", {
          providedHeaders: Option.some(["n", "ok"]),
          nullValues: Option.some(["NA"]),
          booleans: Option.some(["yes", "no"]),
        }),
      ).toEqual({
        headers: Option.some(["n", "ok"]),
        rows: [
          [1, true],
          [null, false],
        ],
      });
    }),
  );

  it.effect("reads full-precision floats, and keeps text a double cannot hold", () =>
    Effect.gen(function* () {
      const { rows } = yield* readCsvRows(
        "x,y\n0.14285714285714285,1\n0.30000000000000004,12345678901234567890\n",
      );
      expect(rows).toEqual([
        [0.14285714285714285, "1"],
        [0.30000000000000004, "12345678901234567890"],
      ]);
    }),
  );

  it.effect("fails as read does", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(readCsvRows('a,b\n"open\n'));
      expect(Result.isFailure(result) && result.failure.reason).toContain("Unclosed quoted field");
    }),
  );

  // the same tables and options as the reader's fast-path test, with long decimals among them
  let seed = 23;
  const next = (count: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % count;
  };
  const pools = [
    ["1", "2.5", "-3", "", "1e2"],
    ["true", "false", ""],
    ["a", "b c", '"q, r"', ""],
    ["1", "2", "x"],
    ["", ""],
    ["true", "1"],
    ["0.14285714285714285", "0.10000000000000001", "-71.42857142857143", ""],
    ["9007199254740993", "12", "1.50"],
  ];
  const table = (): string => {
    // now and then a table wider than the widest row literal (src/row.ts)
    const width = next(10) === 0 ? 30 + next(6) : 1 + next(4);
    const columns = Array.makeBy(width, () => pools[next(pools.length)] ?? []);
    const header = next(2) === 0 ? [columns.map((_, index) => `h${index}`)] : [];
    const rows = Array.makeBy(next(6), () => {
      const row = columns.map((pool) => pool[next(pool.length)] ?? "");
      return next(12) === 0 ? row.slice(1) : row;
    });
    return [...header, ...rows]
      .map((result) => result.join(","))
      .join(next(2) === 0 ? "\n" : "\r\n");
  };
  const optionSets: ReadonlyArray<CsvReaderOptions> = [
    {},
    { treatFirstRowAsHeader: Option.some(true) },
    { treatFirstRowAsHeader: Option.some(false) },
    { inference: Option.some("cell") },
    { inferTypes: Option.some(false) },
    { inferTypes: Option.some(false), treatFirstRowAsHeader: Option.some(true) },
    { allowVariableColumns: Option.some(true) },
    {
      allowVariableColumns: Option.some(true),
      treatFirstRowAsHeader: Option.some(true),
      inference: Option.some("cell"),
    },
    { providedHeaders: Option.some(["p", "q", "r", "s"]), allowVariableColumns: Option.some(true) },
    { exactNumbers: Option.some(false) },
    { exactNumbers: Option.some(false), inference: Option.some("cell") },
  ];
  it.effect("gives read's values, by its one-pass path and its general one", () =>
    Effect.gen(function* () {
      const tables = Array.makeBy(1500, table);
      const cases = optionSets.flatMap((options) => tables.map((csv) => ({ options, csv })));
      const rows = yield* Effect.forEach(cases, ({ options, csv }) => rowsOutcome(options, csv), {
        concurrency: 1,
      });
      expect(rows).toEqual(
        yield* Effect.forEach(cases, ({ options, csv }) => readValuesOutcome(options, csv), {
          concurrency: 1,
        }),
      );
      // `skipRows: 1` after a junk line forces the general path on the same rows
      const general = (yield* Effect.forEach(
        cases,
        ({ options, csv }) => rowsOutcome({ ...options, skipRows: Option.some(1) }, `junk\n${csv}`),
        { concurrency: 1 },
      )).map(unshift);
      expect(general).toEqual(rows);
    }),
  );
});

describe("CSV stream scanner", () => {
  it.effect("rows may be split across chunks anywhere", () =>
    Effect.gen(function* () {
      const result = yield* collect(['a,"b', '\n""c"', '""\r', "\nd,e"]);
      expect(Result.isSuccess(result) && [...result.success]).toEqual([
        ["a", 'b\n"c"'],
        ["d", "e"],
      ]);
    }),
  );

  it.effect("emits rows before the stream ends", () =>
    Effect.gen(function* () {
      const first = yield* pipe(
        Stream.concat(Stream.make("a,b\n"), Stream.never),
        (state) => scanCsvStream(state, undefined, { treatFirstRowAsHeader: Option.some(false) }),
        Stream.take(1),
        Stream.runCollect,
      );
      expect([...first]).toEqual([["a", "b"]]);
    }),
  );

  it.effect("skips the header row and validates column counts", () =>
    Effect.gen(function* () {
      const ok = yield* collect(["h1,h2\n1,", "2\n"], { treatFirstRowAsHeader: Option.some(true) });
      expect(Result.isSuccess(ok) && [...ok.success]).toEqual([["1", "2"]]);
      const bad = yield* collect(["h1,h2\n1\n"], { treatFirstRowAsHeader: Option.some(true) });
      expect(Result.isFailure(bad) && bad.failure._tag).toBe("DocumentParseError");
    }),
  );

  it.effect("emits the rows before a bad one, then fails at it, within one chunk", () =>
    Effect.gen(function* () {
      const seen: Array<ReadonlyArray<string>> = [];
      const result = yield* Effect.result(
        Stream.runForEach(
          scanCsvStream(Stream.make("h1,h2\n1,2\n3,4\n5\n6,7\n"), undefined, {
            treatFirstRowAsHeader: Option.some(true),
          }),
          (row) => Effect.sync(() => seen.push(row)),
        ),
      );
      expect(seen).toEqual([
        ["1", "2"],
        ["3", "4"],
      ]);
      expect(Result.isFailure(result) && result.failure.reason).toBe(
        "Row 3 has 1 columns, expected 2",
      );
    }),
  );

  it.effect("a stream failing its header check emits nothing", () =>
    Effect.gen(function* () {
      const result = yield* collect(["a,a\n1,2\n"], {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      expect(outcome(result)).toEqual({
        reason: 'Header "a" appears in columns 1 and 2',
        position: Option.some(SourcePosition.make({ row: Option.some(0), column: Option.some(1) })),
      });
    }),
  );

  it.effect("skipRows drops physical lines across chunk boundaries", () =>
    Effect.gen(function* () {
      const result = yield* collect(["junk", " line\nmore\na,b\n"], { skipRows: Option.some(2) });
      expect(Result.isSuccess(result) && [...result.success]).toEqual([["a", "b"]]);
    }),
  );

  it.effect("skipRows counts bare CR and CRLF split across chunks", () =>
    Effect.gen(function* () {
      const result = yield* collect(["junk\r", "\nmore\r", "a,b\r", "\nc,d\n"], {
        skipRows: Option.some(2),
      });
      expect(Result.isSuccess(result) && [...result.success]).toEqual([
        ["a", "b"],
        ["c", "d"],
      ]);
    }),
  );

  it.effect("syntax errors carry their source position", () =>
    Effect.gen(function* () {
      const result = yield* collect(["x\n", "a,b\nc,", '"d\ne\n'], { skipRows: Option.some(1) });
      expect(Result.isFailure(result) && result.failure.reason).toBe(
        "Unclosed quoted field: expected a closing quote",
      );
      expect(Result.isFailure(result) && result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(4), column: Option.some(0) })),
      );
    }),
  );

  it.effect("column-count errors report the source row", () =>
    Effect.gen(function* () {
      const result = yield* collect(['a,"b\nc"\n\n', "d\n"]);
      expect(Result.isFailure(result) && result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(3) })),
      );
    }),
  );

  it.effect("providedHeaders replace the header row and set the width", () =>
    Effect.gen(function* () {
      const result = yield* collect(["h\n1,2\n"], {
        treatFirstRowAsHeader: Option.some(true),
        providedHeaders: Option.some(["x", "y"]),
      });
      expect(Result.isSuccess(result) && [...result.success]).toEqual([["1", "2"]]);
    }),
  );

  it.effect("the compiled row grammar agrees with the whole-text scan at every chunk size", () =>
    Effect.gen(function* () {
      const source = ' a , "b ""q"" \r\nc" ,d\n# note\n\n e,"f",g \r1,"x\ny",3\n';
      const optionSets: ReadonlyArray<CsvReaderOptions> = [
        {},
        { trimWhitespace: Option.some(true), lineCommentMarker: Option.some("#") },
        {
          filterEmpty: Option.some(false),
          allowVariableColumns: Option.some(true),
          quoteAnywhere: Option.some(true),
        },
      ];
      // sizes repeat: a later run reuses the memoized compiled parser
      const sizes = [1, 2, 3, 7, source.length, 1, source.length];
      const pairs = yield* Effect.forEach(
        optionSets.flatMap((options) => sizes.map((size) => ({ options, size }))),
        ({ options, size }) =>
          Effect.gen(function* () {
            return {
              whole: outcome(yield* scanWhole(source, options)),
              streamed: outcome(yield* collect(chunksOf(source, size), options)),
            };
          }),
        { concurrency: "unbounded" },
      );
      expect(pairs.map((pair) => pair.streamed)).toEqual(pairs.map((pair) => pair.whole));
    }),
  );

  it.effect("a syntax error matches the whole-text scan at every chunk size", () =>
    Effect.gen(function* () {
      const source = 'a,b\nc,"d\ne,f\n';
      const whole = outcome(yield* scanWhole(source, undefined));
      expect(whole).toHaveProperty("reason", "Unclosed quoted field: expected a closing quote");
      const streamed = yield* Effect.forEach(
        [1, 2, 5, 64],
        (size) => Effect.map(collect(chunksOf(source, size)), outcome),
        { concurrency: "unbounded" },
      );
      expect(streamed).toEqual([whole, whole, whole, whole]);
    }),
  );

  it.effect("ignores a leading byte order mark", () =>
    Effect.gen(function* () {
      const result = yield* collect(["", "﻿a,b\n"]);
      expect(Result.isSuccess(result) && [...result.success]).toEqual([["a", "b"]]);
    }),
  );
});

const sheet = (rows: ReadonlyArray<ReadonlyArray<SheetCell>>) =>
  trustAs<CsvFeature>(document([worksheet("Sheet1", rows)]));
const written = (rows: ReadonlyArray<ReadonlyArray<SheetCell>>, options?: CsvWriterOptions) =>
  Effect.gen(function* () {
    const out = yield* makeCsvWriter(options).write(sheet(rows));

    return Predicate.isTagged(out, "Text") ? out.text : "";
  });

/** The reason the CSV writer fails `rows` under `options`, if it fails. */
const failure = (rows: ReadonlyArray<ReadonlyArray<SheetCell>>, options: CsvWriterOptions) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(makeCsvWriter(options).write(sheet(rows)));

    return Result.isFailure(result) ? result.failure.reason : undefined;
  });

describe("CSV writer", () => {
  it.effect("round-trips through reader -> writer", () =>
    Effect.gen(function* () {
      const input = "product,price\nLaptop,999.99\nMouse,24.99\n";
      const doc = yield* makeCsvReader().read(text(input));
      const out = yield* makeCsvWriter().write(doc);
      expect(out._tag).toBe("Text");
      assert(Predicate.isTagged(out, "Text"));
      expect(out.text).toBe(input);
    }),
  );

  it.effect("round-trips fields containing quotes and line breaks", () =>
    Effect.gen(function* () {
      const doc = document([worksheet("Sheet1", [[cell.text('say "hi"\nthere'), cell.text("x")]])]);
      const out = yield* makeCsvWriter().write(trustAs<CsvFeature>(doc));
      const back = yield* makeCsvReader().read(out);
      expect(cellsOf(firstWorksheet(back).rows[0]!)).toEqual([
        cell.text('say "hi"\nthere'),
        cell.text("x"),
      ]);
    }),
  );

  it.effect("writes a sparse worksheet's gaps as empty fields and empty lines", () =>
    Effect.gen(function* () {
      const ws = new Worksheet({
        name: "S",
        columns: [],
        rows: [
          new SheetRow({ index: 0, cells: [undefined, undefined, cell.text("c")] }),
          new SheetRow({ index: 2, cells: [cell.number(1)] }),
        ],
        merges: [],
      });
      const out = yield* makeCsvWriter().write(trustAs<CsvFeature>(document([ws])));
      assert(Predicate.isTagged(out, "Text"));
      expect(out.text).toBe(",,c\n\n1\n");
      const padded = yield* makeCsvWriter({ padRows: Option.some(true) }).write(
        trustAs<CsvFeature>(document([ws])),
      );
      assert(Predicate.isTagged(padded, "Text"));
      expect(padded.text).toBe(",,c\n,,\n1,,\n");
    }),
  );

  it.effect("a worksheet whose gaps expand past maxFields fails before rendering", () =>
    Effect.gen(function* () {
      const far = new Worksheet({
        name: "Far",
        columns: [],
        rows: [sparseRow(1_048_575, [[16_383, cell.text("z")]])],
        merges: [],
      });
      // ragged: a million empty lines and 16 384 fields fit the default budget
      const error = yield* Effect.flip(
        makeCsvWriter({ maxFields: Option.some(1_000_000) }).write(
          trustAs<CsvFeature>(document([far])),
        ),
      );
      expect(error).toMatchObject({ _tag: "DocumentWriteError", format: "csv" });
      expect(error.reason).toContain("maxFields");
      // padded to a rectangle it is 17 billion fields, past the default
      const padded = yield* Effect.flip(
        makeCsvWriter({ padRows: Option.some(true) }).write(trustAs<CsvFeature>(document([far]))),
      );
      expect(padded.reason).toContain("maxFields");
    }),
  );

  it.effect("a streamed row wider than maxFields fails the stream", () =>
    Effect.gen(function* () {
      const wide = sparseRow(0, [[20, cell.text("z")]]);
      const result = yield* Effect.result(
        Stream.runCollect(renderCsvStream(Stream.make(wide), { maxFields: Option.some(10) })),
      );
      assert(Result.isFailure(result));
      expect(result.failure).toMatchObject({ _tag: "DocumentWriteError" });
    }),
  );

  it.effect("quotes fields containing the separator", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader().read(text('a,"b,c"\n'));
      const out = yield* makeCsvWriter().write(doc);
      assert(Predicate.isTagged(out, "Text"));
      expect(out.text).toBe('a,"b,c"\n');
    }),
  );

  it.effect("keeps rows holding a single blank cell", () =>
    Effect.gen(function* () {
      const rows = ["a", "", "b", "", "c"].map((value) => [
        value === "" ? cell.blank() : cell.text(value),
      ]);
      const out = yield* written(rows);
      expect(out).toBe('a\n""\nb\n""\nc\n');
      expect(firstWorksheet(yield* makeCsvReader().read(text(out))).rows).toHaveLength(5);
      expect(renderTable([["a"], [""]])).toBe('a\n""\n');
    }),
  );

  it.effect("writes NaN and the infinities as text, as pandas does", () =>
    Effect.gen(function* () {
      expect([Number.NaN, Infinity, -Infinity].map(formatCsvNumber)).toEqual([
        "NaN",
        "Infinity",
        "-Infinity",
      ]);
      const out = yield* written([
        [cell.number(Number.NaN), cell.number(Infinity), cell.number(-Infinity)],
      ]);
      expect(out).toBe("NaN,Infinity,-Infinity\n");
      // they read back as text: the strict number grammar never accepts them
      expect(firstWorksheet(yield* makeCsvReader().read(text(out))).rows.map(cellsOf)[0]).toEqual([
        cell.text("NaN"),
        cell.text("Infinity"),
        cell.text("-Infinity"),
      ]);
    }),
  );

  it.effect("writes numbers as shortest round-trip decimals", () =>
    Effect.gen(function* () {
      expect([1e21, -1.5e-7, 0.1, 123.456, -0, 2 ** 70].map(formatCsvNumber)).toEqual([
        "1000000000000000000000",
        "-0.00000015",
        "0.1",
        "123.456",
        "0",
        "1180591620717411300000",
      ]);
      expect(yield* written([[cell.number(1e21)]])).toBe("1000000000000000000000\n");
      expect(
        yield* written([[cell.number(1.5)]], {
          formatNumber: Option.some((count) => count.toFixed(2)),
        }),
      ).toBe("1.50\n");
    }),
  );

  it.effect("quotes fields with edge whitespace or a leading comment marker", () =>
    Effect.gen(function* () {
      const row = [cell.text(" a"), cell.text("b "), cell.text("#c"), cell.text("d#")];
      expect(yield* written([row])).toBe('" a","b ",#c,d#\n');
      expect(yield* written([row], { lineCommentMarker: Option.some("#") })).toBe(
        '" a","b ","#c",d#\n',
      );
    }),
  );

  it.effect("formula-like text is escaped and quoted by default", () =>
    Effect.gen(function* () {
      const row = [
        cell.text('=HYPERLINK("x")'),
        cell.text("+1"),
        cell.text("-a"),
        cell.text("@b"),
        cell.text("\tc"),
        cell.text("\rd"),
        cell.number(-1),
        cell.text("ok"),
      ];
      const escaped = `"'=HYPERLINK(""x"")","'+1","'-a","'@b","'\tc","'\rd",-1,ok\n`;
      expect(yield* written([row])).toBe(escaped);
      // an explicit opt-in agrees with the default
      expect(yield* written([row], { escapeFormulae: Option.some(true) })).toBe(escaped);
    }),
  );

  it.effect("escapes each formula-leading character: =, +, -, @, tab and CR", () =>
    Effect.gen(function* () {
      const prefixes = ["=", "+", "-", "@", "\t", "\r"];
      const outs = yield* Effect.forEach(
        prefixes,
        (prefix) => written([[cell.text(`${prefix}cmd()`)]]),
        { concurrency: "unbounded" },
      );
      expect(outs).toEqual(prefixes.map((prefix) => `"'${prefix}cmd()"\n`));
      // a field that merely holds one is untouched
      expect(yield* written([[cell.text("a=b"), cell.text("c-d"), cell.text(" e")]])).toBe(
        'a=b,c-d," e"\n',
      );
    }),
  );

  it.effect("escapeFormulae: Option.some(false) opts out for raw round-tripping", () =>
    Effect.gen(function* () {
      const row = [
        cell.text('=HYPERLINK("x")'),
        cell.text("+1"),
        cell.text("-a"),
        cell.text("@b"),
        cell.text("\tc"),
        cell.number(-1),
        cell.text("ok"),
      ];
      expect(yield* written([row], { escapeFormulae: Option.some(false) })).toBe(
        '"=HYPERLINK(""x"")",+1,-a,@b,"\tc",-1,ok\n',
      );
    }),
  );

  it.effect("renderCsvStream escapes formulae by default and honours the opt-out", () =>
    Effect.gen(function* () {
      const rows = [[cell.text("=1+1")], [cell.text("plain")]];
      const collectChunks = (options?: CsvWriterOptions) =>
        Stream.runCollect(
          renderCsvStream(
            Stream.fromIterable(rows.map((cells, index) => sheetRow(index, cells))),
            options,
          ),
        );
      expect([...(yield* collectChunks())]).toEqual([`"'=1+1"\n`, "plain\n"]);
      expect([...(yield* collectChunks({ escapeFormulae: Option.some(false) }))]).toEqual([
        "=1+1\n",
        "plain\n",
      ]);
    }),
  );

  it.effect("quoting modes", () =>
    Effect.gen(function* () {
      const row = [cell.text("a"), cell.number(1), cell.boolean(true), cell.blank()];
      expect(yield* written([row], { quoting: Option.some("all") })).toBe('"a","1","true",""\n');
      expect(yield* written([row], { quoting: Option.some("nonNumeric") })).toBe(
        '"a",1,"true",""\n',
      );
      expect(yield* written([row], { quoting: Option.some("none") })).toBe("a,1,true,\n");
      const result = yield* Effect.result(
        makeCsvWriter({ quoting: Option.some("none") }).write(sheet([[cell.text("a,b")]])),
      );
      expect(Result.isFailure(result) && result.failure.reason).toBe(
        "Row 0 has a field that needs quotes and cannot be written without quoting",
      );
    }),
  );

  it.effect("escapeChar escapes the wrapper instead of doubling it", () =>
    Effect.gen(function* () {
      const row = [cell.text('say "hi"'), cell.text("plain"), cell.number(1)];
      expect(yield* written([row], { escapeChar: Option.some("\\") })).toBe(
        '"say \\"hi\\"",plain,1\n',
      );
      expect(
        yield* written([row], { escapeChar: Option.some("\\"), quoting: Option.some("all") }),
      ).toBe('"say \\"hi\\"","plain","1"\n');
      // a reader that takes `\"` for a wrapper reads every field back as written
      const tricky = [cell.text('"'), cell.text('a"",b'), cell.text('x"\ny'), cell.text("z")];
      const out = yield* written([tricky], { escapeChar: Option.some("\\") });
      const back = yield* makeCsvReader({
        dialect: Option.some({ ...StandardDialect, doubleWrapper: '\\"' }),
        inferTypes: Option.some(false),
      }).read(text(out));
      expect(firstWorksheet(back).rows).toHaveLength(1);
      expect(cellsOf(firstWorksheet(back).rows[0]!)).toEqual(tricky);
    }),
  );

  it.effect("escapeChar fails on a field holding the escape character", () =>
    Effect.gen(function* () {
      // `x\` would close as `"x\"`, which an escape-aware reader leaves unclosed
      const values = ["x\\", 'a\\"b', "C:\\tmp"];
      const reasons = yield* Effect.forEach(
        values,
        (value) => failure([[cell.text(value)]], { escapeChar: Option.some("\\") }),
        { concurrency: "unbounded" },
      );
      expect(reasons).toEqual(
        values.map(
          () =>
            "Row 0 has a field holding the escape character, which cannot be written unambiguously",
        ),
      );
    }),
  );

  it.effect("escapeChar does not let quoting none write separators or line breaks", () =>
    Effect.gen(function* () {
      // escaped in place, `a\,=cmd()` would be a new `=cmd()` cell to a naive reader
      const options: CsvWriterOptions = {
        escapeChar: Option.some("\\"),
        quoting: Option.some("none"),
        escapeFormulae: Option.some(true),
      };
      const values = ["a,=cmd()", "a\n=cmd()", 'a"b'];
      const reasons = yield* Effect.forEach(
        values,
        (value) => failure([[cell.text(value), cell.text("z")]], options),
        { concurrency: "unbounded" },
      );
      expect(reasons).toEqual(
        values.map(
          () => "Row 0 has a field that needs quotes and cannot be written without quoting",
        ),
      );
      expect(yield* failure([[cell.blank()]], options)).toBe(
        "Row 0 is a single empty field and cannot be written without quoting",
      );
    }),
  );

  it.effect("escapeChar must be one character other than the separator or wrapper", () =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach(
        ["", "\\\\", ",", '"', "\n"],
        (escapeChar) =>
          Effect.result(
            makeCsvWriter({ escapeChar: Option.some(escapeChar) }).write(sheet([[cell.text("a")]])),
          ),
        { concurrency: 1 },
      );
      expect(results.map(Result.isFailure)).toEqual([true, true, true, true, true]);
      const streamed = yield* Effect.result(
        Stream.runCollect(
          renderCsvStream(Stream.make(sheetRow(0, [cell.text("a")])), {
            escapeChar: Option.some(","),
          }),
        ),
      );
      expect(Result.isFailure(streamed) && streamed.failure.reason).toBe(
        "escapeChar must differ from the separator, the wrapper and line breaks",
      );
    }),
  );

  it.effect("line breaks come from the dialect", () =>
    Effect.gen(function* () {
      expect(
        yield* written([[cell.text("a")], [cell.text("b")]], {
          dialect: Option.some(Rfc4180Dialect),
        }),
      ).toBe("a\r\nb\r\n");
    }),
  );

  it.effect("bom, headers and padRows", () =>
    Effect.gen(function* () {
      const rows = [[cell.text("a")], [cell.text("b"), cell.text("c"), cell.text("d")]];
      expect(
        yield* written(rows, {
          bom: Option.some(true),
          headers: Option.some(["x", "y"]),
          padRows: Option.some(true),
        }),
      ).toBe("﻿x,y,\na,,\nb,c,d\n");
      expect(yield* written([], { headers: Option.some(["x"]) })).toBe("x\n");
    }),
  );

  it.effect("pads a sheet of many rows without overflowing the stack", () =>
    Effect.gen(function* () {
      const rows = globalThis.Array.from({ length: 300_000 }, (_, index) => [cell.number(index)]);
      const out = yield* makeCsvWriter({ padRows: Option.some(true) }).write(
        trustAs<CsvFeature>(document([worksheet("S", rows)])),
      );
      expect(Predicate.isTagged(out, "Text") && out.text.split("\n").length).toBe(300_001);
    }),
  );

  test("renderField quotes only a field that needs it, as the minimal mode does", () => {
    expect(
      ["plain", "a,b", 'say "hi"', "two\nlines", "cr\r", " edge", "edge\u00a0", ""].map((field) =>
        renderField(field, StandardDialect),
      ),
    ).toEqual([
      "plain",
      '"a,b"',
      '"say ""hi"""',
      '"two\nlines"',
      '"cr\r"',
      '" edge"',
      '"edge\u00a0"',
      "",
    ]);
    expect(renderField("a\tb", TsvDialect)).toBe('"a\tb"');
    expect(renderField("a\tb", StandardDialect)).toBe("a\tb");
  });

  it.effect("renderCsvStream emits a chunk per row", () =>
    Effect.gen(function* () {
      const rows = [[cell.text("a"), cell.number(1e21)], [cell.blank()], [cell.text("b,c")]];
      const options: CsvWriterOptions = {
        headers: Option.some(["x", "y"]),
        padRows: Option.some(true),
        bom: Option.some(true),
      };
      const chunks = yield* Stream.runCollect(
        renderCsvStream(
          Stream.fromIterable(rows.map((cells, index) => sheetRow(index, cells))),
          options,
        ),
      );
      expect([...chunks]).toEqual(["﻿", "x,y\n", "a,1000000000000000000000\n", ",\n", '"b,c",\n']);
      expect([...chunks].join("")).toBe(yield* written(rows, options));
    }),
  );
});

describe("synthesizeDocument", () => {
  it.effect("is reproducible with a seed and conforms to CSV", () =>
    Effect.gen(function* () {
      const firstDoc = yield* synthesizeDocument({
        columns: ["x", "y"],
        quantity: 5,
        seed: Option.some(42),
      });
      const secondDoc = yield* synthesizeDocument({
        columns: ["x", "y"],
        quantity: 5,
        seed: Option.some(42),
      });
      expect(firstDoc).toEqual(secondDoc);
      const ws = firstWorksheet(firstDoc);
      expect(ws.rows).toHaveLength(6); // header + 5
    }),
  );
});

const scan = (input: string, options: Parameters<typeof scanCsv>[2]) =>
  Effect.result(scanCsv(input, undefined, options));
const stream = (input: string, options: Parameters<typeof scanCsvStream>[2]) =>
  Effect.result(Stream.runCollect(scanCsvStream(Stream.make(input), undefined, options)));

describe("validateHeaders", () => {
  it.effect("is off by default: duplicate and empty names are kept", () =>
    Effect.gen(function* () {
      const result = yield* scan(",a,a\n1,2,3\n", { treatFirstRowAsHeader: Option.some(true) });
      expect(Result.isSuccess(result) && result.success.headers).toEqual(
        Option.some(["", "a", "a"]),
      );
    }),
  );

  it.effect("rejects an empty or whitespace-only name with its column", () =>
    Effect.gen(function* () {
      const first = yield* scan(",a,b\n1,2,3\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(first));
      expect(first.failure.reason).toBe("Header 1 is empty");
      expect(first.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(0), column: Option.some(0) })),
      );
      const blank = yield* scan("a, ,b\n1,2,3\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(blank));
      expect(blank.failure.reason).toBe("Header 2 is empty");
    }),
  );

  it.effect("rejects a repeated name, naming both columns", () =>
    Effect.gen(function* () {
      const result = yield* scan("a,b,a\n1,2,3\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(result));
      expect(result.failure.reason).toBe('Header "a" appears in columns 1 and 3');
      expect(result.failure.position).toEqual(
        Option.some(SourcePosition.make({ row: Option.some(0), column: Option.some(2) })),
      );
    }),
  );

  it.effect("checks providedHeaders too, and passes valid headers through", () =>
    Effect.gen(function* () {
      const bad = yield* scan("1,2\n", {
        providedHeaders: Option.some(["x", "x"]),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(bad));
      expect(Option.flatMap(bad.failure.position, (part) => part.row)).toEqual(Option.none());
      const good = yield* scan("a,b\n1,2\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      expect(Result.isSuccess(good) && good.success.headers).toEqual(Option.some(["a", "b"]));
    }),
  );

  it.effect("the stream scanner applies the same check", () =>
    Effect.gen(function* () {
      const fromRow = yield* stream("a,a\n1,2\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(fromRow));
      expect(fromRow.failure.reason).toBe('Header "a" appears in columns 1 and 2');
      const provided = yield* stream("1,2\n", {
        providedHeaders: Option.some(["", "y"]),
        validateHeaders: Option.some(true),
      });
      assert(Result.isFailure(provided));
      expect(provided.failure.reason).toBe("Header 1 is empty");
      const ok = yield* stream("a,b\n1,2\n", {
        treatFirstRowAsHeader: Option.some(true),
        validateHeaders: Option.some(true),
      });
      expect(Result.isSuccess(ok) && [...ok.success]).toEqual([["1", "2"]]);
    }),
  );
});
