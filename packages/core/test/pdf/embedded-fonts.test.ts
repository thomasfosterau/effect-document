import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Block,
  blocksToText,
  codeBlock,
  document,
  emph,
  header,
  inlinesToText,
  para,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import {
  type PdfFeature,
  type PdfFonts,
  type PdfWriterOptions,
  extractPageText,
  makePdfReader,
  makePdfWriter,
} from "../../src/pdf/index.ts";
import { type PdfDict, PdfFile, bytesToLatin1, isDict, isStream } from "../../src/pdf/cos/index.ts";
import { dictAt } from "./lookup.ts";
import { outlineLengths, testFont } from "./testFont.ts";

/** A glyph for each character. */
const glyphsOf = (characters: string, advance = 500) =>
  Array.from(characters, (chars) => ({ chars, advance }));
const CYRILLIC = glyphsOf("абвгдежзийклмнопрстуфхцчшщъыьэюя");
const text = (...regular: ReadonlyArray<Uint8Array>): PdfFonts => ({
  text: Option.some(regular.map((file) => ({ regular: file }))),
});

const writing = (blocks: ReadonlyArray<Block>, fonts: PdfFonts, options: PdfWriterOptions = {}) =>
  makePdfWriter({ ...options, fonts: Option.some(fonts) }).write(
    trustAs<PdfFeature>(document(blocks)),
  );

const write = (...args: Parameters<typeof writing>) =>
  Effect.gen(function* () {
    const [content, found] = yield* collectDiagnostics(writing(...args));

    assert(Predicate.isTagged(content, "Bytes"), "expected bytes");
    return {
      file: PdfFile.open(content.bytes),
      data: content.bytes,
      codes: found.map((data) => data.code),
    };
  });

const readBack = (data: Uint8Array) => makePdfReader().read(bytes(data));

/** The fonts of the first page, by resource name. */
const fontsOf = (file: PdfFile): Readonly<Record<string, PdfDict>> => {
  const page = file.pages()[0];
  assert(page !== undefined, "no page");
  const fonts = dictAt(file, page.resources, "Font");
  return Object.fromEntries(
    Array.from(fonts.entries.keys(), (key) => [key, dictAt(file, fonts, key)]),
  );
};

/** The font dictionary's descendant and its descriptor. */
const embeddedOf = (file: PdfFile, key: string) => {
  const font = fontsOf(file)[key];
  assert(font !== undefined, `no font ${key}`);
  const descendants = file.lookupArray(font, "DescendantFonts");
  assert(Option.isSome(descendants), `${key} is not composite`);
  const cid = file.resolve(descendants.value.items[0] ?? null);
  assert(isDict(cid), "no descendant font");
  return { font, cid, descriptor: dictAt(file, cid, "FontDescriptor") };
};

/** A font's embedded program. */
const programOf = (file: PdfFile, key: string, entry: "FontFile2" | "FontFile3"): Uint8Array => {
  const stream = file.lookup(embeddedOf(file, key).descriptor, entry);
  assert(isStream(stream), `no ${entry}`);
  return file.decode(stream).data;
};

const contentOf = (file: PdfFile): string => {
  const page = file.pages()[0];
  assert(page !== undefined, "no page");
  const contents = file.lookup(page.dict, "Contents");
  assert(isStream(contents), "no content");
  return bytesToLatin1(file.decode(contents).data);
};

/** The first page's lines of text, as drawn. */
const linesOf = (file: PdfFile): ReadonlyArray<string> => {
  const page = file.pages()[0];
  assert(page !== undefined, "no page");
  const lines = Map.groupBy(extractPageText(file, page).glyphs, (glyph) => glyph.y);
  return Array.from(lines.values(), (line) => line.map((textGlyph) => textGlyph.text).join(""));
};

describe("PDF embedded fonts", () => {
  it.effect("text the standard fonts lack is set in the first font that has it", () =>
    Effect.gen(function* () {
      const { file, data, codes } = yield* write(
        [header(1, [str("привет")]), para([str("мир 世 Zé 🐈 ☃")])],
        text(testFont(CYRILLIC), testFont(glyphsOf("世🐈", 1000))),
      );
      expect(blocksToText((yield* readBack(data)).blocks)).toBe("привет\nмир 世 Zé 🐈 ?");
      // Latin stays in Helvetica, and only the snowman is lost
      expect(Object.keys(fontsOf(file)).toSorted()).toEqual(["E0", "E0B", "E1", "FHelvetica"]);
      expect(codes).toEqual(["pdf.charactersReplaced"]);
    }),
  );

  it.effect.each([
    ["segments", "бвде", "бвде", "жг"],
    ["symbol", "!#$z", "!#$z", "ж"],
  ] as const)("characters are found in a %s character map", ([cmap, has, used, lacks]) =>
    Effect.gen(function* () {
      const { file, data, codes } = yield* write(
        [para([str(`${used}${lacks}`)])],
        text(testFont(glyphsOf(has), { cmap })),
      );
      expect(blocksToText((yield* readBack(data)).blocks)).toBe(
        `${used}${"?".repeat(lacks.length)}`,
      );
      // one stretch in the font given, and one of `?`s
      expect(contentOf(file).match(/\/E0 /g)).toHaveLength(1);
      expect(contentOf(file).match(/BT /g)).toHaveLength(2);
      expect(codes).toEqual(["pdf.charactersReplaced"]);
    }),
  );

  it.effect("glyphs are placed by the font's own widths", () =>
    Effect.gen(function* () {
      const { file } = yield* write(
        [para([str("аб☃")])],
        text(
          testFont([
            { chars: "а", advance: 250 },
            { chars: "б", advance: 750 },
          ]),
        ),
        { fontSize: Option.some(10), margin: Option.some(50) },
      );
      const page = file.pages()[0];
      assert(page !== undefined, "no page");
      const { glyphs } = extractPageText(file, page);
      expect(glyphs.map((glyph) => [glyph.text, glyph.x])).toEqual([
        ["а", 50],
        ["б", 52.5],
        ["?", 60],
      ]);
    }),
  );

  it.effect("a TrueType subset keeps the glyphs used, and those they are built from", () =>
    Effect.gen(function* () {
      const font = testFont([
        { chars: "а", advance: 500 },
        { chars: "б", advance: 500 },
        { chars: "", advance: 500 },
        { chars: "", advance: 500, components: [3] },
        { chars: "ё", advance: 500, components: [1, 4] },
      ]);
      const { file } = yield* write([para([str("ё")])], text(font));
      const lengths = outlineLengths(programOf(file, "E0", "FontFile2"));
      // glyph numbers don't change: 2, which nothing uses, is empty
      expect(lengths.map((length) => length > 0)).toEqual([true, true, false, true, true, true]);
    }),
  );

  it.effect("a CFF subset selects glyphs by the font's CIDs, and drops the others' outlines", () =>
    Effect.gen(function* () {
      const glyphs = [
        { chars: "а", advance: 500 },
        { chars: "б", advance: 600 },
      ];
      const { file, data } = yield* write(
        [para([str("б")])],
        text(testFont(glyphs, { cids: [0, 70, 80] })),
      );
      expect(contentOf(file)).toContain("<0050> Tj");
      expect(blocksToText((yield* readBack(data)).blocks)).toBe("б");
      // the charstrings are 2, 3 and 4 bytes; the second is cut to one, with the rest zeros
      const program = programOf(file, "E0", "FontFile3");
      const offsets = [0, 1, 0, 3, 0, 4, 0, 8];
      const charStrings = [0x8b, 0x0e, 0x0e, 0x8b, 0x8b, 0x8b, 0x0e, 0, 0];
      expect(Array.from(program.slice(-17))).toEqual([...offsets, ...charStrings]);
    }),
  );

  it.effect("characters that share a glyph each read back as themselves", () =>
    Effect.gen(function* () {
      const { data } = yield* write(
        [para([str("аaаАа")])],
        text(testFont([{ chars: "аaА", advance: 500 }])),
      );
      expect(blocksToText((yield* readBack(data)).blocks)).toBe("аaаАа");
    }),
  );

  it.effect("styles a family has no file for are drawn from its regular one, and read back", () =>
    Effect.gen(function* () {
      const { file, data } = yield* write(
        [para([strong([str("бог")]), str(" и "), emph([str("мир")])])],
        {
          text: Option.some([
            {
              regular: testFont(CYRILLIC),
              italic: Option.some(testFont(CYRILLIC, { name: "Test-Cursive" })),
            },
          ]),
        },
      );
      const [block] = (yield* readBack(data)).blocks;
      assert(Predicate.isTagged(block, "Para"), "expected a paragraph");
      expect(block.content.map((inline) => [inline._tag, inlinesToText([inline])])).toEqual([
        ["Strong", "бог"],
        ["Str", " и "],
        ["Emph", "мир"],
      ]);
      // bold is thickened; italic has a file of its own, so is not slanted
      expect(contentOf(file)).toMatch(/\/E1B 11 Tf 2 Tr /);
      expect(contentOf(file)).not.toContain(" Tm ");
      expect(Object.keys(fontsOf(file)).toSorted()).toEqual(["E0I", "E1", "E1B", "FHelvetica"]);
    }),
  );

  it.effect("a family with only a regular file has its italic slanted", () =>
    Effect.gen(function* () {
      const { file, data } = yield* write([para([emph([str("мир")])])], text(testFont(CYRILLIC)));
      expect(contentOf(file)).toContain(" 1 0 0.21 1 72 ");
      const [block] = (yield* readBack(data)).blocks;
      assert(Predicate.isTagged(block, "Para"), "expected a paragraph");
      expect(block.content.map((inline) => inline._tag)).toEqual(["Emph"]);
    }),
  );

  it.effect("Chinese and Japanese lines end between characters, and are read without a space", () =>
    Effect.gen(function* () {
      const kana = testFont(glyphsOf("あい。「", 1000));
      // ten characters a line; a full stop never starts one, nor an opening bracket ends one
      const source = "あいあいあいあいあい。いあいあいあいあ「いあ";
      const { file, data } = yield* write([para([str(source)])], text(kana), {
        pageSize: Option.some([200, 400]),
        margin: Option.some(50),
        fontSize: Option.some(10),
      });
      expect(linesOf(file)).toEqual(["あいあいあいあいあ", "い。いあいあいあいあ", "「いあ"]);
      expect(blocksToText((yield* readBack(data)).blocks)).toBe(source);
    }),
  );

  it.effect(
    "a word longer than the line is broken between characters, after what is before it",
    () =>
      Effect.gen(function* () {
        const { file } = yield* write(
          [para([str(`я ${"🐈".repeat(8)}`), strong([str("юя")])])],
          text(testFont([...glyphsOf("🐈", 1000), ...CYRILLIC])),
          { pageSize: Option.some([155, 400]), margin: Option.some(50), fontSize: Option.some(10) },
        );
        expect(linesOf(file)).toEqual(["я", "🐈🐈🐈🐈🐈", "🐈🐈🐈юя"]);
      }),
  );

  it.effect("code is wrapped by the width of the characters in it", () =>
    Effect.gen(function* () {
      const wide = testFont([{ chars: "世", advance: 1200 }]);
      const { data } = yield* write(
        [codeBlock(`  ${"世".repeat(15)}`)],
        text(wide),
        // 20 columns of Courier
        { pageSize: Option.some([202.1, 400]), margin: Option.some(50), fontSize: Option.some(10) },
      );
      expect(blocksToText((yield* readBack(data)).blocks)).toBe(
        `  ${"世".repeat(9)}\n${"世".repeat(6)}`,
      );
    }),
  );

  it.effect("text in a script that needs shaping is reported", () =>
    Effect.gen(function* () {
      const { codes } = yield* write(
        [para([str("ش")])],
        text(testFont([{ chars: "ش", advance: 500 }])),
      );
      expect(codes).toEqual(["pdf.textNotShaped"]);
    }),
  );

  it.effect("a font whose licence forbids subsetting is embedded whole", () =>
    Effect.gen(function* () {
      const font = testFont(CYRILLIC, { fsType: 0x100 });
      const { file } = yield* write([para([str("а")])], text(font));
      const lengths = outlineLengths(programOf(file, "E0", "FontFile2"));
      expect(lengths).toHaveLength(CYRILLIC.length + 1);
      expect(lengths.every((length) => length > 0)).toBe(true);
    }),
  );

  it.effect.each([
    ["a licence that forbids embedding", testFont(CYRILLIC, { fsType: 2 }), /does not allow/],
    ["a file that is not a font", new Uint8Array(64), /not a TrueType or OpenType/],
    ["a file cut short", testFont(CYRILLIC).slice(0, 700), /damaged or cut short/],
    [
      "a font with no outlines it can use",
      testFont(CYRILLIC, { cids: [] }).map((bound, index) => (index === 12 ? 0 : bound)),
      /neither TrueType nor CFF/,
    ],
  ] as const)("%s fails the write", ([, font, reason]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(writing([para([str("plain")])], text(font)));
      expect(error.reason).toMatch(reason);
    }),
  );
});
