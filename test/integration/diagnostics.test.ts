/**
 * The diagnostics channel: readers and
 * writers report non-fatal issues as annotated warning log records, and
 * `convert` collects them into its report.
 */

import * as Option from "effect/Option";
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { unzipSync, zipSync } from "fflate";
import { assert, describe, expect, test } from "vite-plus/test";
import { cell, document, para, str, worksheet } from "@thomasfosterau/effect-document/Document";
import {
  type Diagnostic,
  type FeaturesOf,
  lossReport,
  trustAs,
} from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  collectDiagnostics,
  convert,
  type Format,
  logDiagnostic,
} from "@thomasfosterau/effect-document/Io";
import * as Keynote from "@thomasfosterau/effect-document/Keynote";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";

/** Convert an RTF paragraph of `words` to PDF. */
const rtfToPdf = (words: string) =>
  Effect.flatMap(Rtf.makeRtfWriter().write(trustAs(document([para([str(words)])]))), (input) =>
    convert({ from: Rtf.format, to: Pdf.format, input }),
  );

const note = (code: string, severity: Diagnostic["severity"]): Diagnostic => ({
  format: "test",
  stage: "read",
  code,
  severity,
  path: [],
  detail: code,
});

layer(NodeServices.layer)((it) => {
  describe("collectDiagnostics", () => {
    it.effect(
      "gathers reported diagnostics in order, ignores other logs, and leaves the loggers alone",
      () =>
        Effect.gen(function* () {
          const seen: Array<unknown> = [];
          const existing = Logger.make(({ message }) => {
            seen.push(message);
          });
          const [value, found] = yield* collectDiagnostics(
            Effect.gen(function* () {
              yield* logDiagnostic(note("test.first", "converted"));
              yield* Effect.logWarning("not a diagnostic");
              yield* logDiagnostic(note("test.second", "repaired"));

              return 42;
            }),
          ).pipe(Effect.withLogger(existing));
          expect(value).toBe(42);
          expect(found.map((data) => data.code)).toEqual(["test.first", "test.second"]);
          expect(seen).toHaveLength(3);
        }),
    );

    test("a report is lossless with only repaired diagnostics", () => {
      expect(lossReport([], [note("test.fixed", "repaired")]).isLossless).toBe(true);
      expect(lossReport([], [note("test.lost", "dropped-content")]).isLossless).toBe(false);
    });
  });

  /** A sheet whose numbers SpreadsheetML can't hold, under names Excel refuses. */
  const AWKWARD = document([
    worksheet("a/b", [[cell.number(Number.NaN), cell.number(1), cell.number(Infinity)]]),
    worksheet("Data", [[cell.text("x")]]),
    worksheet("data", [[cell.text("y")]]),
  ]);

  describe("XLSX writer diagnostics", () => {
    it.effect("reports each non-finite number written as #NUM! and each renamed sheet", () =>
      Effect.gen(function* () {
        const [, found] = yield* collectDiagnostics(Xlsx.makeXlsxWriter().write(trustAs(AWKWARD)));
        expect(found.map((data) => [data.code, data.path])).toEqual([
          ["xlsx.sheetRenamed", ["a/b"]],
          ["xlsx.sheetRenamed", ["data"]],
          ["xlsx.nonFiniteNumber", ["a/b", "A1"]],
          ["xlsx.nonFiniteNumber", ["a/b", "C1"]],
        ]);
        expect(found[0]?.detail).toContain('"a_b"');
        expect(found[1]?.detail).toContain('"data (2)"');
        expect(found.every((data) => data.stage === "write" && data.severity === "converted")).toBe(
          true,
        );
      }),
    );

    it.effect("a clean workbook reports nothing", () =>
      Effect.gen(function* () {
        const [, found] = yield* collectDiagnostics(
          Xlsx.makeXlsxWriter().write(trustAs(document([worksheet("S", [[cell.number(1)]])]))),
        );
        expect(found).toEqual([]);
      }),
    );
  });

  /** A format whose reader returns {@link AWKWARD} whatever it is given. */
  const awkwardSource: Format<FeaturesOf<typeof Xlsx.profile>> = {
    id: "awkward",
    readProfile: Xlsx.profile,
    writeProfile: Xlsx.profile,
    reader: Option.some({
      format: "awkward",
      profile: Xlsx.profile,
      read: () => Effect.succeed(trustAs(AWKWARD)),
      readStream: Option.none(),
    }),
    writer: Option.none(),
    sniff: Option.none(),
    extensions: [],
    mimeTypes: [],
  };

  describe("convert collects diagnostics", () => {
    it.effect("the writer's diagnostics are in the report, which is then not lossless", () =>
      Effect.gen(function* () {
        const { loss } = yield* convert({
          from: awkwardSource,
          to: Xlsx.format,
          input: bytes(new Uint8Array()),
        });
        expect(loss.entries).toEqual([]);
        expect(loss.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
          "xlsx.sheetRenamed",
          "xlsx.sheetRenamed",
          "xlsx.nonFiniteNumber",
          "xlsx.nonFiniteNumber",
        ]);
        expect(loss.isLossless).toBe(false);
      }),
    );

    it.effect('"fail" fails on a writer diagnostic, carrying the whole report', () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          convert({
            from: awkwardSource,
            to: Xlsx.format,
            input: bytes(new Uint8Array()),
            onLoss: Option.some("fail"),
          }),
        );
        assert(Predicate.isTagged(error, "ConversionError"), "expected a ConversionError");
        expect(error.reason).toContain("xlsx.nonFiniteNumber");
        expect(Option.map(error.loss, (item) => item.diagnostics.length)).toEqual(Option.some(4));
      }),
    );
  });

  /** The Keynote fixture with one slide's component cut to a few bytes. */
  const brokenKeynote = Effect.fn("brokenKeynote")(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const data = yield* fs.readFile(
      yield* path.fromFileUrl(
        new URL("../../packages/core/test/iwork/fixtures/simple-oneslide.key", import.meta.url),
      ),
    );

    const files = unzipSync(data);
    return zipSync({ ...files, "Index/Slide-8060.iwa": new Uint8Array([0, 0x40, 0]) });
  });

  describe("PDF writer diagnostics", () => {
    it.effect("text its fonts can't show makes a conversion lossy", () =>
      Effect.gen(function* () {
        const { loss } = yield* rtfToPdf("αβα £10 – “ok”");
        expect(loss.isLossless).toBe(false);
        expect(loss.diagnostics).toEqual([
          {
            format: "pdf",
            stage: "write",
            code: "pdf.charactersReplaced",
            severity: "dropped-content",
            path: [],
            detail: '3 character(s) outside WinAnsiEncoding written as "?": α β',
          },
        ]);
        const latin = yield* rtfToPdf("£10 – “ok”");
        expect(latin.loss.isLossless).toBe(true);
      }),
    );
  });

  describe("iWork reader diagnostics", () => {
    it.effect("a lenient read reports the component it skipped", () =>
      Effect.gen(function* () {
        const input = bytes(yield* brokenKeynote());
        const [, found] = yield* collectDiagnostics(
          Keynote.makeKeynoteReader({ lenient: Option.some(true) }).read(input),
        );
        expect(found).toEqual([
          expect.objectContaining({
            format: "keynote",
            stage: "read",
            code: "iwork.componentSkipped",
            severity: "dropped-content",
            path: [expect.stringContaining("Slide-8060")],
          }),
        ]);
      }),
    );
  });
});
