/** The heights of shapes without a place of their own, and text scaled to its box. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, unzipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  document,
  para,
  placeholder,
  type Shape,
  ShapeGeometry,
  slide,
  slideShow,
  str,
  table,
  TableShape,
  textBox,
  TextBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";

const HEIGHT = 6_858_000;
const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => para([str(`Line ${index + 1}`)]));
const title = placeholder("title", [para([str("Title")])]);
const tableOf = (rows: number): TableShape =>
  new TableShape({
    table: table({ rows: Array.from({ length: rows }, () => [[para([str("cell")])]]) }),
  });

/** Where a slide's shapes start and end, and the scales of its text. */
const laidOut = (...shapes: ReadonlyArray<Shape>) =>
  Effect.map(
    makePptxWriter().write(
      trustAs<FeaturesOf<typeof Pptx>>(document([slideShow([slide(shapes)])])),
    ),
    (content) => {
      assert(Predicate.isTagged(content, "Bytes"));
      const xml = strFromU8(unzipSync(content.bytes)["ppt/slides/slide1.xml"] ?? new Uint8Array());
      return {
        boxes: [...xml.matchAll(/<a:off x="\d+" y="(\d+)"\/><a:ext cx="\d+" cy="(\d+)"/g)].map(
          ([, text, height]) => [Number(text), Number(text) + Number(height)] as const,
        ),
        scales: [...xml.matchAll(/fontScale="(\d+)"/g)].map(([, scale]) => Number(scale)),
      };
    },
  );

describe("PPTX fitting", () => {
  it.effect("leaves short text its usual box and size", () =>
    Effect.gen(function* () {
      const { boxes, scales } = yield* laidOut(title, textBox(lines(1)));
      expect(boxes.map(([top, end]) => end - top)).toEqual([1_000_000]);
      expect(scales).toEqual([]);
    }),
  );

  it.effect("gives long text the height it needs before making it smaller", () =>
    Effect.gen(function* () {
      const long = yield* laidOut(title, textBox(lines(14)), textBox(lines(1)));
      expect(long.scales).toEqual([]);
      const longer = yield* laidOut(title, textBox(lines(40)));
      expect(longer.scales).toHaveLength(1);
      for (const { boxes } of [long, longer]) {
        expect(boxes.at(-1)?.[1]).toBeLessThanOrEqual(HEIGHT);
        expect(boxes.slice(1).every(([top], index) => top > (boxes[index]?.[1] ?? 0))).toBe(true);
      }
    }),
  );

  it.effect("makes text smaller next to a table, no lower than a quarter", () =>
    Effect.gen(function* () {
      const some = yield* laidOut(title, tableOf(10), textBox(lines(10)));
      expect(some.boxes.at(-1)?.[1]).toBeLessThanOrEqual(HEIGHT);
      expect(some.scales).toHaveLength(1);
      const { scales } = yield* laidOut(title, tableOf(40), textBox(lines(10)));
      expect(scales).toEqual([25_000]);
    }),
  );

  it.effect("keeps a shape's own place, its text made to fit there", () =>
    Effect.gen(function* () {
      const geometry = Option.some(new ShapeGeometry({ x: 0, y: 0, width: 720, height: 72 }));
      const { boxes, scales } = yield* laidOut(new TextBox({ geometry, content: lines(6) }), title);
      expect(boxes[0]).toEqual([0, 72 * 12_700]);
      expect(scales).toEqual([50_000]);
    }),
  );
});
