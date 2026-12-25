/** Prose to slides: a Word document converted to PPTX with `toSlides`. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import {
  convert,
  document,
  header,
  para,
  shapeToText,
  str,
  toSlides,
  trustAs,
} from "@thomasfosterau/effect-document";
import { Docx, Pptx } from "@thomasfosterau/effect-document/ooxml";

describe("convert with toSlides", () => {
  it.effect("makes a deck of a Word document", () =>
    Effect.gen(function* () {
      const input = yield* Docx.makeDocxWriter().write(
        trustAs(
          document([
            header(1, [str("One")]),
            para([str("first")]),
            header(1, [str("Two")]),
            para([str("second")]),
          ]),
        ),
      );
      const { content, loss } = yield* convert({
        from: Docx.format,
        to: Pptx.format,
        input,
        transform: Option.some(toSlides),
      });
      expect(loss.isLossless).toBe(true);
      const { blocks } = yield* Pptx.makePptxReader().read(content);
      const [show] = blocks;
      assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
      expect(show.slides.map(({ shapes }) => shapes.map(shapeToText))).toEqual([
        ["One", "first"],
        ["Two", "second"],
      ]);
    }),
  );
});
