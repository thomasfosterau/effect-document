/**
 * Nesting depth: how deeply blocks, inlines and shapes nest in a document.
 *
 * Every walk here uses an explicit stack, so measuring an arbitrarily deep
 * document can't overflow the call stack. Readers use {@link nestingDepth} to
 * refuse untrusted input that nests deeper than a limit, which keeps the rest
 * of the toolkit (including the recursive `narrow` and Schema encoding) within
 * safe bounds.
 */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import {
  type Block,
  type CellComment,
  type Comment,
  type Inline,
  isPlainRow,
  type Shape,
} from "./ast.ts";
import type { Document } from "./document.ts";

/** A node that counts as one level of nesting. */
export type NestedNode = Block | Inline | Shape;

/**
 * The default maximum nesting depth readers accept: far above any real
 * document, far below what the recursive walks can handle.
 *
 * The binding constraint is Schema encoding: Effect's Schema parser recurses
 * several frames per schema level, and a `Table` level is three schema levels
 * (`Table`, `TableRow`, `Cell`). On Node's default stack, encoding a document
 * of nested tables overflows from about 240 levels in a fresh process, a
 * `DefinitionList` chain from about 290 and a `BlockQuote` chain from about
 * 630, so readers stop at 128. `encodeDocument` / `decodeDocument` handle any
 * depth, but `narrow` and the writers still recurse.
 */
export const DEFAULT_MAX_NESTING_DEPTH = 128;

/**
 * The blocks of a worksheet's comments: each comment's body and those of
 * its replies, replies of replies and so on, collected with a work list so a
 * long reply chain can't overflow the stack. They count as directly inside
 * the worksheet.
 */
const commentBlocks = (comments: ReadonlyArray<CellComment>): ReadonlyArray<Block> =>
  Array.unfold(
    comments.map((comment) => comment.comment),
    (pending): Option.Option<readonly [ReadonlyArray<Block>, Array<Comment>]> => {
      const [next, ...rest] = pending;
      return next === undefined
        ? Option.none()
        : Option.some([next.content, [...rest, ...next.replies]] as const);
    },
  ).flat();

/** The blocks, inlines and shapes directly inside a node. */
export const nestedChildren = (node: NestedNode): ReadonlyArray<NestedNode> => {
  return Match.value(node).pipe(
    Match.tag(
      "Emph",
      "Strong",
      "Underline",
      "Strikeout",
      "Superscript",
      "Subscript",
      "SmallCaps",
      "Quoted",
      "Link",
      "Span",
      (value) => {
        return value.content;
      },
    ),
    Match.tag("Cite", (cite) => {
      return [
        ...cite.content,
        ...cite.citations.flatMap((citation) => [...citation.prefix, ...citation.suffix]),
      ];
    }),
    Match.tag("Image", (image) => {
      return image.alt;
    }),
    Match.tag("Note", (note) => {
      return note.content;
      // ---- blocks
    }),
    Match.tag("Plain", "Para", "Header", (value) => {
      return value.content;
    }),
    Match.tag("LineBlock", (lineBlock) => {
      return lineBlock.lines.flat();
    }),
    Match.tag("BlockQuote", "Div", (value) => {
      return value.content;
    }),
    Match.tag("Figure", (figure) => {
      return [...figure.caption, ...figure.content];
    }),
    Match.tag("OrderedList", "BulletList", (list) => {
      return list.items.flat();
    }),
    Match.tag("DefinitionList", (definitionList) => {
      return definitionList.items.flatMap((it) => [...it.term, ...it.definitions.flat()]);
    }),
    Match.tag("Table", (table) => {
      return [
        ...Option.getOrElse(table.caption, () => []),
        ...[...table.head, ...table.body, ...table.foot].flatMap((tableRow) =>
          tableRow.cells.flatMap((cell) => cell.content),
        ),
      ];
    }),
    Match.tag("Worksheet", (worksheet) => {
      return [
        ...worksheet.rows.flatMap((row) =>
          (isPlainRow(row) ? row : row.cells).flatMap((current) =>
            Predicate.isTagged(current, "CellRichText") ? current.runs : [],
          ),
        ),
        ...commentBlocks(Option.getOrElse(worksheet.comments, () => [])),
      ];
    }),
    Match.tag("SlideShow", (slideShow) => {
      return slideShow.slides.flatMap((slide) => [
        ...Option.getOrElse(slide.notes, () => []),
        ...slide.shapes,
      ]);
      // ---- shapes
    }),
    Match.tag("TextBox", "Placeholder", (value) => {
      return value.content;
    }),
    Match.tag("TableShape", (tableShape) => {
      return [tableShape.table];
    }),
    Match.orElse(() => {
      return [];
    }),
  );
};

/**
 * The deepest chain of nested blocks, inlines and shapes in `blocks`: 0 for
 * none, 1 for flat content, `n + 2` for a paragraph inside `n` block quotes.
 * Stops early once the depth exceeds `stopAbove`, if given.
 */
export const blocksNestingDepth = (
  blocks: ReadonlyArray<Block>,
  stopAbove = Number.POSITIVE_INFINITY,
): number => {
  let max = 0;
  const stack: Array<readonly [NestedNode, number]> = blocks.map((block) => [block, 1] as const);
  while (Array.isReadonlyArrayNonEmpty(stack)) {
    const [node, depth] = stack.pop()!;
    if (depth > max) {
      max = depth;
      if (max > stopAbove) return max;
    }
    for (const child of nestedChildren(node)) stack.push([child, depth + 1]);
  }
  return max;
};

/** The nesting depth of a document's blocks; see {@link blocksNestingDepth}. */
export const nestingDepth = (doc: Document, stopAbove?: number): number =>
  blocksNestingDepth(doc.blocks, stopAbove);
