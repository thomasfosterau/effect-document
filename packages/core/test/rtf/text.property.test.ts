import { it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { assert, describe } from "vite-plus/test";
import { blocksToText, document, para, str } from "@thomasfosterau/effect-document/Document";
import { bytes, contentToText, text } from "@thomasfosterau/effect-document/Io";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type Rtf } from "../../src/rtf/index.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

/** Any UTF-16 code units: control characters, lone surrogates and pairs among them. */
const anyText = Arbitrary.map(
  Arbitrary.array(
    Arbitrary.schema(
      Schema.Union([between(1, 0xff_ff), between(1, 0x7f), between(0x1_00_00, 0x10_ff_ff)]),
    ),
    {
      maxLength: 30,
    },
  ),
  (codes) => codes.map((point) => String.fromCodePoint(point)).join(""),
);

/** Pieces of RTF, which the reader must take in any order. */
const PIECES = (
  "{|}|{|}|{|}| |;|a|\\*|\\'e9|\\'8|\\u945 ?|\\u-10179|\\uc2|\\bin3 |\\|\u0093|" +
  "\\shp|\\shpgrp|\\do|\\shptxt |\\dptxbxtext |\\shprslt|\\upr|\\ud |" +
  "\\trowd|\\cellx900|\\intbl|\\itap2|\\cell |\\nestcell |\\row |\\nestrow |\\nesttableprops|" +
  "\\par |\\pard|\\plain|\\b|\\v|\\s1|\\f1 |\\outlinelevel0|\\line |" +
  "\\stylesheet|\\fonttbl|\\fcharset128 |\\header |\\footnote "
).split("|");
const anyRtf = Arbitrary.map(
  Arbitrary.array(Arbitrary.schema(between(0, PIECES.length - 1)), { maxLength: 60 }),
  (picks) => `{\\rtf1${picks.map((pick) => PIECES[pick]).join("")}`,
);

describe("RTF over arbitrary input", () => {
  it.effect("any text written is read back, but for lone surrogates", () =>
    Effect.gen(function* () {
      const result = yield* Arbitrary.checkEffect(
        anyText,
        (content) =>
          Effect.gen(function* () {
            const doc = trustAs<FeaturesOf<typeof Rtf>>(document([para([str(content)])]));
            const source = contentToText(yield* makeRtfWriter().write(doc));
            const back = yield* makeRtfReader().read(bytes(new TextEncoder().encode(source)));

            return blocksToText(back.blocks) === content.toWellFormed();
          }),
        { runs: 300, seed: 97 },
      );
      assert.strictEqual(Arbitrary.formatCheckFailure(result), undefined);
    }),
  );

  it.effect("any sequence of control words and groups is read, text kept as text or as bytes", () =>
    Effect.gen(function* () {
      const result = yield* Arbitrary.checkEffect(
        anyRtf,
        (source) =>
          Effect.gen(function* () {
            yield* makeRtfReader().read(text(source));
            yield* makeRtfReader().read(
              bytes(Uint8Array.from(source, (char) => char.charCodeAt(0))),
            );

            return true;
          }),
        { runs: 500, seed: 97 },
      );
      assert.strictEqual(Arbitrary.formatCheckFailure(result), undefined);
    }),
  );
});
