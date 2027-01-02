import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import {
  type Block,
  blocksToText,
  document,
  emph,
  header,
  para,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  collectDiagnostics,
  type Content,
  contentToText,
  text,
} from "@thomasfosterau/effect-document/Io";
import { Rtf, makeRtfReader, makeRtfWriter, type RtfWriterOptions } from "../../src/rtf/index.ts";

type RtfF = FeaturesOf<typeof Rtf>;
const doc = (blocks: ReadonlyArray<Block>) => trustAs<RtfF>(document(blocks));

/** Write blocks as RTF text. */
const write = (blocks: ReadonlyArray<Block>, options?: RtfWriterOptions) =>
  Effect.gen(function* () {
    return contentToText(yield* makeRtfWriter(options).write(doc(blocks)));
  });

/** A string's UTF-8 bytes, as a list to spread into a byte array. */
const ascii = (state: string) => [...new TextEncoder().encode(state)];

describe("RTF writer", () => {
  it.effect("emits a valid RTF wrapper with paragraphs", () =>
    Effect.gen(function* () {
      const out = yield* makeRtfWriter().write(doc([para([str("hello")])]));
      expect(out._tag).toBe("Text");
      assert(Predicate.isTagged(out, "Text"));
      expect(out.text.startsWith("{\\rtf1")).toBe(true);
      expect(out.text).toContain("\\pard hello\\par");
      expect(out.text.endsWith("}")).toBe(true);
    }),
  );

  it.effect("renders bold/italic with localized groups", () =>
    Effect.gen(function* () {
      const out = contentToText(
        yield* makeRtfWriter().write(doc([para([strong([str("b")]), emph([str("i")])])])),
      );
      expect(out).toContain("{\\b b}");
      expect(out).toContain("{\\i i}");
    }),
  );

  it.effect("escapes braces and backslashes", () =>
    Effect.gen(function* () {
      const out = contentToText(yield* makeRtfWriter().write(doc([para([str("a{b}\\c")])])));
      expect(out).toContain("a\\{b\\}\\\\c");
    }),
  );

  it.effect("astral characters are written as a signed surrogate pair, and round-trip", () =>
    Effect.gen(function* () {
      const out = yield* write([para([str("a\u{1f600}b￿")])]);
      expect(out).toContain("a\\u-10179?\\u-8704?b\\u-1?");
      const back = yield* makeRtfReader().read(text(out));
      expect(blocksToText(back.blocks)).toBe("a\u{1f600}b￿");
    }),
  );

  it.effect("control characters are escaped as \\uN, not passed through raw", () =>
    Effect.gen(function* () {
      const out = yield* write([para([str("a\rb\u0001c\u007f")])]);
      expect(out).toContain("a\\u13?b\\u1?c\\u127?");
      expect(blocksToText((yield* makeRtfReader().read(text(out))).blocks)).toBe(
        "a\rb\u0001c\u007f",
      );
    }),
  );

  it.effect(
    "the header declares the code page, \\uc1, a font table, colour table and stylesheet",
    () =>
      Effect.gen(function* () {
        const out = yield* write([para([str("x")])]);
        expect(out.startsWith("{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1")).toBe(true);
        expect(out).toContain(
          "{\\fonttbl{\\f0\\fswiss\\fcharset0 Helvetica;}{\\f1\\fmodern\\fcharset0 Courier New;}}",
        );
        expect(out).toContain("{\\colortbl;\\red5\\green99\\blue193;}");
        expect(out).toContain("{\\s1\\outlinelevel0\\b\\fs36\\sbasedon0\\snext0 heading 1;}");
      }),
  );

  it.effect("headings use their heading style", () =>
    Effect.gen(function* () {
      expect(yield* write([header(2, [str("H")])])).toContain(
        "\\pard\\s2\\outlinelevel1\\b\\fs32 H\\b0\\fs24\\par",
      );
    }),
  );

  it.effect("options: line ending, default font and size, paper size and margins", () =>
    Effect.gen(function* () {
      const out = yield* write([para([str("x")]), para([str("y")])], {
        lineEnding: Option.some("\r\n"),
        font: Option.some("Times New Roman"),
        fontSize: Option.some(11),
        paperWidth: Option.some(11906),
        paperHeight: Option.some(16838),
        marginLeft: Option.some(1440),
        marginRight: Option.some(1440),
        marginTop: Option.some(720),
        marginBottom: Option.some(720),
      });
      expect(out).toContain("{\\f0\\fswiss\\fcharset0 Times New Roman;}");
      expect(out).toContain(
        "\\paperw11906\\paperh16838\\margl1440\\margr1440\\margt720\\margb720\\f0\\fs22",
      );
      expect(out).toContain("\\pard x\\par\r\n\\pard y\\par\r\n");
      expect(out.replaceAll("\r\n", "")).not.toContain("\n");
    }),
  );
});

describe("RTF reader", () => {
  it.effect("round-trips paragraphs and inline formatting", () =>
    Effect.gen(function* () {
      const input = doc([
        para([str("Hello "), strong([str("bold")]), str(" "), emph([str("italic")])]),
      ]);
      const rtf = yield* makeRtfWriter().write(input);
      const back = yield* makeRtfReader().read(rtf);
      expect(back.blocks.map((block) => block._tag)).toEqual(["Para"]);
      expect(blocksToText(back.blocks)).toBe("Hello bold italic");
      // formatting survived: there is a Strong and an Emph somewhere
      const para0 = back.blocks[0];
      expect(para0?._tag).toBe("Para");
      assert(para0?._tag === "Para");
      const tags = para0.content.map((inline) => inline._tag);
      expect(tags).toContain("Strong");
      expect(tags).toContain("Emph");
      expect(Rtf.is(back)).toBe(true);
    }),
  );

  it.effect("headings round-trip through heading styles", () =>
    Effect.gen(function* () {
      const input = doc([header(1, [str("Title")]), header(3, [str("Sub")]), para([str("body")])]);
      const back = yield* makeRtfReader().read(yield* makeRtfWriter().write(input));
      expect(back.blocks).toEqual(input.blocks);
      expect(Rtf.is(back)).toBe(true);
    }),
  );

  it.effect("\\outlinelevelN and heading-named styles are read as headings, until \\pard", () =>
    Effect.gen(function* () {
      const styled =
        "{\\rtf1{\\stylesheet{\\s0 Normal;}{\\*\\cs10 heading 9;}{\\s2\\b Heading 2;}}" +
        "\\pard\\s2\\b Named\\b0\\par Still\\par\\pard\\outlinelevel3 Outline\\par\\pard Body\\par}";
      const back = yield* makeRtfReader().read(text(styled));
      expect(
        back.blocks.map((block) =>
          Predicate.isTagged(block, "Header") ? `h${block.level}` : block._tag,
        ),
      ).toEqual(["h2", "h2", "h4", "Para"]);
      // the style's own bold is not Strong
      expect(back.blocks[0]).toEqual(header(2, [str("Named")]));
    }),
  );

  it.effect("skips destination groups (font/colour tables)", () =>
    Effect.gen(function* () {
      const input = text(
        "{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red0\\green0\\blue0;}\\pard Visible text\\par}",
      );
      const back = yield* makeRtfReader().read(input);
      expect(blocksToText(back.blocks)).toBe("Visible text");
    }),
  );

  it.effect("decodes \\uN unicode and \\'hh hex escapes", () =>
    Effect.gen(function* () {
      const back = yield* makeRtfReader().read(text("{\\rtf1 caf\\'e9 \\u8212?dash\\par}"));
      expect(blocksToText(back.blocks)).toBe("café —dash");
    }),
  );

  it.effect("control words take signed parameters and eat one trailing space", () =>
    Effect.gen(function* () {
      const back = yield* makeRtfReader().read(
        text("{\\rtf1 \\b1  bold\\b0  plain\\u-3913 ?x\\par}"),
      );
      const block = back.blocks[0];
      expect(block?._tag).toBe("Para");
      assert(block?._tag === "Para");
      expect(block.content.map((inline) => inline._tag)).toEqual(["Strong", "Str"]);
      // -3913 + 65536 = 0xF0B7; its "?" fallback is skipped
      expect(blocksToText(back.blocks)).toBe(" bold plain\uf0b7x");
    }),
  );

  it.effect("control symbols: escaped braces, non-breaking space, ignored symbols", () =>
    Effect.gen(function* () {
      const back = yield* makeRtfReader().read(text("{\\rtf1 a\\{b\\}c\\~d\\|e\\\\f\\'zz\\par}"));
      expect(blocksToText(back.blocks)).toBe("a{b}c\u00a0de\\fzz");
    }),
  );

  it.effect("raw line breaks in the source are ignored", () =>
    Effect.gen(function* () {
      const back = yield* makeRtfReader().read(text("{\\rtf1 one\r\ntwo\nthree\\par}"));
      expect(blocksToText(back.blocks)).toBe("onetwothree");
    }),
  );
});

const readText = (rtf: string) =>
  Effect.gen(function* () {
    return blocksToText((yield* makeRtfReader().read(text(rtf))).blocks);
  });
const readParas = (rtf: string) =>
  Effect.gen(function* () {
    return (yield* makeRtfReader().read(text(rtf))).blocks.map((block) => blocksToText([block]));
  });
const readError = (input: Content) => Effect.flip(makeRtfReader().read(input));

describe("RTF reader: character decoding", () => {
  it.effect("\\'hh is decoded through the document code page", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1\\ansi\\ansicpg1252 \\'93q\\'94 \\'80\\par}")).toBe("“q” €");
      expect(yield* readText("{\\rtf1\\ansi\\ansicpg1251 \\'c0\\'e1\\par}")).toBe("Аб");
    }),
  );

  it.effect("cp1252's 0x80–0x9F decode as the WHATWG windows-1252 characters on every Node", () =>
    Effect.gen(function* () {
      // Node 22's TextDecoder("windows-1252") yields the C1 controls here
      const escapes = Array.makeBy(32, (index) => `\\'${(0x80 + index).toString(16)}`).join("");
      expect(yield* readText(`{\\rtf1\\ansi\\ansicpg1252 ${escapes}\\par}`)).toBe(
        "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ",
      );
      expect(yield* readText("{\\rtf1\\ansi\\ansicpg1252 \\'7e\\'a0\\'e9\\'ff\\par}")).toBe("~ éÿ");
    }),
  );

  it.effect("the DOS code pages of \\pc and \\pca are decoded", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1\\pc \\'80\\'f1\\'f2~\\'ff\\par}")).toBe("Ç±≥~\u00a0");
      expect(yield* readText("{\\rtf1\\pca \\'80\\'f2\\'f3\\par}")).toBe("Ç‗¾");
      expect(
        yield* readText("{\\rtf1{\\fonttbl{\\f0\\fcharset254 Terminal;}}\\f0 \\'e1\\par}"),
      ).toBe("ß");
    }),
  );

  it.effect("an unsupported code page decodes as cp1252", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1\\ansicpg720 \\'93q\\'94\\par}")).toBe("“q”");
    }),
  );

  it.effect("\\'hh is decoded through the active font's \\fcharset, and DBCS pairs combine", () =>
    Effect.gen(function* () {
      const rtf =
        "{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Arial;}{\\f1\\fnil\\fcharset128 MS Mincho;}}" +
        "\\f1 \\'82\\'a0\\'83e\\f0 \\'e9\\par}";
      // \'83e: a lead byte escaped, its trail byte written literally
      expect(yield* readText(rtf)).toBe("あテé");
    }),
  );

  it.effect("\\cpg on a font overrides its \\fcharset", () =>
    Effect.gen(function* () {
      expect(
        yield* readText(
          "{\\rtf1\\ansi{\\fonttbl{\\f0\\fcharset0\\cpg1253 Greek;}}\\f0 \\'e1\\par}",
        ),
      ).toBe("α");
    }),
  );

  it.effect("Bytes input is 7-bit RTF: 8-bit bytes go through the code page, not UTF-8", () =>
    Effect.gen(function* () {
      const source = new Uint8Array([
        ...ascii("{\\rtf1\\ansi caf"),
        0xe9,
        0x20,
        0x93,
        ...ascii("\\par}"),
      ]);
      expect(blocksToText((yield* makeRtfReader().read(bytes(source))).blocks)).toBe("café “");
    }),
  );

  it.effect("\\ucN sets the fallback length, and \\uc0 skips nothing", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1\\uc0 a\\u8212 bc\\par}")).toBe("a—bc");
      expect(yield* readText("{\\rtf1\\uc2 a\\u8212??bc\\par}")).toBe("a—bc");
      // \uc is scoped to its group
      expect(yield* readText("{\\rtf1 {\\uc2 \\u8212??}\\u8212?x\\par}")).toBe("——x");
    }),
  );

  it.effect("a \\'hh fallback counts as one character", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1 \\u8212\\'97x\\par}")).toBe("—x");
    }),
  );

  it.effect("\\u surrogate pairs combine; negative values are N + 65536", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1 a\\u-10179?\\u-8704?b\\par}")).toBe("a\u{1f600}b");
      expect(yield* readText("{\\rtf1 \\u-1?\\par}")).toBe("￿");
      // an unpaired surrogate is replaced, not kept as an ill-formed string
      expect(yield* readText("{\\rtf1 \\u-10179?x\\par}")).toBe("�x");
    }),
  );

  it.effect("an out-of-range \\u parameter fails with a DocumentParseError, not a defect", () =>
    Effect.forEach(
      ["-99999", "-32769", "65536", "99999999999"],
      (param) =>
        Effect.map(readError(text(`{\\rtf1 \\u${param}?\\par}`)), (error) =>
          expect(error._tag).toBe("DocumentParseError"),
        ),
      { concurrency: 1, discard: true },
    ),
  );
});

describe("RTF reader: formatting state", () => {
  it.effect("\\plain resets character formatting", () =>
    Effect.gen(function* () {
      const back = yield* makeRtfReader().read(text("{\\rtf1 \\b\\i bold\\plain not\\par}"));
      const block = back.blocks[0];
      expect(block?._tag).toBe("Para");
      assert(block?._tag === "Para");
      expect(block.content.map((inline) => inline._tag)).toEqual(["Strong", "Str"]);
      expect(blocksToText(back.blocks)).toBe("boldnot");
    }),
  );

  it.effect("special-character control words and control symbols", () =>
    Effect.gen(function* () {
      const rtf =
        "{\\rtf1 don\\rquote t \\lquote a\\rquote  \\ldblquote b\\rdblquote  1\\endash 2\\emdash 3\\bullet " +
        "\\enspace\\emspace\\qmspace\\zwj\\zwnj\\zwbo\\zwnbo x\\-y\\_z\\par}";
      expect(yield* readText(rtf)).toBe("don’t ‘a’ “b” 1–2—3•   ‍‌​⁠x­y‑z");
    }),
  );
});

describe("RTF reader: destinations and structure", () => {
  it.effect("sections, pages and columns break paragraphs", () =>
    Effect.gen(function* () {
      expect(yield* readParas("{\\rtf1 a\\sect b\\page c\\column d}")).toEqual([
        "a",
        "b",
        "c",
        "d",
      ]);
    }),
  );

  it.effect(
    "footnotes, hidden text, deletions, field instructions and list text are not body text",
    () =>
      Effect.gen(function* () {
        expect(yield* readParas("{\\rtf1 a{\\footnote \\pard note\\par}b\\par}")).toEqual(["ab"]);
        expect(yield* readText("{\\rtf1 a{\\v hidden}b\\v x\\v0 c\\par}")).toBe("abc");
        expect(yield* readText("{\\rtf1 a{\\deleted gone}b\\par}")).toBe("ab");
        expect(
          yield* readText(
            '{\\rtf1 {\\field{\\fldinst HYPERLINK "https://example.com"}{\\fldrslt link}}\\par}',
          ),
        ).toBe("link");
        expect(yield* readText("{\\rtf1 {\\listtext \\'b7\\tab}item\\par}")).toBe("item");
      }),
  );

  it.effect("unstarred destinations are skipped", () =>
    Effect.gen(function* () {
      const words = [
        "annotation",
        "atnid",
        "atnauthor",
        "object",
        "objdata",
        "nonshppict",
        "shp",
        "shpinst",
        "shprslt",
        "xe",
        "tc",
        "header",
        "headerf",
        "footerl",
        "ftnsep",
        "ftnsepc",
        "ftncn",
        "revtbl",
        "pgdsctbl",
        "filetbl",
        "listtable",
        "listoverridetable",
        "rsidtbl",
        "generator",
        "xmlnstbl",
        "themedata",
        "colorschememapping",
        "datastore",
        "latentstyles",
        "mmathPr",
      ];
      yield* Effect.forEach(
        words,
        (word) =>
          Effect.map(readText(`{\\rtf1 a{\\${word} hidden}b\\par}`), (read) =>
            expect(read).toBe("ab"),
          ),
        { concurrency: 1, discard: true },
      );
    }),
  );
});

describe("RTF reader: lexer and robustness", () => {
  it.effect("\\binN data is skipped, even when it contains braces", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1 a{\\pict\\bin4 }}{x}b\\par}")).toBe("ab");
      expect(yield* readText("{\\rtf1 a\\bin3 {}\\c\\par}")).toBe("ac");
    }),
  );

  it.effect("a bare - after a control word is text, not a parameter", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1 x\\tab-y\\par}")).toBe("x\t-y");
    }),
  );

  it.effect("text after the outermost group is ignored", () =>
    Effect.gen(function* () {
      expect(yield* readParas("{\\rtf1 a\\par}garbage\\par")).toEqual(["a"]);
    }),
  );

  it.effect("non-RTF input fails with a DocumentParseError", () =>
    Effect.gen(function* () {
      expect((yield* readError(text("hello world")))._tag).toBe("DocumentParseError");
    }),
  );
});

const readBlocks = (body: string) =>
  Effect.map(makeRtfReader().read(text(`{\\rtf1 ${body}}`)), ({ blocks }) =>
    blocks.map((block) => blocksToText([block])),
  );
const shapeOf = (content: string) =>
  `{\\shp{\\*\\shpinst\\shpleft0{\\sp{\\sn shapeType}{\\sv 202}}{\\shptxt ${content}}}` +
  "{\\shprslt{\\*\\do{\\dptxbxtext again\\par}}}}";

describe("RTF reader: text boxes", () => {
  it.effect("go after the paragraph they are anchored in, which keeps its own properties", () =>
    Effect.gen(function* () {
      const { blocks } = yield* makeRtfReader().read(
        text(
          `{\\rtf1\\pard\\outlinelevel0{\\b a${shapeOf("\\pard one\\par two")}b}\\par\\pard c\\par}`,
        ),
      );
      expect(blocks).toEqual([
        header(1, [strong([str("a")]), strong([str("b")])]),
        para([str("one")]),
        para([str("two")]),
        para([str("c")]),
      ]);
    }),
  );

  it.effect("in Word 6 drawings, groups of shapes, other text boxes and table cells are read", () =>
    Effect.gen(function* () {
      expect(
        yield* readBlocks("a{\\*\\do\\dptxbx{\\dptxbxtext\\pard box\\par}\\dpx0}\\par"),
      ).toEqual(["a", "box"]);
      expect(
        yield* readBlocks(
          `{\\shpgrp{\\*\\shpinst${shapeOf("one\\par")}${shapeOf("two\\par")}}}\\par`,
        ),
      ).toEqual(["one", "two"]);
      expect(yield* readBlocks(`a${shapeOf(`one${shapeOf("inner")}\\par two`)}\\par`)).toEqual([
        "a",
        "one",
        "inner",
        "two",
      ]);
      const [table, ...others] = (yield* makeRtfReader().read(
        text(
          `{\\rtf1\\trowd\\cellx1000\\cellx2000\\intbl a${shapeOf("box\\par")}\\cell b\\cell\\row\\pard}`,
        ),
      )).blocks;
      assert(Predicate.isTagged(table, "Table"));
      expect(table.body[0]?.cells.map(({ content }) => content)).toEqual([
        [para([str("a")]), para([str("box")])],
        [para([str("b")])],
      ]);
      expect(others).toEqual([]);
    }),
  );

  it.effect("are left out where the text around them is, and end where the source does", () =>
    Effect.gen(function* () {
      expect(yield* readBlocks(`{\\header ${shapeOf("no")}}{\\v ${shapeOf("no")}}a\\par`)).toEqual([
        "a",
      ]);
      const { blocks } = yield* makeRtfReader().read(
        text("{\\rtf1 a{\\shp{\\*\\shpinst{\\shptxt one\\par two"),
      );
      expect(blocksToText(blocks)).toBe("a\none\ntwo");
    }),
  );
});

describe("RTF reader: destinations", () => {
  it.effect("\\* before a character style starts none", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1{\\i0\\*\\cs7 shown}{\\*\\other hidden}\\par}")).toBe("shown");
    }),
  );

  it.effect("\\upr gives its Unicode text", () =>
    Effect.gen(function* () {
      expect(yield* readText("{\\rtf1{\\upr{a?}{\\*\\ud{a\\u945 ?}}}b\\par}")).toBe("aαb");
      expect(yield* readText("{\\rtf1{\\header{\\upr{a}{\\*\\ud{a}}}}b\\par}")).toBe("b");
    }),
  );
});

const skippedDetails = (body: string) =>
  Effect.map(collectDiagnostics(makeRtfReader().read(text(`{\\rtf1 ${body}}`))), ([, found]) =>
    found.map((data) => [data.code, data.detail]),
  );

describe("RTF content the reader leaves out", () => {
  it.effect("counts footnotes, pictures and headers, a picture and its fallback once", () =>
    Effect.gen(function* () {
      expect(
        yield* skippedDetails(
          "{\\header top\\par}a{\\footnote one}b{\\*\\footnote two}" +
            "{\\*\\shppict{\\pict 00}}{\\nonshppict{\\pict 00}}\\par",
        ),
      ).toEqual([
        ["rtf.contentSkipped", "headers are not read: 1 left out"],
        ["rtf.contentSkipped", "footnotes are not read: 2 left out"],
        ["rtf.contentSkipped", "pictures are not read: 1 left out"],
      ]);
    }),
  );

  it.effect("counts the shapes without text, a group of them once", () =>
    Effect.gen(function* () {
      const line = "{\\shp{\\*\\shpinst{\\sp{\\sn shapeType}{\\sv 20}}}}";
      expect(
        yield* skippedDetails(
          `${line}{\\shpgrp{\\*\\shpinst${line}${line}}}{\\shp{\\*\\shpinst{\\shptxt a}}}\\par`,
        ),
      ).toEqual([["rtf.contentSkipped", "shapes are not read: 2 left out"]]);
    }),
  );

  it.effect("says nothing of document tables, field instructions or deleted content", () =>
    Effect.gen(function* () {
      expect(
        yield* skippedDetails(
          "{\\fonttbl{\\f0 Arial;}}{\\info{\\title t}}{\\deleted{\\footnote gone}}" +
            '{\\field{\\*\\fldinst HYPERLINK "x"}{\\fldrslt y}}\\par',
        ),
      ).toEqual([]);
    }),
  );
});
