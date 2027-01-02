/** The Markdown formats: what the reader makes of the syntax tree, and how the writer writes what has no plain form. */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  BulletList,
  Code,
  CodeBlock,
  ColSpec,
  document,
  Emph,
  Header,
  type Inline,
  LineBreak,
  Link,
  Math,
  OrderedList,
  para,
  Plain,
  RawInline,
  Space,
  str,
  Strong,
  Table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";

const read = (markdown: string, options?: Markdown.MarkdownReaderOptions) =>
  Effect.map(Markdown.makeMarkdownReader(options).read(text(markdown)), ({ blocks }) => blocks);

const write = (blocks: ReadonlyArray<Block>, options?: Markdown.MarkdownWriterOptions) =>
  Effect.map(Markdown.makeMarkdownWriter(options).write(trustAs(document(blocks))), contentToText);

const plain = (...content: ReadonlyArray<Inline>) => new Plain({ content });
const row = (...cells: ReadonlyArray<ReadonlyArray<Block>>) =>
  new TableRow({ cells: cells.map((content) => new TableCell({ content })) });

describe("reading", () => {
  it.effect("a tight list holds Plain, a loose one Para, and a task its box", () =>
    Effect.gen(function* () {
      expect(yield* read("- [ ] a\n- [x] b\n\n3) c\n\n4) d\n")).toEqual([
        new BulletList({ items: [[plain(str("☐ "), str("a"))], [plain(str("☒ "), str("b"))]] }),
        new OrderedList({
          start: Option.some(3),
          numberDelim: Option.some("one-paren"),
          items: [[para([str("c")])], [para([str("d")])]],
        }),
      ]);
    }),
  );

  it.effect("a row's missing cells are empty, and an empty head is no head", () =>
    Effect.gen(function* () {
      expect(yield* read("|  |  |\n| :-- | --: |\n| a |\n")).toEqual([
        new Table({
          colSpecs: [
            new ColSpec({ align: Option.some("left") }),
            new ColSpec({ align: Option.some("right") }),
          ],
          head: [],
          body: [row([plain(str("a"))], [])],
          foot: [],
        }),
      ]);
    }),
  );

  it.effect("tags are text when html is off", () =>
    Effect.gen(function* () {
      expect(yield* read("a <b>c</b>", { html: Option.some(false) })).toEqual([
        para([str("a <b>c</b>")]),
      ]);
    }),
  );

  it.effect("what has no place in a document is reported", () =>
    Effect.gen(function* () {
      const [, issues] = yield* collectDiagnostics(
        read("``` js title=a\nx\n```\n\na[^1]\n\n[^1]: b[^1]\n"),
      );
      expect(issues.map(({ code }) => code)).toEqual([
        "markdown.codeInfo",
        "markdown.noteInItself",
      ]);
    }),
  );

  it.effect.each<readonly [string, string]>([
    ["a footnote", `${"[^a] ".repeat(2000)}\n\n[^a]: ${"b".repeat(2000)}\n`],
    ["a link's address", `[a]: <${"b".repeat(2000)}>\n\n${"[a] ".repeat(2000)}\n`],
    [
      // each level doubles the one below it
      "footnotes in footnotes",
      `[^0]\n\n${Array.from({ length: 40 }, (_, level) => `[^${level}]: [^${level + 1}][^${level + 1}]\n\n`).join("")}[^40]: x\n`,
    ],
  ])("%s used over and over is bounded", ([, markdown]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read(markdown, { maxRepeated: Option.some(100_000) }));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
      expect(error.reason).toContain("maxRepeated");
    }),
  );

  it.effect.each([
    ["maxDepth", "> ".repeat(200) + "a"],
    ["maxLength", "a".repeat(200)],
  ] as const)("%s is a typed failure", ([limit, markdown]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read(markdown, { [limit]: Option.some(100) }));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
      expect(error.reason).toContain(limit);
    }),
  );
});

describe("writing", () => {
  const cases: ReadonlyArray<readonly [string, ReadonlyArray<Block>, string]> = [
    [
      "emphasis where CommonMark would not see it",
      [para([str("a"), new Emph({ content: [str("(b)")] }), str("c")])],
      "&#97;*(b)*&#99;\n",
    ],
    [
      "emphasis without the white space and breaks at its edges",
      [para([new Strong({ content: [str(" a "), new LineBreak()] }), str("b")])],
      "**a**\\\nb\n",
    ],
    [
      "lists side by side with their own markers",
      [
        new BulletList({ items: [[plain(str("a"))]] }),
        new BulletList({ items: [[plain(str("b"))]] }),
        new OrderedList({ items: [[plain(str("c"))]] }),
        new OrderedList({ items: [[plain(str("d"))]] }),
      ],
      "- a\n\n* b\n\n1. c\n\n1) d\n",
    ],
    [
      "code with its own backticks, in a fence that is longer",
      [para([new Code({ text: "`a``" })]), new CodeBlock({ text: "```\na\n```" })],
      "``` `a`` ```\n\n````\n```\na\n```\n````\n",
    ],
    [
      "text at the start of a line that would start a block",
      [para([str("# a\n- b\n1. c\n> d\n+ e\n===")])],
      "\\# a\n\\- b\n1\\. c\n\\> d\n\\+ e\n\\===\n",
    ],
    [
      "maths before a digit, beside maths and with a line to itself",
      [
        para([
          new Math({ mathType: "inline", text: "x" }),
          new Math({ mathType: "inline", text: "y" }),
          str("2\n"),
          new Math({ mathType: "display", text: "z" }),
          str("\na"),
        ]),
      ],
      "$x$<!-- -->$y$&#50; $$z$$ a\n",
    ],
    [
      "a link whose text could define one",
      [
        para([
          new Link({ content: [new Code({ text: "a]:" })], target: { url: "b" } }),
          str(" "),
          new Link({
            content: [str("^c")],
            target: { url: "https://d.e", title: Option.some("f") },
          }),
        ]),
      ],
      '<span></span>[`a]:`](b) [\\^c](https://d.e "f")\n',
    ],
    [
      "a cell's pipes, breaks and paragraphs",
      [
        new Table({
          colSpecs: [new ColSpec({ align: Option.some("center") })],
          head: [row([plain(str("a|b"))])],
          body: [
            row([para([new Code({ text: "c|d" })]), para([new Code({ text: "e\\|f" })])]),
            row([
              plain(new Math({ mathType: "inline", text: "\\|x\\|" }), new LineBreak(), str("g")),
            ]),
            row([plain(new Link({ content: [str("h")], target: { url: "\\|" } }))]),
          ],
          foot: [],
        }),
      ],
      [
        "| a\\|b |",
        "| :-: |",
        "| `c\\|d`<br><code>e\\\\\\|f</code> |",
        "| $\\Vert x\\Vert$<br>g |",
        "| [h](<\\\\\\|>) |",
        "",
      ].join("\n"),
    ],
    [
      "a heading's last hash and its break",
      [new Header({ level: 2, content: [str("C"), new LineBreak(), str("# #")] })],
      "## C<br># \\#\n",
    ],
    [
      "raw HTML as it is",
      [para([new RawInline({ format: "html", text: "<kbd>" }), str("<a>")])],
      "<kbd>\\<a>\n",
    ],
  ];
  it.effect.each(cases)("%s", ([, blocks, expected]) =>
    Effect.gen(function* () {
      const written = yield* write(blocks);
      expect(written).toBe(expected);
      // and it says the same when read
      expect(yield* write(yield* read(written))).toBe(expected);
    }),
  );

  it.effect("a bare address stays readable, and its text is kept", () =>
    Effect.gen(function* () {
      const written = yield* write([para([str("see https://a.b/c_d_ and e_f@g.h")])]);
      expect(blocksToText(yield* read(written))).toBe("see https://a.b/c_d_ and e_f@g.h");
    }),
  );

  it.effect.each<readonly [string, ReadonlyArray<Inline>]>([
    ["spaces in a word", [str(`a${" ".repeat(200_000)}b`)]],
    ["space nodes", Array.from({ length: 100_000 }, () => new Space())],
    ["addresses before an escape", [str(`${"www.".repeat(50_000)}*`)]],
    ["brackets", [str("[".repeat(200_000))]],
  ])("%s take time in proportion to them", ([, content]) =>
    Effect.gen(function* () {
      const written = yield* write([para([str("a"), ...content, str("b")])]);
      yield* read(written);
      expect(Option.isNone(Markdown.sniffMarkdown(text(written)))).toBe(true);
    }),
  );

  it.effect("bullet chooses the lists' marker", () =>
    Effect.gen(function* () {
      const nested = new BulletList({
        items: [[plain(str("a")), new BulletList({ items: [[plain(str("b"))]] })]],
      });
      expect(yield* write([nested], { bullet: Option.some("*") })).toBe("* a\n  * b\n");
    }),
  );

  it.effect("CommonMark has no escapes for what only GitHub reads", () =>
    Effect.gen(function* () {
      const written = yield* Markdown.makeCommonMarkWriter().write(
        trustAs(document([para([str("a ~~b~~ $c$ | d")])])),
      );
      expect(contentToText(written)).toBe("a ~~b~~ $c$ | d\n");
    }),
  );
});
