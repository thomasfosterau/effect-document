/** The layout a written slide is on, and the shapes that take their place from it. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, unzipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  document,
  link,
  type Meta,
  para,
  Placeholder,
  type Shape,
  ShapeGeometry,
  slide,
  slideShow,
  str,
  textBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePptxReader, makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";

const ph = (placeholderType: string, idx?: number, geometry?: ShapeGeometry) =>
  new Placeholder({
    placeholderType,
    idx: Option.fromUndefinedOr(idx),
    geometry: Option.fromUndefinedOr(geometry),
    content: [para([str("text")])],
  });
const box = textBox([para([str("text")])]);
const PLACED = new ShapeGeometry({ x: 10, y: 20, width: 300, height: 40 });

const write = (shapes: ReadonlyArray<Shape>, meta: Meta = {}) =>
  makePptxWriter().write(
    trustAs<FeaturesOf<typeof Pptx>>(
      document([slideShow([slide(shapes, [para([str("note")])])])], meta),
    ),
  );

/** A slide's layout, how many of its shapes state their place, and all their places. */
const laidOut = (...shapes: ReadonlyArray<Shape>) =>
  Effect.gen(function* () {
    const content = yield* write(shapes);
    assert(Predicate.isTagged(content, "Bytes"));
    const xml = strFromU8(unzipSync(content.bytes)["ppt/slides/slide1.xml"] ?? new Uint8Array());
    const { blocks } = yield* makePptxReader().read(content);

    const [show] = blocks;
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    const [first] = show.slides;
    return {
      layout: Option.getOrElse(first?.layout ?? Option.none(), () => "none"),
      stated: xml.split("<a:xfrm").length - 1,
      places: (first?.shapes ?? []).flatMap(({ geometry }) => Option.toArray(geometry)),
    };
  });

describe("PPTX layouts", () => {
  it.effect.each([
    ["a title and text", [ph("title"), ph("body", 1)], "Title and Text", 0],
    ["a title slide", [ph("ctrTitle"), ph("subTitle", 1)], "Title Slide", 0],
    ["a title", [ph("title")], "Title Only", 0],
    ["a text box", [box], "Blank", 1],
    ["nothing", [], "Blank", 0],
    // the text shares the room below the title
    ["a text box besides", [ph("title"), ph("body", 1), box], "Title and Text", 2],
    ["a placed title", [ph("title", undefined, PLACED), ph("body", 1)], "Title and Text", 1],
    ["text without a title", [ph("body", 1)], "Title and Text", 1],
    // PowerPoint would not match it to the layout's
    ["text of another index", [ph("title"), ph("body", 7)], "Title and Text", 1],
    ["two titles", [ph("title"), ph("title")], "Title Only", 1],
  ] as const)("%s", ([, shapes, layout, stated]) =>
    Effect.gen(function* () {
      const written = yield* laidOut(...shapes);
      expect(written).toMatchObject({ layout, stated });
      expect(written.places).toHaveLength(shapes.length);
      const ordered = written.places.toSorted((place, right) => place.y - right.y);
      expect(ordered.every(({ y: yValue, height }) => yValue >= 0 && yValue + height <= 540)).toBe(
        true,
      );
      expect(
        ordered
          .slice(1)
          .every(
            ({ y: yValue }, index) =>
              yValue >= (ordered[index]?.y ?? 0) + (ordered[index]?.height ?? 0),
          ),
      ).toBe(true);
    }),
  );

  it.effect.each([
    ["fr-CA", ["fr-CA"]],
    ["", []],
    ['en" x="', []],
  ] as const)("text in the language %j", ([lang, expected]) =>
    Effect.gen(function* () {
      const shapes = [textBox([para([str("a"), link([str("b")], "https://example.com")])])];
      const content = yield* write(shapes, { lang });
      assert(Predicate.isTagged(content, "Bytes"));
      const parts = unzipSync(content.bytes);
      for (const path of ["ppt/slides/slide1.xml", "ppt/notesSlides/notesSlide1.xml"]) {
        const xml = strFromU8(parts[path] ?? new Uint8Array());
        expect([
          ...new Set([...xml.matchAll(/ lang="([^"]*)"/g)].map((match) => match[1])),
        ]).toEqual(expected);
      }
    }),
  );
});
