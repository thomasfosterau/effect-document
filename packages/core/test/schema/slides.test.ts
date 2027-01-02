import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import {
  Attributes,
  type Block,
  blocksToText,
  div,
  document,
  Figure,
  header,
  horizontalRule,
  image,
  type Meta,
  para,
  type Shape,
  slide,
  slideShow,
  SlideShow,
  SlideSize,
  str,
  table,
  textBox,
  toSlides,
  type ToSlidesOptions,
} from "@thomasfosterau/effect-document/Document";

const callback = (level: 1 | 2 | 3, text: string) => header(level, [str(text)]);
const predicate = (text: string) => para([str(text)]);
const pictured = para([image("a.png", [str("A dot")])]);

/** A shape as its kind and text: `title:One`. */
const shown = (shape: Shape): string =>
  Predicate.isTagged(shape, "Picture")
    ? `picture:${shape.src}`
    : Predicate.isTagged(shape, "TableShape")
      ? "table"
      : `${Predicate.isTagged(shape, "Placeholder") ? shape.placeholderType : "text"}:${blocksToText(shape.content).replaceAll("\n", "|")}`;

const deckOf = (blocks: ReadonlyArray<Block>, options?: ToSlidesOptions, meta: Meta = {}) => {
  const [show, ...rest] = toSlides(document(blocks, meta), options).blocks;
  assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
  expect(rest).toEqual([]);
  return show;
};
const slidesOf = (...args: Parameters<typeof deckOf>) =>
  deckOf(...args).slides.map(({ shapes }) => shapes.map(shown));

describe("toSlides", () => {
  test("starts a slide at each heading of the highest level with content", () => {
    expect(
      slidesOf([
        predicate("before"),
        callback(1, "Part"),
        callback(2, "One"),
        predicate("a"),
        callback(3, "Inner"),
        predicate("b"),
        callback(2, "Two"),
      ]),
    ).toEqual([["body:before"], ["title:Part"], ["title:One", "body:a|Inner|b"], ["title:Two"]]);
  });

  test("takes a level, and a rule for a new slide", () => {
    const blocks = [
      callback(1, "One"),
      predicate("a"),
      callback(2, "Two"),
      horizontalRule(),
      horizontalRule(),
      predicate("b"),
    ];
    expect(slidesOf(blocks)).toEqual([["title:One", "body:a|Two"], ["body:b"]]);
    expect(slidesOf(blocks, { level: Option.some(2) })).toEqual([
      ["title:One", "body:a"],
      ["title:Two"],
      ["body:b"],
    ]);
  });

  test("makes shapes of tables, pictures and figures", () => {
    const figure = new Figure({ caption: [predicate("caption")], content: [pictured] });
    const mixed = new Figure({ caption: [], content: [pictured, predicate("x")] });
    expect(
      slidesOf([
        predicate("a"),
        table({ rows: [[[predicate("cell")]]] }),
        pictured,
        predicate("b"),
        figure,
        mixed,
      ]),
    ).toEqual([
      [
        "body:a",
        "table",
        "picture:a.png",
        "text:b",
        "picture:a.png",
        "text:caption",
        expect.stringContaining("text:"),
      ],
    ]);
  });

  test("takes notes from a div of class notes", () => {
    const deck = deckOf([
      callback(1, "One"),
      div([predicate("say")], Attributes.make({ classes: Option.some(["notes"]) })),
      div([predicate("shown")]),
    ]);
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0]?.notes).toEqual(Option.some([predicate("say")]));
    expect(deck.slides[0]?.shapes.map(shown)).toEqual(["title:One", "body:shown"]);
  });

  test("starts with the document's title", () => {
    const meta = { title: "Report", author: ["A", "B"], date: "2026" };
    expect(slidesOf([predicate("a")], {}, meta)).toEqual([
      ["ctrTitle:Report", "subTitle:A, B|2026"],
      ["body:a"],
    ]);
    expect(slidesOf([predicate("a")], { titleSlide: Option.some(false) }, meta)).toEqual([
      ["body:a"],
    ]);
    expect(slidesOf([predicate("a")], {}, { title: " ", author: "A" })).toEqual([["body:a"]]);
  });

  test("leaves out opening paragraphs that repeat the title slide", () => {
    const meta = { title: "Report", author: "A; B" };
    const blocks = [
      predicate("Report"),
      predicate("A"),
      predicate("B"),
      predicate("a"),
      predicate("Report"),
    ];
    expect(slidesOf(blocks, {}, meta)).toEqual([
      ["ctrTitle:Report", "subTitle:A; B"],
      ["body:a|Report"],
    ]);
    expect(slidesOf(blocks, { titleSlide: Option.some(false) }, meta)).toEqual([
      ["body:Report|A|B|a|Report"],
    ]);
  });

  test("keeps the slides and size of a deck in the document", () => {
    const size = new SlideSize({ width: 720, height: 540 });
    const inner = new SlideShow({
      size: Option.some(size),
      slides: slideShow([slide([textBox([predicate("kept")])])]).slides,
    });
    const deck = deckOf([predicate("a"), inner, predicate("b")]);
    expect(deck.slides.map(({ shapes }) => shapes.map(shown))).toEqual([
      ["body:a"],
      ["text:kept"],
      ["body:b"],
    ]);
    expect(deck.size).toEqual(Option.some(size));
  });
});
