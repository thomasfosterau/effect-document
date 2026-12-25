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
} from "@thomasfosterau/effect-document";

const h = (level: 1 | 2 | 3, text: string) => header(level, [str(text)]);
const p = (text: string) => para([str(text)]);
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
        p("before"),
        h(1, "Part"),
        h(2, "One"),
        p("a"),
        h(3, "Inner"),
        p("b"),
        h(2, "Two"),
      ]),
    ).toEqual([["body:before"], ["title:Part"], ["title:One", "body:a|Inner|b"], ["title:Two"]]);
  });

  test("takes a level, and a rule for a new slide", () => {
    const blocks = [h(1, "One"), p("a"), h(2, "Two"), horizontalRule(), horizontalRule(), p("b")];
    expect(slidesOf(blocks)).toEqual([["title:One", "body:a|Two"], ["body:b"]]);
    expect(slidesOf(blocks, { level: Option.some(2) })).toEqual([
      ["title:One", "body:a"],
      ["title:Two"],
      ["body:b"],
    ]);
  });

  test("makes shapes of tables, pictures and figures", () => {
    const figure = new Figure({ caption: [p("caption")], content: [pictured] });
    const mixed = new Figure({ caption: [], content: [pictured, p("x")] });
    expect(
      slidesOf([p("a"), table({ rows: [[[p("cell")]]] }), pictured, p("b"), figure, mixed]),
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
      h(1, "One"),
      div([p("say")], Attributes.make({ classes: Option.some(["notes"]) })),
      div([p("shown")]),
    ]);
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0]?.notes).toEqual(Option.some([p("say")]));
    expect(deck.slides[0]?.shapes.map(shown)).toEqual(["title:One", "body:shown"]);
  });

  test("starts with the document's title", () => {
    const meta = { title: "Report", author: ["A", "B"], date: "2026" };
    expect(slidesOf([p("a")], {}, meta)).toEqual([
      ["ctrTitle:Report", "subTitle:A, B|2026"],
      ["body:a"],
    ]);
    expect(slidesOf([p("a")], { titleSlide: Option.some(false) }, meta)).toEqual([["body:a"]]);
    expect(slidesOf([p("a")], {}, { title: " ", author: "A" })).toEqual([["body:a"]]);
  });

  test("leaves out opening paragraphs that repeat the title slide", () => {
    const meta = { title: "Report", author: "A; B" };
    const blocks = [p("Report"), p("A"), p("B"), p("a"), p("Report")];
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
      slides: slideShow([slide([textBox([p("kept")])])]).slides,
    });
    const deck = deckOf([p("a"), inner, p("b")]);
    expect(deck.slides.map(({ shapes }) => shapes.map(shown))).toEqual([
      ["body:a"],
      ["text:kept"],
      ["body:b"],
    ]);
    expect(deck.size).toEqual(Option.some(size));
  });
});
