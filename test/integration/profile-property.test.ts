/**
 * Profile honesty, as a property: for every format with a writer and a
 * reader, every document in its write profile survives `read(write(doc))` up
 * to normalisation (`../normalize.ts`). A failure means the profile claims a
 * feature (or a combination of features) the format doesn't preserve, or a
 * writer or reader bug; either way `convert` would report a lossy conversion
 * as lossless.
 *
 * A profile is a set of features, so it can't express every limit a format
 * has (a list item that holds one paragraph, headings that are always bold).
 * Those are listed per format below: as
 * shape options for the generator, or as limits that erase the distinction
 * from both sides before comparing.
 *
 * The seed is fixed, so CI is deterministic; a failure prints the shrunk
 * document, both normal forms and a replay token.
 */

import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { assert, describe } from "vite-plus/test";
import { type Document } from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { type Format } from "@thomasfosterau/effect-document/Io";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Pptx from "@thomasfosterau/effect-document/Pptx";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";
import * as Epub from "@thomasfosterau/effect-document/Epub";
import * as Html from "@thomasfosterau/effect-document/Html";
import * as Jupyter from "@thomasfosterau/effect-document/Jupyter";
import * as Pandoc from "@thomasfosterau/effect-document/Pandoc";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";
import { arbitraryDocument, type ShapeOptions } from "../arbitrary.ts";
import type { Family } from "../samples.ts";
import {
  mapBlockLists,
  mapBlocks,
  type Normal,
  type NormalBlock,
  type NormalComment,
  normalize,
  normalJson,
  normalizeTokens,
  type Token,
} from "../normalize.ts";

/**
 * A known limit of a format: a distinction it can't keep that its profile
 * can't express. It rewrites the normal form of both sides so that the
 * distinction is erased.
 */
interface Limit {
  readonly erase: (normal: Normal) => Normal;
}

/** A format under test, the kind of document it holds and how to generate them. */
interface Case {
  readonly format: Format<any, any>;
  readonly family: Family;
  readonly options?: ShapeOptions;
  readonly limits?: ReadonlyArray<Limit>;
  readonly runs: number;
}

/** Merge each adjacent pair of items that `join` combines (none: it doesn't). */
const mergeAdjacent =
  <A>(join: (a: A, b: A) => Option.Option<A>) =>
  (items: ReadonlyArray<A>): ReadonlyArray<A> =>
    items.reduce<Array<A>>((out, item) => {
      const joined = Option.flatMap(Array.last(out), (last) => join(last, item));
      if (Option.isNone(joined)) out.push(item);
      else out[out.length - 1] = joined.value;
      return out;
    }, []);

/** Adjacent bullet lists are one list: the format has no container to end one, and no numbering to restart. */
const adjacentBulletLists = (normal: Normal): Normal =>
  mapBlockLists(
    normal,
    mergeAdjacent<NormalBlock>((left, right) =>
      Predicate.isTagged(left, "Bullets") && Predicate.isTagged(right, "Bullets")
        ? Option.some({ ...left, items: [...left.items, ...right.items] })
        : Option.none(),
    ),
  );

/** In a title placeholder, headings and paragraphs are one: the placeholder is the slide's heading. */
const titleHeadings = (normal: Normal): Normal =>
  mapBlocks(normal, (normalBlock) =>
    Predicate.isTagged(normalBlock, "Slides")
      ? {
          ...normalBlock,
          slides: normalBlock.slides.map((shapes) =>
            shapes.map((shape) =>
              shape.placeholder === "title" || shape.placeholder === "ctrTitle"
                ? {
                    ...shape,
                    content: shape.content.map((current): NormalBlock =>
                      Predicate.isTagged(current, "Header")
                        ? { _tag: "Para", text: current.text }
                        : current,
                    ),
                  }
                : shape,
            ),
          ),
        }
      : normalBlock,
  );

/** The marks a token carries, as a list. */
const marksOf = (token: Token): ReadonlyArray<string> =>
  Predicate.isTagged(token, "Word") || Predicate.isTagged(token, "Code")
    ? token.marks.split("|").filter((part) => part !== "")
    : [];

/**
 * A heading without an id whose whole text is one span reads as the heading's
 * id: a bookmark around a whole heading paragraph is its id.
 */
const wholeSpanHeadings = (normal: Normal): Normal =>
  mapBlocks(normal, (normalBlock) => {
    if (!Predicate.isTagged(normalBlock, "Header") || normalBlock.id !== "") return normalBlock;
    const marked = normalBlock.text.filter(
      (target) => !Predicate.isTagged(target, "Space") && !Predicate.isTagged(target, "Break"),
    );
    const span = marksOf(marked[0] ?? { _tag: "Space" }).find((message) =>
      message.startsWith("span:"),
    );
    if (span === undefined || !marked.every((target) => marksOf(target).includes(span)))
      return normalBlock;
    return {
      ...normalBlock,
      id: span.slice("span:".length),
      text: normalizeTokens(
        normalBlock.text.map((target) =>
          Predicate.isTagged(target, "Word") || Predicate.isTagged(target, "Code")
            ? {
                ...target,
                marks: marksOf(target)
                  .filter((message) => message !== span)
                  .join("|"),
              }
            : target,
        ),
      ),
    };
  });

/** A normal comment's `meta` (`author|initials|date|resolved`) as its four fields. */
const metaFields = (normalComment: NormalComment): readonly [string, string, string, string] => {
  const [author = "", initials = "", date = "", resolved = ""] = normalComment.meta.split("|");
  return [author, initials, date, resolved];
};

/** A comment's replies at any depth, in thread order. */
const replyMembers = (normalComment: NormalComment): ReadonlyArray<NormalComment> =>
  normalComment.replies.flatMap((reply) => [reply, ...replyMembers(reply)]);

/** A comment without its initials, its replies, and, unless `keepDate`, its date. */
const bareComment = (normalComment: NormalComment, keepDate: boolean): NormalComment => {
  const [author, , date, resolved] = metaFields(normalComment);
  return {
    ...normalComment,
    meta: [author, "", keepDate ? date : "", resolved].join("|"),
    replies: [],
  };
};

/** Order of comments by their time (an ISO string; none sorts first), the order the XLSX reader gives replies. */
const byTime = Order.mapInput(
  Order.String,
  (normalComment: NormalComment) => metaFields(normalComment)[2],
);

/**
 * What a comment in a workbook can't keep, erased from both sides:
 * initials (Excel's notes and threaded comments have nowhere for them); the
 * date of a comment that is no thread (a legacy note holds none); and the
 * shape of a thread, which Excel keeps flat and ordered by time (a reply to a
 * reply follows its reply's place in the thread, and the replies are read back
 * in time order, those without a time first). The writer reports each as a
 * diagnostic.
 */
const flatThreads = (normal: Normal): Normal =>
  normal.map((normalBlock) =>
    Predicate.isTagged(normalBlock, "Sheet")
      ? {
          ...normalBlock,
          comments: normalBlock.comments.map(({ cell, comment }) => ({
            cell,
            comment: {
              ...bareComment(
                comment,
                Array.isReadonlyArrayNonEmpty(comment.replies) || metaFields(comment)[3] !== "",
              ),
              replies: Array.sort(
                replyMembers(comment).map((replyMember) => bareComment(replyMember, true)),
                byTime,
              ),
            },
          })),
        }
      : normalBlock,
  );

const withoutAddresses = (tokens: ReadonlyArray<Token>): ReadonlyArray<Token> =>
  tokens.map((token) =>
    Predicate.isTagged(token, "Word")
      ? { ...token, text: token.text.replace(/<Image \S+/g, "<Image") }
      : token,
  );

/** Where a picture's file is: PDF has its pixels, EPUB a file, and the reader has its own address for it. */
const pictureAddresses = (normal: Normal): Normal =>
  mapBlocks(normal, (normalBlock) => {
    if (Predicate.isTagged(normalBlock, "Lines"))
      return { ...normalBlock, lines: normalBlock.lines.map(withoutAddresses) };
    return Predicate.isTagged(normalBlock, "Para") || Predicate.isTagged(normalBlock, "Header")
      ? { ...normalBlock, text: withoutAddresses(normalBlock.text) }
      : normalBlock;
  });

const isSpan = (mark: string): boolean => mark.startsWith("span:");

/**
 * PDF names a place, not the text from there on: a span's id is found again if
 * a link leads there, before the text, and one at the start of a heading is the heading's.
 */
const spansAsPlaces = (normal: Normal): Normal =>
  mapBlocks(normal, (normalBlock) => {
    if (!Predicate.isTagged(normalBlock, "Para") && !Predicate.isTagged(normalBlock, "Header"))
      return normalBlock;
    const first = marksOf(normalBlock.text[0] ?? { _tag: "Space" }).find(isSpan);
    const text = normalizeTokens(
      normalBlock.text.map((token) =>
        Predicate.isTagged(token, "Word") || Predicate.isTagged(token, "Code")
          ? {
              ...token,
              marks: marksOf(token)
                .filter((mark) => !isSpan(mark))
                .join("|"),
            }
          : token,
      ),
    );
    return Predicate.isTagged(normalBlock, "Header") && normalBlock.id === ""
      ? { ...normalBlock, id: first?.slice("span:".length) ?? "", text }
      : { ...normalBlock, text };
  });

/** What is around a block that is in `Div`s, without them. */
const withoutDivs = (blocks: ReadonlyArray<NormalBlock>): ReadonlyArray<NormalBlock> =>
  blocks.flatMap((block) =>
    Predicate.isTagged(block, "Div") ? withoutDivs(block.content) : [block],
  );

/** A notebook has a `Div` for each cell, and Markdown, which has none and no ids, in it. */
const cellsOfMarkdown = (normal: Normal): Normal =>
  mapBlocks(mapBlockLists(normal, withoutDivs), (block) =>
    Predicate.isTagged(block, "Header") ? { ...block, id: "" } : block,
  );

const CASES: ReadonlyArray<Case> = [
  // CSV carries a type per column, not per cell.
  { format: Csv.format, family: "sheet", options: { columnTyped: true }, runs: 100 },
  { format: Csv.tsvFormat, family: "sheet", options: { columnTyped: true }, runs: 50 },
  {
    format: Xlsx.format,
    family: "sheet",
    limits: [{ erase: flatThreads }],
    runs: 100,
  },
  {
    format: Docx.format,
    family: "prose",
    limits: [{ erase: wholeSpanHeadings }],
    runs: 100,
  },
  {
    format: Pptx.format,
    family: "deck",
    limits: [
      // DrawingML has no list container: adjacent bullet lists read back as one.
      { erase: adjacentBulletLists },
      // A title placeholder's text reads back as level-1 headings.
      { erase: titleHeadings },
    ],
    runs: 100,
  },
  {
    format: Rtf.format,
    family: "prose",
    limits: [{ erase: wholeSpanHeadings }],
    runs: 100,
  },
  {
    format: Pdf.format,
    family: "prose",
    options: { embedsPictures: true },
    limits: [{ erase: pictureAddresses }, { erase: spansAsPlaces }],
    // The writer tags its output and the reader takes the structure from the
    // tags, so headings keep their levels, paragraphs and lists their
    // breaks, list items their paragraphs, and a line's trailing hyphen its
    // space (only a soft hyphen joins a tagged word across lines).
    runs: 50,
  },
  { format: Pandoc.format, family: "prose", runs: 100 },
  { format: Markdown.format, family: "prose", runs: 200 },
  { format: Markdown.commonmarkFormat, family: "prose", runs: 100 },
  { format: Html.format, family: "prose", runs: 200 },
  {
    format: Epub.format,
    family: "prose",
    options: { embedsPictures: true },
    limits: [{ erase: pictureAddresses }],
    runs: 100,
  },
  {
    format: Jupyter.format,
    family: "prose",
    limits: [{ erase: cellsOfMarkdown }],
    runs: 200,
  },
];

describe("every write-profile document round-trips", () => {
  CASES.forEach(({ format, family, options, runs, limits = [] }) => {
    const normal = (doc: Document): string =>
      normalJson(limits.reduce((accumulated, limit) => limit.erase(accumulated), normalize(doc)));
    const roundTrip = (doc: Document) =>
      Effect.gen(function* () {
        const reader = yield* Effect.fromOption(format.reader);
        const writer = yield* Effect.fromOption(format.writer);
        return yield* reader.read(yield* writer.write(trustAs(doc)));
      });
    /** Both normal forms of a falsified check's shrunk document. */
    const explain = (result: Arbitrary.CheckResult<Document, unknown>) =>
      Effect.gen(function* () {
        if (!Predicate.isTagged(result, "Falsified")) return undefined;
        const doc = result.shrunkInput;
        const back = yield* Effect.result(roundTrip(doc));

        const actual = Result.match(back, { onSuccess: normal, onFailure: String });
        return `\nexpected ${normal(doc)}\nactual   ${actual}`;
      });
    it.effect(
      `${format.id}: read(write(doc)) normalises to doc`,
      () =>
        Effect.gen(function* () {
          const result = yield* Arbitrary.checkEffect(
            arbitraryDocument(format.writeProfile, family, options),
            (doc) => Effect.map(roundTrip(doc), (back) => normal(back) === normal(doc)),
            { runs, seed: 109, size: 10 },
          );
          assert.strictEqual(
            Arbitrary.formatCheckFailure(result),
            undefined,
            yield* explain(result),
          );
          // (generous: a hundred round trips through a format, slower still under coverage)
        }),
      120_000,
    );
  });
});
