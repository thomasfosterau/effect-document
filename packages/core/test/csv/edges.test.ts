/**
 * CSV edge cases: empty input, a lone empty field, a BOM in
 * text input, CR-only line breaks with skipped rows, TSV round trips, and
 * synthesis seeds outside the generator's range.
 */

import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import { rowCellsOf } from "../../src/schema/index.ts";
import { text } from "../../src/io/index.ts";
import {
  type CsvDialect,
  makeCsvReader,
  readCsvRows,
  scanCsv,
  synthesizeTable,
  tsvFormat,
} from "../../src/csv/index.ts";

const CR: CsvDialect = { separator: ",", linebreak: "\r", wrapper: '"', doubleWrapper: '""' };

/** The rows of a synthesized table. */
const synthesized = (seed: number) =>
  Effect.gen(function* () {
    return (yield* synthesizeTable({ columns: 2, quantity: 3, seed: Option.some(seed) })).rows;
  });

describe("CSV edge cases", () => {
  it.effect("empty input reads as one empty worksheet, and as no rows", () =>
    Effect.gen(function* () {
      const doc = yield* makeCsvReader().read(text(""));
      const [ws] = doc.blocks;
      assert(ws !== undefined && Predicate.isTagged(ws, "Worksheet"));
      expect(ws.rows).toEqual([]);
      expect(yield* readCsvRows("", { treatFirstRowAsHeader: Option.some(true) })).toEqual({
        headers: Option.none(),
        rows: [],
      });
    }),
  );

  it.effect(
    "a lone quoted empty field is one row of one empty field; a bare line break is none",
    () =>
      Effect.gen(function* () {
        expect((yield* scanCsv('""')).rows).toEqual([[""]]);
        expect((yield* scanCsv("\n")).rows).toEqual([]);
      }),
  );

  it.effect("a UTF-8 BOM at the start of text input is not part of the first header", () =>
    Effect.gen(function* () {
      const read = yield* readCsvRows("﻿a,b\n1,2\n", { treatFirstRowAsHeader: Option.some(true) });
      expect(read.headers).toEqual(Option.some(["a", "b"]));
      const doc = yield* makeCsvReader({ treatFirstRowAsHeader: Option.some(true) }).read(
        text("﻿a,b\n1,2\n"),
      );
      const [ws] = doc.blocks;
      assert(ws !== undefined && Predicate.isTagged(ws, "Worksheet"));
      const [header] = ws.rows;
      assert(header !== undefined);
      expect(rowCellsOf(header)).toEqual(["a", "b"]);
    }),
  );

  it.effect("CR-only line breaks with skipped preamble rows", () =>
    Effect.gen(function* () {
      expect(
        yield* readCsvRows("preamble\rname,qty\r1,2\r", {
          dialect: Option.some(CR),
          skipRows: Option.some(1),
          treatFirstRowAsHeader: Option.some(true),
        }),
      ).toEqual({ headers: Option.some(["name", "qty"]), rows: [[1, 2]] });
    }),
  );

  it.effect("TSV round-trips a field holding a tab, quoted", () =>
    Effect.gen(function* () {
      const tsv = 'a\tb\nx y\t"q\tz"\n';
      const reader = yield* Effect.fromOption(tsvFormat.reader);
      const writer = yield* Effect.fromOption(tsvFormat.writer);
      const doc = yield* reader.read(text(tsv));
      expect(yield* writer.write(doc)).toEqual(text(tsv));
      expect(yield* Effect.flip(reader.read(text('"open')))).toMatchObject({ format: "tsv" });
    }),
  );
});

describe("synthesis seeds", () => {
  it.effect("a seed in the generator's range keeps its table", () =>
    Effect.gen(function* () {
      // recorded before seeds were normalised: valid seeds must not change
      expect(
        (yield* synthesizeTable({ columns: 2, quantity: 2, seed: Option.some(42) })).rows,
      ).toEqual([
        ["JpBO7", "ScoVHCa1EYXFLD3"],
        ["A1x4cfvtz7MLk6125", "jlEQCadyWGM3ud"],
      ]);
    }),
  );

  it.effect("seed 0 is random-looking, not a run of a's, and reproducible", () =>
    Effect.gen(function* () {
      const rows = yield* synthesized(0);
      expect(rows.flat().some((field) => /[^a]/.test(field))).toBe(true);
      expect(yield* synthesized(0)).toEqual(rows);
    }),
  );

  it.effect.each([-5, 3.7, 2 ** 40, Number.NaN])(
    "seed %d gives fields of the requested lengths, reproducibly",
    (seed) =>
      Effect.gen(function* () {
        const rows = yield* synthesized(seed);
        expect(rows.flat().every((field) => field.length >= 5 && field.length <= 20)).toBe(true);
        expect(yield* synthesized(seed)).toEqual(rows);
      }),
  );
});
