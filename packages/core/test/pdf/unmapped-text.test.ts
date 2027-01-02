import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makePdfReader } from "../../src/pdf/index.ts";
import {
  flateEncode,
  latin1ToBytes,
  pdfArray,
  type PdfDict,
  pdfDict,
  pdfName,
  type PdfObject,
  pdfStream,
  pdfString,
} from "../../src/pdf/cos/index.ts";
import { onePage } from "./onePage.ts";
import { namedCff, testFont } from "./testFont.ts";

/** What a page showing the hexadecimal string `codes` in `font` reads as, and the characters it reports lost. */
const shown = (codes: string, font: PdfDict) =>
  Effect.map(
    collectDiagnostics(
      makePdfReader().read(
        bytes(onePage(`BT /F1 12 Tf 72 700 Td <${codes}> Tj ET`, { Font: pdfDict({ F1: font }) })),
      ),
    ),
    ([doc, diagnostics]) => ({
      text: blocksToText(doc.blocks),
      lost: diagnostics.map(({ code, detail }) => `${code}: ${detail}`),
    }),
  );

const program = (data: Uint8Array) => pdfStream(pdfDict(), data);

const simple = (subtype: string, descriptor: Record<string, PdfObject>, more = {}) =>
  pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName(subtype),
    BaseFont: pdfName("ABCDEF+Test"),
    FontDescriptor: pdfDict({ Type: pdfName("FontDescriptor"), Flags: 4, ...descriptor }),
    ...more,
  });

const differences = (first: number, ...names: ReadonlyArray<string>) => ({
  Encoding: pdfDict({ Differences: pdfArray([first, ...names.map(pdfName)]) }),
});

const composite = (
  encoding: string,
  {
    name = "ABCDEF+Test",
    ordering = "Identity",
    descriptor = {},
    font = {},
    subtype = "CIDFontType2",
  }: {
    readonly name?: string;
    readonly ordering?: string;
    readonly descriptor?: Record<string, PdfObject>;
    readonly font?: Record<string, PdfObject>;
    readonly subtype?: string;
  } = {},
) =>
  pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName("Type0"),
    BaseFont: pdfName(name),
    Encoding: pdfName(encoding),
    DescendantFonts: pdfArray([
      pdfDict({
        Type: pdfName("Font"),
        Subtype: pdfName(subtype),
        CIDSystemInfo: pdfDict({
          Registry: pdfString(latin1ToBytes("Adobe")),
          Ordering: pdfString(latin1ToBytes(ordering)),
          Supplement: 0,
        }),
        FontDescriptor: pdfDict({ Type: pdfName("FontDescriptor"), ...descriptor }),
        ...font,
      }),
    ]),
  });

/** What `codes` read as, in a font whose Differences, from `first` on, are `names`. */
const named = (codes: string, first: number, ...names: ReadonlyArray<string>) =>
  shown(codes, simple("Type3", {}, differences(first, ...names)));

/** What `codes` read as in a predefined encoding. */
const encoded = (encoding: string, codes: string) =>
  Effect.map(shown(codes, composite(encoding)), ({ text }) => text);

/** A few glyphs, in neither alphabetical nor character order. */
const GLYPHS = [
  { chars: "д", advance: 500 },
  { chars: "а", advance: 500 },
  { chars: "⼀一", advance: 1000 },
];

describe("text of fonts without a ToUnicode map", () => {
  it.effect("Type 1: the font program's own encoding", () =>
    Effect.gen(function* () {
      const font = [
        "%!PS-AdobeFont-1.0: Test",
        "/Encoding 256 array",
        "0 1 255 {1 index exch /.notdef put} for",
        "dup 1 /A put",
        "dup 8#102 /period put",
        "readonly def",
        "currentfile eexec",
        "dup 3 /B put",
      ].join("\n");
      const { text } = yield* shown(
        "0142",
        simple("Type1", { FontFile: program(latin1ToBytes(font)) }),
      );
      expect(text).toBe("A.");
    }),
  );

  it.effect("CFF: the font program's own encoding, under the file's Differences", () =>
    Effect.gen(function* () {
      const descriptor = {
        FontFile3: program(
          namedCff([
            ["Gamma", 65],
            ["afii10017", 66],
            ["eacute", 67],
          ]),
        ),
      };
      expect((yield* shown("414243", simple("Type1", descriptor))).text).toBe("ΓАé");
      expect((yield* shown("414243", simple("Type1", descriptor, differences(66, "B")))).text).toBe(
        "ΓBé",
      );
    }),
  );

  it.effect("TrueType: a symbol font's codes, by the names of its glyphs", () =>
    Effect.gen(function* () {
      const font = testFont(
        [
          { chars: "\u0021", advance: 500 },
          { chars: "\u0022", advance: 500 },
        ],
        { cmap: "symbol", names: ["T", "uni0436"] },
      );
      expect((yield* shown("2122", simple("TrueType", { FontFile2: program(font) }))).text).toBe(
        "Tж",
      );
    }),
  );

  it.effect("a nonsymbolic TrueType font with no encoding has the standard one", () =>
    Effect.gen(function* () {
      expect((yield* shown("F1F9", simple("TrueType", { Flags: 32 }))).text).toBe("æø");
    }),
  );

  it.effect("glyph names that are a letter and a character code", () =>
    Effect.gen(function* () {
      expect((yield* named("010203", 1, "G4B", "G61", "GE1")).text).toBe("Kaá");
      expect((yield* named("010203", 1, "C85", "C110", "C233")).text).toBe("Uné");
      // the names' own codes, though one of them is no character
      expect((yield* named("103132", 16, "a16", "a17")).text).toBe("12");
    }),
  );

  it.effect("glyph names that only count the glyphs are lost, not guessed", () =>
    Effect.gen(function* () {
      const font = simple("Type3", {}, differences(65, "g1", "g2", "g381"));
      const { text, lost } = yield* shown("41424320", font);
      expect(text).toBe("");
      expect(lost).toEqual([
        "pdf.unreadableText: characters the file gives no text for: 3 left out (pages 1)",
      ]);
    }),
  );

  it.effect("ZapfDingbats", () =>
    Effect.gen(function* () {
      const font = pdfDict({
        Type: pdfName("Font"),
        Subtype: pdfName("Type1"),
        BaseFont: pdfName("ZapfDingbats"),
      });
      expect((yield* shown("216CA1ACC0D5FE", font)).text).toBe("✁●❡①➀→➾");
    }),
  );

  it.effect("Type 0: the characters of an embedded TrueType font's glyphs", () =>
    Effect.gen(function* () {
      const descriptor = { FontFile2: program(testFont(GLYPHS, { cmap: "segments" })) };
      // the ideograph, not the radical that looks like it
      expect((yield* shown("000100020003", composite("Identity-H", { descriptor }))).text).toBe(
        "да一",
      );
      // through a map from CIDs to glyphs
      const font = { CIDToGIDMap: program(Uint8Array.of(0, 0, 0, 2, 0, 1)) };
      expect((yield* shown("00010002", composite("Identity-H", { descriptor, font }))).text).toBe(
        "ад",
      );
    }),
  );

  it.effect("Type 0: a CID-keyed OpenType font's glyphs, by CID", () =>
    Effect.gen(function* () {
      const descriptor = { FontFile3: program(testFont(GLYPHS, { cids: [0, 70, 80, 90] })) };
      const font = composite("Identity-H", { descriptor, subtype: "CIDFontType0" });
      expect((yield* shown("00460050005A", font)).text).toBe("да一");
    }),
  );

  it.effect("Type 0: a map of glyphs by character, for a font without names", () =>
    Effect.gen(function* () {
      const map = new Uint8Array(0xe0 * 2);
      map[0x41 * 2 + 1] = 1;
      const font = { CIDToGIDMap: program(map) };
      const { text, lost } = yield* shown("00410042", composite("Identity-H", { font }));
      expect(text).toBe("A");
      expect(lost).toHaveLength(1);
    }),
  );

  it.effect("Type 0: glyph numbers of a well-known font that is not embedded", () =>
    Effect.gen(function* () {
      const codes = "002400E5023A";
      expect((yield* shown(codes, composite("Identity-H", { name: "ArialMT" }))).text).toBe("AžА");
      expect((yield* shown(codes, composite("Identity-H", { name: "Unknown" }))).text).toBe("");
    }),
  );

  it.effect("the character sets before Unicode, and their mixed code lengths", () =>
    Effect.gen(function* () {
      expect(yield* encoded("90ms-RKSJ-H", "41B193FA967B")).toBe("Aｱ日本");
      expect(yield* encoded("EUC-H", "41C6FCCBDC")).toBe("A日本");
      expect(yield* encoded("H", "467C4B5C")).toBe("日本");
      expect(yield* encoded("GBK-EUC-H", "41D6D0CEC4")).toBe("A中文");
      expect(yield* encoded("GBK2K-H", "4181308436D6D0")).toBe("A¥中");
      expect(yield* encoded("ETen-B5-H", "41A4A4A4E5")).toBe("A中文");
      expect(yield* encoded("KSCms-UHC-H", "41C7D1B1DB")).toBe("A한글");
    }),
  );

  it.effect("Latin letters of the CJK character collections, by CID", () =>
    Effect.gen(function* () {
      const font = composite("Identity-H", { ordering: "Japan1" });
      const { text, lost } = yield* shown("0022010804D2", font);
      expect(text).toBe("AA");
      expect(lost).toHaveLength(1);
    }),
  );

  it.effect("what can be inflated of a damaged font program or map is used", () =>
    Effect.gen(function* () {
      const cmap = `1 beginbfchar <0001> <0048> endbfchar ${"% padding, lost ".repeat(200)}`;
      const whole = flateEncode(latin1ToBytes(cmap));
      const font = composite("Identity-H");
      const cut = pdfStream(
        pdfDict({ Filter: pdfName("FlateDecode") }),
        whole.subarray(0, whole.length - 8),
      );
      font.entries.set("ToUnicode", cut);
      expect((yield* shown("0001", font)).text).toBe("H");
    }),
  );

  it.effect("nothing is lost where ActualText replaces it", () =>
    Effect.gen(function* () {
      const content = "BT /F1 12 Tf 72 700 Td /Span << /ActualText (ok) >> BDC <0001> Tj EMC ET";
      const data = onePage(content, {
        Font: pdfDict({ F1: composite("Identity-H") }),
      });
      const [doc, diagnostics] = yield* collectDiagnostics(makePdfReader().read(bytes(data)));
      expect(blocksToText(doc.blocks)).toBe("ok");
      expect(diagnostics).toEqual([]);
    }),
  );
});
