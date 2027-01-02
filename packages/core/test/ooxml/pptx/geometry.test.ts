/** Where PPTX shapes sit on a slide: `a:xfrm`, the groups around it, and what is written back. */

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, expect } from "vite-plus/test";
import {
  ColSpec,
  document,
  para,
  Placeholder,
  type Shape,
  type ShapeFlip,
  ShapeGeometry,
  slide,
  slideShow,
  str,
  Table,
  TableCell,
  TableRow,
  TableShape,
  textBox,
  TextBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, type Content } from "@thomasfosterau/effect-document/Io";
import { makePptxReader, makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";

const SLIDE = "ppt/slides/slide1.xml";
const write = (...shapes: ReadonlyArray<Shape>) =>
  makePptxWriter().write(trustAs<FeaturesOf<typeof Pptx>>(document([slideShow([slide(shapes)])])));
const partsOf = (content: Content) => {
  assert(Predicate.isTagged(content, "Bytes"));
  return unzipSync(content.bytes);
};
const read = (content: Content) =>
  Effect.map(makePptxReader().read(content), ({ blocks: [show] }) => {
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    return show.slides.flatMap(({ shapes }) => shapes);
  });

type Numbers = readonly [x: number, y: number, width: number, height: number];
const emu = (points: number): number => points * 12_700;
/** An `a:xfrm` in points, with a group's own coordinates. */
const xfrm = ([xValue, yValue, width, height]: Numbers, attrs = "", own?: Numbers) => {
  const [chX, chY, chWidth, chHeight] = own ?? [0, 0, 0, 0];
  return (
    `<a:xfrm ${attrs}><a:off x="${emu(xValue)}" y="${emu(yValue)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/>` +
    `${own === undefined ? "" : `<a:chOff x="${emu(chX)}" y="${emu(chY)}"/><a:chExt cx="${emu(chWidth)}" cy="${emu(chHeight)}"/>`}</a:xfrm>`
  );
};
const box = (place: string) => `<p:sp><p:nvSpPr/><p:spPr>${place}</p:spPr><p:txBody/></p:sp>`;
const group = (place: string, ...shapes: ReadonlyArray<string>) =>
  `<p:grpSp><p:grpSpPr>${place}</p:grpSpPr>${shapes.join("")}</p:grpSp>`;

/** The place of the one shape on a slide of `shapes`, to a thousandth of a point. */
const placeIn = (shapes: string) =>
  Effect.gen(function* () {
    const xml = `<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
    const parts = { ...partsOf(yield* write()), [SLIDE]: strToU8(xml) };
    const [shape] = yield* read(bytes(zipSync(parts)));

    return Option.map(
      Option.flatMap(Option.fromUndefinedOr(shape), ({ geometry }) => geometry),
      ({ x: xValue, y: yValue, width, height, rotation, flip }) => [
        ...[xValue, yValue, width, height, Option.getOrElse(rotation, () => 0)].map(
          (count) => Math.round(count * 1000) / 1000,
        ),
        Option.getOrElse(flip, () => "none"),
      ],
    );
  });

const geometry = (
  [xValue, yValue, width, height]: Numbers,
  rotation = Option.none<number>(),
  flip = Option.none<ShapeFlip>(),
) => Option.some(new ShapeGeometry({ x: xValue, y: yValue, width, height, rotation, flip }));

const DOUBLED = xfrm([100, 100, 200, 100], "", [0, 0, 100, 50]);
const MIRRORED = xfrm([100, 100, 200, 100], `flipH="1"`, [0, 0, 200, 100]);
const TURNED = xfrm([100, 100, 200, 100], `rot="5400000"`, [0, 0, 100, 50]);

/** How far down a slide a shape is. */
const top = (shape?: Shape): Option.Option<number> =>
  Option.map(
    Option.flatMap(Option.fromUndefinedOr(shape), ({ geometry: place }) => place),
    ({ y: yValue }) => yValue,
  );

describe("PPTX shape geometry", () => {
  it.effect.each([
    [
      "on its own",
      box(xfrm([1, 2, 30, 40], `rot="-5400000" flipV="1"`)),
      [1, 2, 30, 40, 270, "vertical"],
    ],
    [
      "in a group that moves and scales it",
      group(DOUBLED, box(xfrm([10, 10, 20, 20]))),
      [120, 120, 40, 40, 0, "none"],
    ],
    // its centre, 80 left and 30 above the group's, goes 30 right of it and 80 above
    ["in a turned group", group(TURNED, box(xfrm([0, 0, 20, 20]))), [210, 50, 40, 40, 90, "none"]],
    // mirrored about the middle, a turn goes the other way
    [
      "in a flipped group",
      group(MIRRORED, box(xfrm([0, 0, 20, 20], `rot="1800000"`))),
      [280, 100, 20, 20, 330, "horizontal"],
    ],
    [
      "in a group in a group",
      group(
        DOUBLED,
        group(xfrm([10, 0, 10, 10], "", [500, 500, 100, 100]), box(xfrm([550, 500, 50, 100]))),
      ),
      [130, 100, 10, 20, 0, "none"],
    ],
    [
      "flipped twice",
      group(MIRRORED, group(MIRRORED, box(xfrm([0, 0, 20, 20])))),
      [0, 200, 20, 20, 0, "none"],
    ],
    ["in a group without a place", group("", box(xfrm([1, 2, 3, 4]))), [1, 2, 3, 4, 0, "none"]],
    [
      "in a group without a size of its own",
      group(xfrm([10, 10, 50, 50], "", [0, 0, 0, 0]), box(xfrm([0, 0, 5, 5]))),
      [35, 35, 5, 5, 0, "none"],
    ],
  ] as const)("reads a shape %s", ([, shapes, expected]) =>
    Effect.gen(function* () {
      expect(yield* placeIn(shapes)).toEqual(Option.some(expected));
    }),
  );

  it.effect("reads no place for a shape without one", () =>
    Effect.gen(function* () {
      expect(yield* placeIn(box(`<a:xfrm rot="60000"/>`))).toEqual(Option.none());
    }),
  );

  it.effect("writes shapes where they are, and the others below each other", () =>
    Effect.gen(function* () {
      const content = [para([str("x")])];
      const placed = [
        new TextBox({ geometry: geometry([1.5, 2, 30, 40], Option.some(12.5)), content }),
        new Placeholder({
          geometry: geometry([500, 400, 100, 90], Option.none(), Option.some("both")),
          placeholderType: "body",
          content,
        }),
      ];
      const [first, firstShape, second, secondShape] = yield* read(
        yield* write(textBox(content), ...placed.slice(0, 1), textBox(content), ...placed.slice(1)),
      );
      expect([firstShape, secondShape]).toEqual(placed);
      expect(Option.getOrElse(top(second), () => 0)).toBeGreaterThan(
        Option.getOrElse(top(first), () => Infinity),
      );
    }),
  );

  it.effect("fits a table to its place, and puts its caption above", () =>
    Effect.gen(function* () {
      const row = new TableRow({
        cells: ["a", "b"].map((text) => new TableCell({ content: [para([str(text)])] })),
      });
      const table = new Table({
        caption: Option.some([str("Title")]),
        colSpecs: [
          new ColSpec({ width: Option.some(0.3) }),
          new ColSpec({ width: Option.some(0.1) }),
        ],
        head: [],
        body: [row, row],
        foot: [],
      });
      const written = yield* write(
        new TableShape({ geometry: geometry([100, 200, 400, 60]), table }),
      );
      const shapes = yield* read(written);
      expect(shapes.map((shape) => shape.geometry)).toEqual([
        geometry([100, 170, 400, 30]),
        geometry([100, 200, 400, 60]),
      ]);
      const xml = strFromU8(partsOf(written)[SLIDE] ?? new Uint8Array());
      expect(xml).toContain(`<a:gridCol w="3810000"/><a:gridCol w="1270000"/>`);
    }),
  );
});
