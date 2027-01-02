/**
 * Text that looks like Markdown stays text: inlines made of markup characters,
 * under every nesting of marks, read back as they were written. The words of
 * `profile-property.test.ts` are letters, which need no escape.
 */

import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { it } from "@effect/vitest";
import { assert, describe } from "vite-plus/test";
import {
  type Block,
  Code,
  ColSpec,
  type Document,
  document,
  Emph,
  Header,
  type Inline,
  LineBreak,
  Link,
  Math,
  Note,
  para,
  Plain,
  SoftBreak,
  str,
  Strikeout,
  Strong,
  Table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { contentToText } from "@thomasfosterau/effect-document/Io";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";
import {
  mapBlockLists,
  mapBlocks,
  type Normal,
  normalize,
  normalJson,
  type Token,
} from "../normalize.ts";

const PIECES =
  "a b 1 é 。 * ** _ __ ` `` ~ ~~ $ $$ [ ] ( ) < > & &amp; &#35; ! \\ # + - = | 1. 2) : --- . \" ' / ^ { 😀 x_y </b> [^1] [x]: \\| \u00a0".split(
    " ",
  );

const pick = <A>(values: ReadonlyArray<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: values.length - 1 })),
    ),
    (index) => Array.getUnsafe(values, index),
  );

const word: Arbitrary.Arbitrary<string> = Arbitrary.map(
  Arbitrary.array(pick([...PIECES, " ", " ", "\n"]), { minLength: 1, maxLength: 4 }),
  (pieces) => pieces.join(""),
);
/** Without white space at the edges, which the normal form moves out, and the `\|` a cell has no code span for. */
const codeText = Arbitrary.map(word, (text) => text.replace(/[\s|]+/g, " ").trim() || "c");

const inlines = (depth: number, inLink: boolean): Arbitrary.Arbitrary<ReadonlyArray<Inline>> => {
  const leaves: ReadonlyArray<Arbitrary.Arbitrary<Inline>> = [
    Arbitrary.map(word, str),
    Arbitrary.map(word, str),
    Arbitrary.map(codeText, (text) => new Code({ text })),
    pick([new SoftBreak(), new LineBreak()]),
    pick([
      new Math({ mathType: "inline", text: "x^2" }),
      new Math({ mathType: "display", text: "x^2" }),
    ]),
  ];
  const nodes =
    depth === 0
      ? leaves
      : [
          ...leaves,
          ...[Emph, Strong, Strikeout].map((Mark) =>
            Arbitrary.map(inlines(depth - 1, inLink), (content): Inline => new Mark({ content })),
          ),
          ...(inLink
            ? []
            : [
                Arbitrary.map(
                  Arbitrary.all([inlines(depth - 1, true), word]),
                  ([content, url]): Inline =>
                    // the normal form separates marks with `|`
                    new Link({ content, target: { url: url.replace(/[\n|]/g, "") } }),
                ),
                Arbitrary.map(word, (text): Inline => new Note({ content: [para([str(text)])] })),
              ]),
        ];
  return Arbitrary.array(
    Arbitrary.flatMap(pick(nodes), (node) => node),
    { minLength: 1, maxLength: 3 },
  );
};

const row = (cells: ReadonlyArray<ReadonlyArray<Inline>>): TableRow =>
  new TableRow({
    cells: cells.map((content) => new TableCell({ content: [new Plain({ content })] })),
  });

/** The places a writer treats inlines differently: a paragraph, a heading and a table's cell. */
const PLACES: ReadonlyArray<readonly [string, (content: ReadonlyArray<Inline>) => Block]> = [
  ["a paragraph", para],
  ["a heading", (content) => new Header({ level: 2, content })],
  [
    "a table's cell",
    (content) =>
      new Table({
        colSpecs: [new ColSpec({}), new ColSpec({})],
        head: [],
        body: [row([content, [str("x")]])],
        foot: [],
      }),
  ],
];

const isBlank = (token: Token): boolean =>
  Predicate.isTagged(token, "Break") || Predicate.isTagged(token, "Space");

/** Without what Markdown has no form for, or the writer adds to keep two things apart. */
const comparable = (tokens: ReadonlyArray<Token>): ReadonlyArray<Token> => {
  const kept = tokens
    .map((token) =>
      Predicate.isTagged(token, "Word")
        ? { ...token, text: token.text.replaceAll("<RawInline>", "") }
        : token,
    )
    .filter((token) => !Predicate.isTagged(token, "Word") || token.text !== "");
  const merged = kept.reduce<Array<Token>>((out, token) => {
    const last = out.at(-1);
    if (
      last !== undefined &&
      "text" in last &&
      "text" in token &&
      last._tag === token._tag &&
      last.marks === token.marks
    )
      out[out.length - 1] = { ...last, text: last.text + token.text };
    else out.push(token);
    return out;
  }, []);
  // a break ends no paragraph
  return Array.dropWhile(merged.toReversed(), isBlank).toReversed();
};

const normal = (doc: Document): string => {
  const erased: Normal = mapBlocks(normalize(doc), (block) =>
    Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Header")
      ? { ...block, text: comparable(block.text) }
      : block,
  );
  // and an empty paragraph is none
  return normalJson(
    mapBlockLists(erased, (blocks) =>
      blocks.filter(
        (block) => !Predicate.isTagged(block, "Para") || Array.isReadonlyArrayNonEmpty(block.text),
      ),
    ),
  );
};

const writer = Markdown.makeMarkdownWriter();
const reader = Markdown.makeMarkdownReader();

describe("text that looks like Markdown", () => {
  it.effect.each(PLACES)("reads back from %s", ([, place]) =>
    Effect.gen(function* () {
      const result = yield* Arbitrary.checkEffect(
        Arbitrary.map(inlines(3, false), (content) => document([place(content)])),
        (doc) =>
          Effect.map(
            Effect.flatMap(writer.write(trustAs(doc)), reader.read),
            (back) => normal(back) === normal(doc),
          ),
        { runs: 1500, seed: 33, size: 10 },
      );
      if (Predicate.isTagged(result, "Falsified")) {
        const doc = result.shrunkInput;
        const written = yield* writer.write(trustAs(doc));
        const back = yield* reader.read(written);
        assert.fail(`${contentToText(written)}\nexpected ${normal(doc)}\nactual   ${normal(back)}`);
      }
      assert.strictEqual(Arbitrary.formatCheckFailure(result), undefined);
    }),
  );
});
