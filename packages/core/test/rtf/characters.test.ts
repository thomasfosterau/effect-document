import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";
import {
  blocksToText,
  document,
  emph,
  header,
  para,
  smallCaps,
  str,
  strikeout,
  subscript,
  superscript,
  underline,
} from "@thomasfosterau/effect-document/Document";
import { text } from "@thomasfosterau/effect-document/Io";
import { narrow } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, Rtf } from "../../src/rtf/index.ts";

const read = (body: string) =>
  Effect.map(makeRtfReader().read(text(`{\\rtf1 ${body}}`)), ({ blocks }) => blocks);

describe("RTF character formatting", () => {
  it.effect("superscript, subscript and small caps are read until they are turned off", () =>
    Effect.gen(function* () {
      expect(
        yield* read(
          "a\\super b\\nosupersub c\\sub d\\super e\\super0 f\\scaps g\\scaps0 h\\super i\\plain j",
        ),
      ).toEqual([
        para([
          str("a"),
          superscript([str("b")]),
          str("c"),
          subscript([str("d")]),
          superscript([str("e")]),
          str("f"),
          smallCaps([str("g")]),
          str("h"),
          superscript([str("i")]),
          str("j"),
        ]),
      ]);
    }),
  );

  it.effect("text moved by a fifth of its size or more is superscript or subscript", () =>
    Effect.gen(function* () {
      expect(yield* read("a{\\fs16\\dn4 b}{\\up6\\fs22 c}{\\up d}{\\dn0 e}")).toEqual([
        para([
          str("a"),
          subscript([str("b")]),
          superscript([str("c")]),
          superscript([str("d")]),
          str("e"),
        ]),
      ]);
      // what a scanner's OCR does to fit the page
      expect(yield* read("{\\fs104\\dn19 1}{\\fs30\\up2 j}{\\fs0\\up0 k}")).toEqual([
        para([str("1"), str("j"), str("k")]),
      ]);
    }),
  );

  it.effect(
    "every kind of underline is one, its colour is not, and a double strike is a strike",
    () =>
      Effect.gen(function* () {
        expect(
          yield* read(
            "{\\uldb a}{\\ulc2 b}{\\ulwave c}\\ulw d\\ulw0 e\\ulth f\\ulnone g{\\striked1 h}",
          ),
        ).toEqual([
          para([
            underline([str("a")]),
            str("b"),
            underline([str("c")]),
            underline([str("d")]),
            str("e"),
            underline([str("f")]),
            str("g"),
            strikeout([str("h")]),
          ]),
        ]);
      }),
  );

  it.effect("what a heading's style looks like is not formatting of its text", () =>
    Effect.gen(function* () {
      const styles = "{\\stylesheet{\\s1\\b\\i\\scaps\\outlinelevel0 heading 1;}}";
      expect(yield* read(`${styles}\\s1\\b\\i\\scaps A\\ul B\\par\\pard\\plain\\i C\\par`)).toEqual(
        [header(1, [str("A"), underline([str("B")])]), para([emph([str("C")])])],
      );
    }),
  );

  it.effect("round-trips", () =>
    Effect.gen(function* () {
      const blocks = [
        para([str("x"), superscript([str("2")]), subscript([str("i")]), smallCaps([str("nato")])]),
      ];
      const { document: doc, loss } = narrow(document(blocks), Rtf);
      expect(loss.isLossless).toBe(true);
      const back = yield* makeRtfReader().read(yield* makeRtfWriter().write(doc));
      expect(back.blocks).toEqual(blocks);
    }),
  );
});

/** A `SYMBOL` field with its result. */
const field = (instruction: string, result = "") =>
  `{\\field{\\*\\fldinst SYMBOL ${instruction}}{\\fldrslt ${result}}}`;

describe("RTF text in symbol fonts", () => {
  const FONTS =
    "{\\fonttbl{\\f0\\fcharset0 Arial;}{\\f3\\froman\\fcharset2{\\*\\panose 05050102010706020507}Symbol;}" +
    "{\\f10\\fnil\\fcharset2 Wingdings{\\*\\falt Arial};}{\\f11\\fcharset2 Unknown;}{\\f12\\fcharset0 Symbol;}}";

  it.effect("is the characters it shows, however their codes are written", () =>
    Effect.gen(function* () {
      const body = `${FONTS}{\\f3 a\\'b7\\u-3999?\\u98? \\emdash\\~}{\\f10 \\'fc}{\\f11 a\\'b7}{\\f12 a}a`;
      expect(blocksToText(yield* read(body))).toBe("α•αβ —\u00a0✓a·aa");
    }),
  );

  it.effect("a SYMBOL field is its character, in the font it names or the text's", () =>
    Effect.gen(function* () {
      const body =
        `${FONTS}${field('183 \\\\f "Symbol" \\\\s 10')}${field("0xe0 \\\\f Wingdings")}{\\f3 ${field("97", "a")}}` +
        `${field('108 \\\\f "Arial"')}${field("8364 \\\\u")}${field("128")}.`;
      expect(blocksToText(yield* read(body))).toBe("•🡪αl€€.");
    }),
  );
});
