/** The size of a deck's slides, in points, and what the writer lays out by it. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  bulletList,
  document,
  para,
  slide,
  SlideShow,
  SlideSize,
  str,
  textBox,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics, type Content } from "@thomasfosterau/effect-document/Io";
import { makePptxReader, makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";

const PRESENTATION = "ppt/presentation.xml";
const NO_SIZE = Option.none<readonly [number, number]>();
const of = (width: number, height: number) => Option.some([width, height] as const);

/** Writes slide shows of these sizes, each of one slide with a list. */
const write = (...sizes: ReadonlyArray<Option.Option<readonly [number, number]>>) =>
  Effect.gen(function* () {
    const shows = sizes.map(
      (size) =>
        new SlideShow({
          size: Option.map(size, ([width, height]) => new SlideSize({ width, height })),
          slides: [slide([textBox([bulletList([[para([str("x")])]])])])],
        }),
    );
    const [content, diagnostics] = yield* collectDiagnostics(
      makePptxWriter().write(trustAs<FeaturesOf<typeof Pptx>>(document(shows))),
    );

    return { content, codes: diagnostics.map((diagnostic) => diagnostic.code) };
  });
const partsOf = (content: Content) => {
  assert(Predicate.isTagged(content, "Bytes"));
  return unzipSync(content.bytes);
};
const partOf = (content: Content, path: string): string =>
  strFromU8(partsOf(content)[path] ?? new Uint8Array());
const readSize = (content: Content) =>
  Effect.map(makePptxReader().read(content), ({ blocks: [show] }) => {
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    return Option.map(show.size, ({ width, height }) => [width, height] as const);
  });
/** The numbers `pattern` captures in the first slide. */
const numbers = (content: Content, pattern: RegExp): ReadonlyArray<number> =>
  (pattern.exec(partOf(content, "ppt/slides/slide1.xml")) ?? []).slice(1).map(Number);

const BOX = /<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/;

describe("PPTX slide size", () => {
  it.effect.each([
    ["PowerPoint's own", NO_SIZE, of(960, 540), []],
    ["4:3", of(720, 540), of(720, 540), []],
    ["a third of a point", of(1000 / 3, 250), of(4_233_333 / 12_700, 250), []],
    ["portrait", of(540, 720), of(540, 720), []],
    // PPTX allows 72 to 4032 points a side
    ["too large", of(8064, 4032), of(4032, 2016), ["pptx.slideSize"]],
    ["too small", of(72, 36), of(144, 72), ["pptx.slideSize"]],
    ["too long for its height", of(100_000, 100), of(4032, 72), ["pptx.slideSize"]],
    ["nothing", of(0, 540), of(960, 540), ["pptx.slideSize"]],
  ] as const)("writes %s", ([, given, expected, codes]) =>
    Effect.gen(function* () {
      const written = yield* write(given);
      expect(yield* readSize(written.content)).toEqual(expected);
      expect(written.codes).toEqual(codes);
    }),
  );

  it.effect("gives a deck its first show's size, and reports another", () =>
    Effect.gen(function* () {
      const written = yield* write(NO_SIZE, of(720, 540), of(960, 540), of(720, 540));
      expect(yield* readSize(written.content)).toEqual(of(720, 540));
      expect(written.codes).toEqual(["pptx.slideSize"]);
    }),
  );

  it.effect("grows the text and its place with the slide", () =>
    Effect.gen(function* () {
      const [usual, large] = yield* Effect.all([write(of(960, 540)), write(of(1920, 1080))], {
        concurrency: 1,
      });
      const doubled = (pattern: RegExp) =>
        numbers(usual.content, pattern).map((length) => length * 2);
      expect(numbers(large.content, BOX)).toEqual(doubled(BOX));
      expect(numbers(large.content, /marL="(\d+)" indent="-(\d+)"/)).toEqual([685_800, 685_800]);
      const master = "ppt/slideMasters/slideMaster1.xml";
      expect(partOf(usual.content, master)).toContain('sz="1800"');
      expect(partOf(large.content, master)).toContain('sz="3600"');
    }),
  );

  it.effect("is none for a deck that doesn't say", () =>
    Effect.gen(function* () {
      const { content } = yield* write(NO_SIZE);
      const xml = partOf(content, PRESENTATION).replace(/<p:sldSz[^>]*>/, "");
      const unsized = bytes(zipSync({ ...partsOf(content), [PRESENTATION]: strToU8(xml) }));
      expect(yield* readSize(unsized)).toEqual(NO_SIZE);
    }),
  );
});
