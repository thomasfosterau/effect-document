import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  BulletList,
  document,
  header,
  OrderedList,
  para,
  str,
  table,
} from "@thomasfosterau/effect-document/Document";
import { contentToText, text } from "@thomasfosterau/effect-document/Io";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type Rtf } from "../../src/rtf/index.ts";

const textPara = (content: string) => para([str(content)]);

/** Blocks as short strings: a list with its start, style and punctuation, its items in brackets. */
const outline = (blocks: ReadonlyArray<Block>): ReadonlyArray<string> =>
  blocks.map((block) => {
    if (Predicate.isTagged(block, "BulletList")) return `*${outlineItems(block.items)}`;
    if (Predicate.isTagged(block, "OrderedList"))
      return (
        [Option.map(block.start, String), block.numberStyle, block.numberDelim]
          .map(Option.match({ onNone: () => "", onSome: (part: string) => `${part} ` }))
          .join("") + `#${outlineItems(block.items)}`
      );
    return `${Predicate.isTagged(block, "Header") ? "= " : ""}${blocksToText([block])}`;
  });
const outlineItems = (items: ReadonlyArray<ReadonlyArray<Block>>): string =>
  items.map((item) => `[${outline(item).join("/")}]`).join("");

const read = (body: string) =>
  Effect.map(makeRtfReader().read(text(`{\\rtf1 ${body}}`)), ({ blocks }) => outline(blocks));

/** A level of a list: its number format, start, and text around the number of level `index`. */
const level = (format: number, { start = 1, index = 0, before = "", after = "." } = {}) =>
  `{\\listlevel\\levelnfc${format}\\levelstartat${start}{\\leveltext\\'0${before.length + 1 + after.length}` +
  `${before}\\'0${index}${after};}{\\levelnumbers\\'01;}\\fi-360\\li${720 * (index + 1)}}`;

/** The list tables of one definition and the lists (`\listoverride`) of it. */
const tables = (levels: string, ...lists: ReadonlyArray<string>) =>
  `{\\*\\listtable{\\list\\listtemplateid1${levels}{\\listname ;}\\listid-7}}` +
  `{\\*\\listoverridetable${lists
    .map((list, index) => `{\\listoverride\\listid-7${list}\\ls${index + 1}}`)
    .join("")}}`;

describe("RTF lists: reading", () => {
  it.effect("levels nest, with their kind, start, number style and punctuation", () =>
    Effect.gen(function* () {
      const levels =
        level(2, { start: 4, before: "(", after: ")" }) +
        "{\\listlevel\\levelnfc23{\\leveltext\\'01\\u8226 ?;}\\li1440}" +
        level(3, { index: 2, after: ")" });
      expect(
        yield* read(
          `${tables(levels, "")}\\pard\\ls1 a\\par{\\listtext v.\\tab}b\\par\\pard\\ls1\\ilvl1 c\\par` +
            "\\pard\\ls1\\ilvl2 d\\par\\pard\\ls1 e\\par\\pard f\\par",
        ),
      ).toEqual(["4 lower-roman two-parens #[a][b/*[c/upper-alpha one-paren #[d]]][e]", "f"]);
    }),
  );

  it.effect("a list goes on counting after other text, unless it starts over", () =>
    Effect.gen(function* () {
      const starts = "{\\lfolevel\\listoverridestartat\\levelstartat9}";
      expect(
        yield* read(
          tables(
            level(0),
            "",
            starts,
            "{\\lfolevel\\listoverrideformat{\\listlevel\\levelnfc4\\li720}}",
          ) +
            "\\pard\\ls1 a\\par b\\par\\pard x\\par\\pard\\ls1 c\\par" +
            "\\pard\\ls2 d\\par e\\par\\pard\\ls3 f\\par",
        ),
      ).toEqual(["#[a][b]", "x", "3 #[c]", "9 #[d][e]", "11 lower-alpha #[f]"]);
    }),
  );

  it.effect("paragraphs, tables and text boxes indented to an item continue it", () =>
    Effect.gen(function* () {
      const { blocks } = yield* makeRtfReader().read(
        text(
          `{\\rtf1${tables(level(0), "")}\\pard\\ls1 a\\page b\\par\\pard\\li720 c\\par` +
            "\\trowd\\trleft720\\cellx2000\\pard\\intbl d\\cell\\row" +
            "\\pard\\ls1 e{\\shp{\\*\\shpinst{\\shptxt box\\par}}}\\par\\pard\\li300 f\\par}",
        ),
      );
      expect(blocks.map((block) => block._tag)).toEqual(["OrderedList", "Para"]);
      const [list] = blocks;
      expect(
        list !== undefined && Predicate.isTagged(list, "OrderedList")
          ? list.items.map((item) => item.map((block) => [block._tag, blocksToText([block])]))
          : [],
      ).toEqual([
        [
          ["Plain", "a"],
          ["Para", "b"],
          ["Para", "c"],
          ["Table", "d"],
        ],
        [
          ["Plain", "e"],
          ["Para", "box"],
        ],
      ]);
    }),
  );

  it.effect("a heading is an item only by numbering of its own, and counts either way", () =>
    Effect.gen(function* () {
      expect(
        yield* read(
          `{\\stylesheet{\\s1\\ls1 heading 1;}{\\s2 heading 2;}}${tables(level(0), "")}` +
            "\\pard\\s1\\ls1 a\\par\\pard\\s2\\ls1 b\\par",
        ),
      ).toEqual(["= a", "2 #[= b]"]);
    }),
  );

  it.effect("a list no table defines, or that shows nothing, is none", () =>
    Effect.gen(function* () {
      expect(yield* read("\\pard\\ls4 a\\par")).toEqual(["a"]);
      expect(yield* read(`${tables(level(255), "")}\\pard\\ls1 a\\par`)).toEqual(["a"]);
      // StarWriter's first list is number 0
      expect(
        yield* read(
          `{\\listtable{\\list${level(0)}\\listid1}}{\\listoverridetable{\\listoverride\\listid1\\ls0}}\\pard\\ls0 a\\par`,
        ),
      ).toEqual(["#[a]"]);
    }),
  );

  it.effect("the numbering WordPad and Word 6 give each paragraph", () =>
    Effect.gen(function* () {
      const bullet = "{\\pntext\\'b7\\tab}{\\*\\pn\\pnlvlblt\\pnf1{\\pntxtb\\'b7}}";
      const numbered = "{\\*\\pn\\pnlvlbody\\pnstart3\\pnlcltr{\\pntxtb (}{\\pntxta )}}";
      expect(
        yield* read(
          `\\pard${bullet}\\fi-360\\li720 a\\par{\\pntext\\'b7\\tab}b\\par` +
            `\\pard${numbered}\\li1440 c\\par d\\par\\pard{\\*\\pn\\pnlvlcont}\\li1440 e\\par` +
            "\\pard{\\*\\pn\\pnlvl1\\pndec}f\\par\\pard{\\*\\pn\\pnlvl2\\pnucrm}g\\par",
        ),
      ).toEqual(["*[a][b/3 lower-alpha two-parens #[c][d/e]]", "#[f/upper-roman #[g]]"]);
    }),
  );
});

const roundTrip = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    const doc = trustAs<FeaturesOf<typeof Rtf>>(document(blocks));
    const source = contentToText(yield* makeRtfWriter().write(doc));

    return { source, back: (yield* makeRtfReader().read(text(source))).blocks };
  });

const numberedFrom = (start: number, numberStyle: "lower-roman" | "upper-alpha") =>
  new OrderedList({
    start: Option.some(start),
    numberStyle: Option.some(numberStyle),
    numberDelim: Option.some("one-paren"),
    items: [[textPara("a")], [textPara("b")]],
  });
describe("RTF lists: writing", () => {
  it.effect("items that start or end with a table stay apart from a table after them", () =>
    Effect.gen(function* () {
      const list = new BulletList({
        items: [
          [table({ rows: [[[textPara("a")]]] })],
          [textPara("b"), table({ rows: [[[textPara("c")]]] })],
        ],
      });
      const { back } = yield* roundTrip([list, table({ rows: [[[textPara("d")]]] })]);
      expect(back.map((block) => block._tag)).toEqual(["BulletList", "Table"]);
      expect(outline(back)).toEqual(["*[a][b/c]", "d"]);
    }),
  );

  it.effect("a list deeper than RTF has levels keeps its text, and an empty item is one", () =>
    Effect.gen(function* () {
      const nested = Array.from({ length: 11 }, (_, index) => index).reduceRight<Block>(
        (inner, index) => new BulletList({ items: [[textPara(`${index}`), inner]] }),
        new BulletList({ items: [[], [header(2, [str("h")])]] }),
      );
      const { back } = yield* roundTrip([nested]);
      expect(blocksToText(back).split(/\s+/).filter(Predicate.isTruthy)).toEqual(
        blocksToText([nested]).split(/\s+/).filter(Predicate.isTruthy),
      );
      expect(outline((yield* roundTrip([new BulletList({ items: [[], []] })])).back)).toEqual([
        "*[][]",
      ]);
    }),
  );

  it.effect("each item has its number as text, for readers without lists", () =>
    Effect.gen(function* () {
      const { source } = yield* roundTrip([
        numberedFrom(1948, "lower-roman"),
        numberedFrom(26, "upper-alpha"),
      ]);
      expect(source.match(/(?<=\\listtext\\pard\\plain )[^\\]*/g)).toEqual([
        "mcmxlviii)",
        "mcmxlix)",
        "Z)",
        "AA)",
      ]);
    }),
  );
});
