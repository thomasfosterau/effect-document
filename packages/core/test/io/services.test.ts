import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";
import { expect } from "vite-plus/test";
import { bytes, contentToText, text } from "@thomasfosterau/effect-document/Io";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
import { makePdfReader, makePdfWriter, PdfReaderOptions } from "../../src/pdf/index.ts";

/** The names and attributes of the spans `effect` makes, in the order they start. */
const spansOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    yield* Effect.withTracer(effect, tracer);

    return spans.map(({ name, attributes }) => [name, Object.fromEntries(attributes)]);
  });

describe("readers and writers", () => {
  it.effect("are services, with the default options or others", () =>
    Effect.gen(function* () {
      const copy = Effect.fn("copy")(function* () {
        const reader = yield* Csv.CsvReader;
        const writer = yield* Csv.CsvWriter;

        return contentToText(yield* writer.write(yield* reader.read(text("a,1.50\n"))));
      });
      expect(yield* copy().pipe(Effect.provide([Csv.CsvReader.layer, Csv.CsvWriter.layer]))).toBe(
        "a,1.5\n",
      );
      const exact = Csv.CsvReader.layerWith({ inferTypes: Option.some(false) });
      const quoted = Csv.CsvWriter.layerWith({ quoting: Option.some("all") });
      expect(yield* copy().pipe(Effect.provide([exact, quoted]))).toBe('"a","1.50"\n');
    }),
  );

  it("check their options when they are made, nested ones too", () => {
    expect(() => Csv.makeCsvReader({ maxRows: Option.some(-1) })).toThrow(/maxRows/);
    expect(() => makePdfWriter({ fontSize: Option.some(0) })).toThrow(/fontSize/);
    const limits = Option.some({ maxFilters: Option.some(Number.NaN) });
    expect(() => makePdfReader({ limits })).toThrow(/maxFilters/);
    // no limit at all is a limit like any other
    expect(() => makePdfReader({ maxDepth: Option.some(Infinity) })).not.toThrow();
  });

  it.effect("take options decoded from JSON", () =>
    Effect.gen(function* () {
      const options = yield* Schema.decodeEffect(Csv.CsvReaderOptions)({
        maxRows: 1,
        booleans: ["yes", "no"],
        treatFirstRowAsHeader: false,
      });
      const doc = yield* Csv.makeCsvReader(options).read(text("yes,2\nno,3\n"));
      expect(contentToText(yield* Csv.makeCsvWriter().write(doc))).toBe("true,2\n");
      const limits = yield* Schema.decodeEffect(PdfReaderOptions)({
        limits: { maxFilters: 2 },
      });
      expect(limits).toEqual({ limits: Option.some({ maxFilters: Option.some(2) }) });
    }),
  );

  it.effect("trace each read and write, with the size of the content", () =>
    Effect.gen(function* () {
      const doc = yield* Csv.makeCsvReader().read(text("a,b\n"));
      const spans = yield* spansOf(
        Effect.gen(function* () {
          yield* Csv.makeCsvReader().read(text("a,b\n"));
          yield* Csv.makeCsvReader().read(bytes(new Uint8Array([0x61])));
          yield* Xlsx.makeXlsxWriter().write(doc);
        }),
      );
      expect(spans).toEqual([
        ["csv.read", { "document.format": "csv", "document.characters": 4 }],
        ["csv.read", { "document.format": "csv", "document.bytes": 1 }],
        ["xlsx.write", { "document.format": "xlsx", "document.bytes": expect.any(Number) }],
      ]);
    }),
  );
});
