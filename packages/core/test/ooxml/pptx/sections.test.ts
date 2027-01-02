/** Hidden slides and sections, read and written. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import { document, Slide, slideShow } from "@thomasfosterau/effect-document/Document";
import {
  type FeaturesOf,
  narrow,
  Profiles,
  trustAs,
} from "@thomasfosterau/effect-document/Profile";
import { bytes, type Content } from "@thomasfosterau/effect-document/Io";
import { makePptxReader, makePptxWriter, type Pptx } from "../../../src/ooxml/pptx/index.ts";

const PRESENTATION = "ppt/presentation.xml";
/** A slide by its section, "" for none, and whether it is hidden. */
type Told = readonly [section: string, hidden?: boolean];

const deckOf = (...slides: ReadonlyArray<Told>) =>
  document([
    slideShow(
      slides.map(
        ([section, hidden]) =>
          new Slide({
            section: Option.liftPredicate(section, (name) => name !== ""),
            hidden: Option.fromUndefinedOr(hidden),
            shapes: [],
          }),
      ),
    ),
  ]);
const write = (...slides: ReadonlyArray<Told>) =>
  makePptxWriter().write(trustAs<FeaturesOf<typeof Pptx>>(deckOf(...slides)));
const presentationOf = (content: Content): string => {
  assert(Predicate.isTagged(content, "Bytes"));
  return strFromU8(unzipSync(content.bytes)[PRESENTATION] ?? new Uint8Array());
};
const read = (content: Content) =>
  Effect.map(makePptxReader().read(content), ({ blocks: [show] }) => {
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    return show.slides.map(
      ({ section, hidden }) =>
        [Option.getOrElse(section, () => ""), Option.getOrElse(hidden, () => false)] as const,
    );
  });

describe("PPTX sections and hidden slides", () => {
  it.effect("keeps both", () =>
    Effect.gen(function* () {
      const content = yield* write(["A & B"], ["A & B", true], ["C"], ["A & B", false]);
      expect(presentationOf(content).split("<p14:section ").length - 1).toBe(3);
      expect(yield* read(content)).toEqual([
        ["A & B", false],
        ["A & B", true],
        ["C", false],
        ["A & B", false],
      ]);
    }),
  );

  it.effect("writes none for a deck without, and PowerPoint's own for slides outside one", () =>
    Effect.gen(function* () {
      expect(presentationOf(yield* write([""], [""]))).not.toContain("extLst");
      expect(yield* read(yield* write([""], ["C"]))).toEqual([
        ["Default Section", false],
        ["C", false],
      ]);
    }),
  );

  it.effect("passes over sections of no slides, or of slides there aren't", () =>
    Effect.gen(function* () {
      const content = yield* write(["A"], ["B"]);
      assert(Predicate.isTagged(content, "Bytes"));
      const xml = presentationOf(content).replace(
        /<p14:sectionLst (.*?)>.*<\/p14:sectionLst>/,
        `<p14:sectionLst $1><p14:section name="E" id="{0}"><p14:sldIdLst/></p14:section><p14:section name="F" id="{1}"/>` +
          `<p14:section name="G" id="{2}"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="999"/></p14:sldIdLst></p14:section></p14:sectionLst>`,
      );
      const files = { ...unzipSync(content.bytes), [PRESENTATION]: strToU8(xml) };
      expect(yield* read(bytes(zipSync(files)))).toEqual([
        ["", false],
        ["G", false],
      ]);
    }),
  );

  it("reports both when slides become prose", () => {
    const { loss } = narrow(deckOf(["A", true], ["", false]), Profiles.Csv);
    expect(loss.entries.map(({ feature, path }) => [feature, path])).toEqual([
      ["deck.slideShow", [0]],
      ["deck.hidden", [0, 0]],
      ["deck.section", [0, 0, "section"]],
    ]);
  });
});
