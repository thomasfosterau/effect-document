import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { assert, describe, expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics, text } from "@thomasfosterau/effect-document/Io";
import * as Csv from "../../src/csv/index.ts";
import { makeMarkdownReader } from "../../src/markdown/index.ts";

/** `source` in UTF-16 with its byte-order mark. */
const utf16 = (source: string, littleEndian: boolean): Uint8Array => {
  const view = new DataView(new ArrayBuffer(2 * source.length + 2));
  [0xfeff, ...Array.from(source, (character) => character.charCodeAt(0))].forEach((unit, index) =>
    view.setUint16(2 * index, unit, littleEndian),
  );
  return new Uint8Array(view.buffer);
};

const latin1 = (source: string): Uint8Array =>
  Uint8Array.from(source, (character) => character.charCodeAt(0));

const read = (data: Uint8Array, options: Csv.CsvReaderOptions = {}) =>
  Effect.map(
    collectDiagnostics(Csv.makeCsvReader(options).read(bytes(data))),
    ([{ blocks }, diagnostics]) => [blocksToText(blocks), diagnostics.map(({ code }) => code)],
  );

describe("the encoding of text given as bytes", () => {
  it.effect.each([true, false])("UTF-16 is read by its byte-order mark", (littleEndian) =>
    Effect.gen(function* () {
      const data = utf16("a,b\né,日\n", littleEndian);
      expect(yield* read(data)).toEqual(["a\tb\né\t日", []]);
      expect(yield* read(data, { maxRows: Option.some(1) })).toEqual(["a\tb", []]);
      expect(Option.isSome(Csv.sniffCsv(bytes(data)))).toBe(true);
    }),
  );

  it.effect("bytes that are no text in it are reported, by every way to read them", () =>
    Effect.gen(function* () {
      const data = latin1("a,b\né,ü\nc,d\n");
      const code = "csv.undecodableText";
      expect(yield* read(data)).toEqual(["a\tb\n\uFFFD\t\uFFFD\nc\td", [code]]);
      expect(yield* read(data, { maxRows: Option.some(2) })).toEqual([
        "a\tb\n\uFFFD\t\uFFFD",
        [code],
      ]);
      // the rows that are read are all text
      expect(yield* read(data, { maxRows: Option.some(1) })).toEqual(["a\tb", []]);
      const { readStream } = Csv.makeCsvReader();
      assert(Option.isSome(readStream));
      const [rows, diagnostics] = yield* collectDiagnostics(
        Stream.runCollect(readStream.value(bytes(data))),
      );
      expect(rows).toHaveLength(3);
      expect(diagnostics.map(({ detail }) => detail)).toEqual([
        "2 character(s) are not valid UTF-8 and are read as U+FFFD: text in another encoding has to be decoded first",
      ]);
      const [, markdown] = yield* collectDiagnostics(makeMarkdownReader().read(bytes(data)));
      expect(markdown.map((diagnostic) => diagnostic.code)).toEqual(["markdown.undecodableText"]);
    }),
  );

  it.effect("a U+FFFD the text has is not one", () =>
    Effect.gen(function* () {
      const source = "a,\uFFFD\n";
      expect(yield* read(new TextEncoder().encode(source))).toEqual(["a\t\uFFFD", []]);
      const [, diagnostics] = yield* collectDiagnostics(Csv.makeCsvReader().read(text(source)));
      expect(diagnostics).toEqual([]);
    }),
  );
});
