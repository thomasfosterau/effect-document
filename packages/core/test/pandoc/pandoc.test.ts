import { describe, it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { assert, expect } from "vite-plus/test";
import {
  Attributes,
  type Block,
  BulletList,
  document,
  type Document,
  Image,
  para,
  Plain,
  str,
  Table,
  TableCell,
  TableRow,
} from "../../src/schema/index.ts";
import { trustAs } from "../../src/profile/index.ts";
import { collectDiagnostics, contentToText, text } from "../../src/io/index.ts";
import {
  makePandocReader,
  makePandocWriter,
  type PandocBlock,
  type PandocDocument,
  sniffPandoc,
} from "../../src/pandoc/index.ts";

const Json = Schema.fromJsonString(Schema.Unknown);
const encode = Schema.encodeSync(Json);
const decode = Schema.decodeUnknownSync(Json);

const NONE = ["", [], []] as const;
const callback = (character: string) => ({ t: "Str", c: character }) as const;
const plain = (character: string): PandocBlock => ({ t: "Plain", c: [callback(character)] });
const LEFT = { t: "AlignLeft" } as const;
const ANY = { t: "AlignDefault" } as const;

const pandoc = (
  blocks: ReadonlyArray<unknown>,
  rest: { readonly meta?: PandocDocument["meta"]; readonly version?: ReadonlyArray<number> } = {},
) => ({
  "pandoc-api-version": rest.version ?? [1, 23, 1],
  meta: rest.meta ?? {},
  blocks,
});

const read = (json: unknown) => makePandocReader().read(text(encode(json)));
const write = (doc: Document) =>
  Effect.map(makePandocWriter().write(trustAs(doc)), (content) => decode(contentToText(content)));
/** The document `json` reads as and the codes of what reading it reported. */
const readNoting = (json: unknown) =>
  Effect.map(
    collectDiagnostics(read(json)),
    ([doc, notes]) => [doc, notes.map((note) => [note.code, note.path])] as const,
  );
const writtenBlocks = (blocks: ReadonlyArray<Block>) => write(document(blocks));

/** An empty cell with these spans. */
const cell = (rowSpan: number, colSpan: number) =>
  new TableCell({
    rowSpan: Option.some(rowSpan),
    colSpan: Option.some(colSpan),
    content: [],
  });
/** A paragraph inside `depth` tables of one cell. */
const nestedTables = (depth: number) =>
  Array.reduce(Array.range(1, depth), plain("x"), (accumulated): PandocBlock => ({
    t: "Table",
    c: [
      NONE,
      [null, []],
      [[ANY, { t: "ColWidthDefault" }]],
      [NONE, []],
      [[NONE, 0, [], [[NONE, [[NONE, ANY, 1, 1, [accumulated]]]]]]],
      [NONE, []],
    ],
  }));
/** A paragraph inside `depth` quotes. */
const nested = (depth: number) =>
  Array.reduce(Array.range(1, depth), plain("x"), (accumulated): PandocBlock => ({
    t: "BlockQuote",
    c: [accumulated],
  }));
const sniffs = (input: string) => Option.isSome(sniffPandoc(text(input)));

/** A document using every constructor the profile keeps, as Pandoc writes it. */
const EVERYTHING = pandoc(
  [
    { t: "Header", c: [2, ["intro", ["x"], [["k", "v"]]], [callback("Hi")]] },
    {
      t: "Para",
      c: [
        callback("a"),
        { t: "Space" },
        { t: "Emph", c: [callback("b")] },
        { t: "SoftBreak" },
        { t: "Strong", c: [{ t: "Underline", c: [callback("c")] }] },
        { t: "LineBreak" },
        { t: "Strikeout", c: [callback("d")] },
        { t: "Superscript", c: [callback("e")] },
        { t: "Subscript", c: [callback("f")] },
        { t: "SmallCaps", c: [callback("g")] },
        { t: "Quoted", c: [{ t: "SingleQuote" }, [callback("h")]] },
        { t: "Quoted", c: [{ t: "DoubleQuote" }, [callback("i")]] },
        {
          t: "Cite",
          c: [
            ["AuthorInText", "SuppressAuthor", "NormalCitation"].map((target) => ({
              citationId: target,
              citationPrefix: [callback("see")],
              citationSuffix: [callback("p. 3")],
              citationMode: { t: target },
              citationNoteNum: 0,
              citationHash: 0,
            })),
            [callback("[@x]")],
          ],
        },
        { t: "Code", c: [["", ["hs"], []], "x = 1"] },
        { t: "Math", c: [{ t: "InlineMath" }, "x^2"] },
        { t: "Math", c: [{ t: "DisplayMath" }, "y"] },
        { t: "RawInline", c: ["html", "<b>"] },
        { t: "Link", c: [["l", [], []], [callback("j")], ["https://example.com", "t"]] },
        { t: "Image", c: [NONE, [callback("k")], ["k.png", ""]] },
        { t: "Note", c: [{ t: "Para", c: [callback("n")] }] },
        { t: "Span", c: [["", ["mark"], []], [callback("m")]] },
      ],
    },
    { t: "LineBlock", c: [[callback("one")], [callback("two")]] },
    { t: "CodeBlock", c: [["c", ["haskell", "numberLines"], []], "main"] },
    { t: "CodeBlock", c: [NONE, "plain"] },
    { t: "RawBlock", c: ["latex", "\\x"] },
    { t: "BlockQuote", c: [{ t: "Para", c: [callback("q")] }] },
    { t: "OrderedList", c: [[1, { t: "DefaultStyle" }, { t: "DefaultDelim" }], [[plain("1")]]] },
    {
      t: "OrderedList",
      c: [
        [3, { t: "LowerRoman" }, { t: "TwoParens" }],
        [[plain("3")], []],
      ],
    },
    { t: "BulletList", c: [[plain("b"), { t: "BulletList", c: [[plain("c")]] }]] },
    { t: "DefinitionList", c: [[[callback("term")], [[plain("d1")], [plain("d2")]]]] },
    { t: "HorizontalRule" },
    { t: "Figure", c: [["f", [], []], [null, [plain("cap")]], [plain("fig")]] },
    { t: "Div", c: [["", ["warning"], []], [plain("div")]] },
    {
      t: "Table",
      c: [
        ["t", [], []],
        [null, [plain("caption")]],
        [
          [LEFT, { t: "ColWidth", c: 0.25 }],
          [ANY, { t: "ColWidthDefault" }],
        ],
        [NONE, [[NONE, [[NONE, ANY, 1, 2, [plain("head")]]]]]],
        [
          [
            NONE,
            0,
            [],
            [
              [
                NONE,
                [
                  [["", ["c"], []], LEFT, 2, 1, [plain("a")]],
                  [NONE, ANY, 1, 1, []],
                ],
              ],
            ],
          ],
        ],
        [NONE, [[NONE, [[NONE, ANY, 1, 1, [plain("foot")]]]]]],
      ],
    },
  ],
  {
    meta: {
      title: { t: "MetaString", c: "T" },
      draft: { t: "MetaBool", c: true },
      author: {
        t: "MetaList",
        c: [
          { t: "MetaString", c: "A" },
          { t: "MetaString", c: "B" },
        ],
      },
      extra: { t: "MetaMap", c: { k: { t: "MetaString", c: "v" } } },
    },
  },
);

describe("pandoc", () => {
  it.effect("every constructor reads without a diagnostic and writes back as it was", () =>
    Effect.gen(function* () {
      const [doc, notes] = yield* readNoting(EVERYTHING);
      expect(notes).toEqual([]);
      expect(yield* write(doc)).toEqual(EVERYTHING);
    }),
  );

  it.effect("a code block's first class is its language", () =>
    Effect.gen(function* () {
      const doc = yield* read(EVERYTHING);
      expect(
        doc.blocks.flatMap((block) =>
          Predicate.isTagged(block, "CodeBlock") ? [block.language] : [],
        ),
      ).toEqual([Option.some("haskell"), Option.none()]);
    }),
  );

  it.effect("metadata text reads as strings, and formatting in it is reported", () =>
    Effect.gen(function* () {
      const [doc, notes] = yield* readNoting(
        pandoc([], {
          meta: {
            title: { t: "MetaInlines", c: [callback("Two"), { t: "Space" }, callback("words")] },
            abstract: {
              t: "MetaBlocks",
              c: [{ t: "Para", c: [{ t: "Emph", c: [callback("x")] }] }],
            },
          },
        }),
      );
      expect(doc.meta).toEqual({ title: "Two words", abstract: "x" });
      expect(notes).toEqual([["pandoc-json.metadataText", []]]);
    }),
  );

  it.effect("what the schema has no place for is reported at its block", () =>
    Effect.gen(function* () {
      const row = [["r", [], []], [[NONE, ANY, 1, 1, [plain("a")]]]];
      const [doc, notes] = yield* readNoting(
        pandoc([
          { t: "Header", c: [9, NONE, [callback("deep")]] },
          {
            t: "Div",
            c: [
              [
                "",
                [],
                [
                  ["k", "1"],
                  ["k", "2"],
                ],
              ],
              [],
            ],
          },
          {
            t: "Table",
            c: [
              NONE,
              [[callback("short")], [plain("one"), plain("two")]],
              [[ANY, { t: "ColWidthDefault" }]],
              [NONE, []],
              [
                [NONE, 0, [row], [row]],
                [NONE, 0, [], [row]],
              ],
              [NONE, []],
            ],
          },
        ]),
      );
      expect(notes).toEqual([
        ["pandoc-json.headingLevel", [0]],
        ["pandoc-json.duplicateAttribute", [1]],
        ["pandoc-json.tableStructure", [2]],
        ["pandoc-json.shortCaption", [2]],
        ["pandoc-json.captionText", [2]],
      ]);
      expect(doc.blocks[0]).toMatchObject({ level: 6 });
      // the rows of every body are kept, in order
      expect(doc.blocks[2]).toMatchObject({ body: { length: 3 } });
    }),
  );

  it.effect("a list's attributes are written on a Div around it", () =>
    Effect.gen(function* () {
      const list = new BulletList({
        attr: Option.some(Attributes.make({ id: Option.some("l") })),
        items: [[new Plain({ content: [str("a")] })]],
      });
      const [json, notes] = yield* collectDiagnostics(writtenBlocks([list]));
      expect(json).toEqual(
        pandoc([{ t: "Div", c: [["l", [], []], [{ t: "BulletList", c: [[plain("a")]] }]] }]),
      );
      expect(notes.map((note) => note.code)).toEqual(["pandoc-json.listAttributes"]);
    }),
  );

  it.effect("a table declares a column for every cell, spans included", () =>
    Effect.gen(function* () {
      const body = [
        new TableRow({ cells: [cell(2, 1), cell(1, 1)] }),
        // the first column is still covered from above, so this row ends at the fourth
        new TableRow({ cells: [cell(1, 1), cell(1, 2)] }),
      ];
      const table = new Table({ colSpecs: [], head: [], body, foot: [] });
      const back = yield* Effect.flatMap(writtenBlocks([table]), read);
      const [only] = back.blocks;
      assert(only !== undefined && Predicate.isTagged(only, "Table"));
      expect(only.colSpecs).toHaveLength(4);
    }),
  );

  it.effect("values that are not text are written as text, and reported", () =>
    Effect.gen(function* () {
      const attr = Option.some(Attributes.make({ data: Option.some({ n: 1, l: ["a"] }) }));
      const image = new Image({ attr, alt: [], target: { url: "resource:x" } });
      const [json, notes] = yield* collectDiagnostics(
        write(
          document([para([image])], {
            date: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
            pages: 3,
            none: null,
          }),
        ),
      );
      expect(json).toEqual(
        pandoc(
          [
            {
              t: "Para",
              c: [
                {
                  t: "Image",
                  c: [
                    [
                      "",
                      [],
                      [
                        ["n", "1"],
                        ["l", '["a"]'],
                      ],
                    ],
                    [],
                    ["resource:x", ""],
                  ],
                },
              ],
            },
          ],
          {
            meta: {
              date: { t: "MetaString", c: "1970-01-01T00:00:00.000Z" },
              pages: { t: "MetaString", c: "3" },
            },
          },
        ),
      );
      expect(notes.map((note) => note.detail)).toEqual([
        "4 attribute or metadata value(s) that are not text written as text",
      ]);
    }),
  );

  it.effect("Null, which API 1.23 removed, reads as nothing", () =>
    Effect.gen(function* () {
      const doc = yield* read(pandoc([{ t: "Null" }, plain("a")], { version: [1, 22, 2] }));
      expect(doc.blocks).toHaveLength(1);
    }),
  );
});

describe("pandoc errors", () => {
  it.effect.each([
    ["text that is not JSON", "{", "MalformedText"],
    ["JSON of something else", `{"a":1}`, "WrongFormat"],
    ["an API version no reader takes", encode(pandoc([], { version: [2, 0] })), "Unsupported"],
    [
      "an API version before the current tables",
      encode(pandoc([], { version: [1, 21] })),
      "Unsupported",
    ],
    ["a node Pandoc doesn't have", encode(pandoc([{ t: "Nope" }])), "MalformedText"],
    ["a node with the wrong arguments", encode(pandoc([{ t: "Para", c: "x" }])), "MalformedText"],
    ["nesting past the limit", encode(pandoc([nested(200)])), "LimitExceeded"],
    [
      "nesting past any stack",
      `{"pandoc-api-version":[1,23,1],"meta":{},"blocks":${"[".repeat(100_000)}${"]".repeat(100_000)}}`,
      "LimitExceeded",
    ],
  ] as const)("%s fails with a typed error", ([, input, code]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(makePandocReader().read(text(input)));
      expect(error).toMatchObject({ _tag: "DocumentParseError", format: "pandoc-json" });
      expect(error.code).toEqual(Option.some(code));
    }),
  );

  it.effect("a raised limit past what the stack holds is still a typed error", () =>
    Effect.gen(function* () {
      const reader = makePandocReader({ maxDepth: Option.some(1_000_000) });
      const depth = 20_000;
      const input = `{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[${'{"t":"BlockQuote","c":['.repeat(depth)}${"]}".repeat(depth)}]}`;
      const error = yield* Effect.flip(reader.read(text(input)));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
    }),
  );

  it.effect("the deepest nesting allowed is read and written", () =>
    Effect.gen(function* () {
      const tables = pandoc([nestedTables(60)]);
      expect(yield* write(yield* read(tables))).toEqual(tables);
      const deepest = pandoc([nested(126)]);
      expect(yield* write(yield* read(deepest))).toEqual(deepest);
    }),
  );
});

describe("sniffPandoc", () => {
  it("takes only JSON its reader takes", () => {
    expect(sniffs(`\uFEFF  ${encode(pandoc([]))}`)).toBe(true);
    expect(sniffs(encode({ blocks: [], meta: {}, "pandoc-api-version": [1, 22] }))).toBe(true);
    expect(sniffs(encode(pandoc([], { version: [2, 0] })))).toBe(false);
    expect(sniffs(`{"text":"\\"pandoc-api-version\\""}`)).toBe(false);
    expect(sniffs(`{"pandoc-api-version":[1,23,1]`)).toBe(false);
  });
});
