/**
 * Walks a document and reports the set of {@link Feature}s it actually uses.
 * This is the basis of profile conformance (`validate`/`is`) and of narrowing:
 * a document conforms to a profile iff every feature it uses is allowed.
 */

import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { type Attributes, usedAttrFeatures } from "../schema/attributes.ts";
import {
  type Block,
  type Comment,
  isPlainRow,
  type Inline,
  type SheetCell,
  type Shape,
  type Table,
  type Worksheet,
  type SlideShow,
} from "../schema/ast.ts";
import { Document } from "../schema/document.ts";
import { rowCellsOf } from "../schema/sheet.ts";
import { cellNode } from "../schema/trusted.ts";
import {
  type AttrFeature,
  type Feature,
  featureOfTag,
  idFeatureOf,
  keyValueFeatureOf,
  styleFeatureOf,
} from "../schema/feature.ts";
import { dispatchTag, type TagHandlers } from "./dispatch.ts";
import {
  breaksWhole,
  type FieldValues,
  fieldMatches,
  isContainer,
  type OnlyWithin,
  type Whole,
} from "./rules.ts";

/** A node's attributes, none for a kind of node that has no `attr`. */
const attrOf = (node: Inline | Block | Shape): Option.Option<Attributes> =>
  "attr" in node ? node.attr : Option.none();

const addTag = (tag: string, acc: Set<Feature>): void => {
  const option = featureOfTag(tag);
  if (Option.isSome(option)) acc.add(option.value);
};

/** A node's facet of each kind of attribute, by its tag. */
const FACET_OF: Readonly<Record<AttrFeature, (tag: string) => Feature>> = {
  "attr.id": idFeatureOf,
  "attr.classes": () => "attr.classes",
  "attr.keyValue": keyValueFeatureOf,
  "attr.style": styleFeatureOf,
};

/** A node's attribute facets, as those of `node` (its tag). */
const addAttr = (attr: Option.Option<Attributes>, node: string, acc: Set<Feature>): void => {
  usedAttrFeatures(attr).forEach((usedAttrFeature) => acc.add(FACET_OF[usedAttrFeature](node)));
};

// Each walk adds a node's own features and pushes its children onto an
// explicit work stack rather than recursing, so arbitrarily deep documents
// can't overflow the call stack.
type Work =
  | { readonly k: "block"; readonly n: Block }
  | { readonly k: "inline"; readonly n: Inline }
  | { readonly k: "shape"; readonly n: Shape }
  | { readonly k: "comment"; readonly n: Comment; readonly thread: boolean };

type Stack = Work[];

const pushInlines = (ns: ReadonlyArray<Inline>, stack: Stack): void => {
  ns.forEach((inline) => stack.push({ k: "inline", n: inline }));
};

const pushBlocks = (ns: ReadonlyArray<Block>, stack: Stack): void => {
  ns.forEach((block) => stack.push({ k: "block", n: block }));
};

type Walk<N extends { readonly _tag: string }> = TagHandlers<N, [Set<Feature>, Stack], void>;

const inlineContent = (
  node: { readonly content: ReadonlyArray<Inline> },
  _: Set<Feature>,
  stack: Stack,
) => pushInlines(node.content, stack);
const leaf = (): void => {};

/** Push an inline's children; its own tag and attributes are recorded by `walkInline`. */
const INLINE_CHILDREN: Walk<Inline> = {
  Emph: inlineContent,
  Strong: inlineContent,
  Underline: inlineContent,
  Strikeout: inlineContent,
  Superscript: inlineContent,
  Subscript: inlineContent,
  SmallCaps: inlineContent,
  Quoted: inlineContent,
  Link: inlineContent,
  Span: inlineContent,
  Cite: (cite, _, stack) => {
    pushInlines(cite.content, stack);
    cite.citations.forEach((citation) => {
      pushInlines(citation.prefix, stack);
      pushInlines(citation.suffix, stack);
    });
  },
  Image: (image, _, stack) => pushInlines(image.alt, stack),
  Note: (note, _, stack) => pushBlocks(note.content, stack),
  Str: leaf,
  Space: leaf,
  SoftBreak: leaf,
  LineBreak: leaf,
  Code: leaf,
  Math: leaf,
  RawInline: leaf,
};

const walkInline = (inline: Inline, acc: Set<Feature>, stack: Stack): void => {
  addTag(inline._tag, acc);
  addAttr(attrOf(inline), inline._tag, acc);
  dispatchTag(INLINE_CHILDREN, inline, acc, stack);
};

const walkTable = (table: Table, acc: Set<Feature>, stack: Stack): void => {
  if (Option.isSome(table.caption)) pushInlines(table.caption.value, stack);
  const rows = [...table.head, ...table.body, ...table.foot];
  rows.forEach((row) =>
    row.cells.forEach((cell) => {
      addAttr(cell.attr, "TableCell", acc);
      pushBlocks(cell.content, stack);
    }),
  );
};

const walkCell = (sheetCell: SheetCell, acc: Set<Feature>, stack: Stack): void => {
  addTag(sheetCell._tag, acc);
  if (Option.isSome(sheetCell.style)) acc.add("cell.style");
  if (Predicate.isTagged(sheetCell, "CellRichText")) pushInlines(sheetCell.runs, stack);
};

/** Whether an optional flag of a node is there and true. */
export const isSet = (flag: Option.Option<boolean>): boolean => Option.isSome(flag) && flag.value;

/** Whether a worksheet hides anything: itself, a column or a row (`sheet.hidden`). */
const hidesAnything = (worksheet: Worksheet): boolean =>
  Option.isSome(worksheet.visibility) ||
  worksheet.columns.some((col) => isSet(col.hidden)) ||
  worksheet.rows.some((row) => !isPlainRow(row) && isSet(row.hidden));

/**
 * The feature a walked node stands for: its tag's, or `review.comments` for a
 * comment (which has no tag), so a structural rule can name "inside a
 * comment" as it names "inside a heading".
 */
const workFeature = (work: Work): Option.Option<Feature> =>
  work.k === "comment" ? Option.some("review.comments") : featureOfTag(work.n._tag);

/**
 * Whether `c` uses thread features: it has replies or a resolved mark.
 * The test behind `review.threads`; a format that writes threads writes a
 * comment as one by this test.
 */
export const isThreadComment = (comment: Comment): boolean =>
  Array.isReadonlyArrayNonEmpty(comment.replies) || Option.isSome(comment.resolved);

/**
 * The features a walked node is inside of, for a structural rule's `within`:
 * a comment is `review.comments`, and a comment of a thread (one that is
 * {@link isThreadComment}, or a reply) is also `review.threads`, so a format
 * that holds threads as plain text can say so.
 */
const workContainers = (work: Work): ReadonlyArray<Feature> =>
  work.k === "comment"
    ? work.thread
      ? ["review.comments", "review.threads"]
      : ["review.comments"]
    : Option.toArray(featureOfTag(work.n._tag));

/** A comment's body goes on the stack, and so do its replies, which are always of a thread. */
const walkComment = (comment: Comment, acc: Set<Feature>, stack: Stack): void => {
  if (isThreadComment(comment)) acc.add("review.threads");
  pushBlocks(comment.content, stack);
  comment.replies.forEach((reply) => stack.push({ k: "comment", n: reply, thread: true }));
};

const walkWorksheet = (worksheet: Worksheet, acc: Set<Feature>, stack: Stack): void => {
  if (
    Option.isSome(worksheet.comments) &&
    Array.isReadonlyArrayNonEmpty(worksheet.comments.value)
  ) {
    acc.add("review.comments");
    worksheet.comments.value.forEach(({ comment }) =>
      stack.push({ k: "comment", n: comment, thread: isThreadComment(comment) }),
    );
  }
  if (Array.isReadonlyArrayNonEmpty(worksheet.merges)) acc.add("sheet.merges");
  if (Array.isReadonlyArrayNonEmpty(worksheet.columns)) acc.add("sheet.columns");
  if (worksheet.columns.some((col) => Option.isSome(col.style))) acc.add("cell.style");
  if (hidesAnything(worksheet)) acc.add("sheet.hidden");
  worksheet.rows.forEach((row) =>
    rowCellsOf(row).forEach((position) => {
      // a bare scalar has only its tag's feature: no cell node is built to learn it
      if (Predicate.isString(position)) acc.add("cell.text");
      else if (Predicate.isNumber(position)) acc.add("cell.number");
      else if (Predicate.isBoolean(position)) acc.add("cell.boolean");
      else if (position !== undefined) walkCell(position, acc, stack);
    }),
  );
};

const SHAPE_CHILDREN: Walk<Shape> = {
  TextBox: (textBox, _, stack) => pushBlocks(textBox.content, stack),
  Placeholder: (placeholder, _, stack) => pushBlocks(placeholder.content, stack),
  TableShape: (tableShape, acc, stack) => walkTable(tableShape.table, acc, stack),
  Picture: leaf,
};

const walkShape = (shape: Shape, acc: Set<Feature>, stack: Stack): void => {
  addTag(shape._tag, acc);
  addAttr(attrOf(shape), shape._tag, acc);
  if (Option.isSome(shape.geometry)) acc.add("shape.geometry");
  dispatchTag(SHAPE_CHILDREN, shape, acc, stack);
};

const walkSlideShow = (slideShow: SlideShow, acc: Set<Feature>, stack: Stack): void => {
  slideShow.slides.forEach((sl) => {
    addAttr(sl.attr, "Slide", acc);
    if (Option.isSome(sl.layout)) acc.add("deck.layout");
    if (isSet(sl.hidden)) acc.add("deck.hidden");
    if (Option.isSome(sl.section)) acc.add("deck.section");
    if (Option.isSome(sl.notes)) {
      acc.add("deck.notes");
      pushBlocks(sl.notes.value, stack);
    }
    sl.shapes.forEach((sh) => stack.push({ k: "shape", n: sh }));
  });
};

const blockContent = (
  node: { readonly content: ReadonlyArray<Block> },
  _: Set<Feature>,
  stack: Stack,
) => pushBlocks(node.content, stack);
const listItems = (
  node: { readonly items: ReadonlyArray<ReadonlyArray<Block>> },
  _: Set<Feature>,
  stack: Stack,
) => {
  node.items.forEach((item) => pushBlocks(item, stack));
};

const BLOCK_CHILDREN: Walk<Block> = {
  Plain: inlineContent,
  Para: inlineContent,
  Header: inlineContent,
  LineBlock: (lineBlock, _, stack) => {
    lineBlock.lines.forEach((line) => pushInlines(line, stack));
  },
  CodeBlock: leaf,
  RawBlock: leaf,
  HorizontalRule: leaf,
  BlockQuote: blockContent,
  Div: blockContent,
  Figure: (figure, _, stack) => {
    pushBlocks(figure.caption, stack);
    pushBlocks(figure.content, stack);
  },
  OrderedList: listItems,
  BulletList: listItems,
  DefinitionList: (definitionList, _, stack) => {
    definitionList.items.forEach((item) => {
      pushInlines(item.term, stack);
      item.definitions.forEach((def) => pushBlocks(def, stack));
    });
  },
  Table: walkTable,
  Worksheet: walkWorksheet,
  SlideShow: walkSlideShow,
};

const walkBlock = (block: Block, acc: Set<Feature>, stack: Stack): void => {
  addTag(block._tag, acc);
  addAttr(attrOf(block), block._tag, acc);
  dispatchTag(BLOCK_CHILDREN, block, acc, stack);
};

/** Record one node's own features into `acc` and push its children onto `stack`. */
const walk = (work: Work, acc: Set<Feature>, stack: Stack): void => {
  if (work.k === "block") {
    walkBlock(work.n, acc, stack);
  } else if (work.k === "inline") {
    walkInline(work.n, acc, stack);
  } else if (work.k === "shape") {
    walkShape(work.n, acc, stack);
  } else {
    walkComment(work.n, acc, stack);
  }
};

/** Walk everything on `stack`, recording features into `acc`; `visit` sees each node first. */
const drain = (stack: Stack, acc: Set<Feature>, visit?: (work: Work) => void): void => {
  while (Array.isReadonlyArrayNonEmpty(stack)) {
    const work = stack.pop()!;
    visit?.(work);
    walk(work, acc, stack);
  }
};

/** The set of features a document uses. */
export const collectFeatures = (doc: Document): Set<Feature> => {
  const acc = new Set<Feature>();
  let worksheetCount = 0;
  for (const block of doc.blocks) if (Predicate.isTagged(block, "Worksheet")) worksheetCount += 1;
  if (worksheetCount > 1) acc.add("sheet.multiple");
  if (Option.exists(doc.resources, (bag) => !Record.isEmptyRecord(bag))) acc.add("doc.resources");
  if (Option.isSome(doc.font)) acc.add("doc.font");

  const stack: Stack = [];
  pushBlocks(doc.blocks, stack);
  drain(stack, acc);
  return acc;
};

/**
 * The features a document uses inside nodes of the feature `within` (their
 * descendants, not the nodes themselves): what a profile's `notWithin` rules
 * check. A note is a text of its own, so what is in one is inside the note,
 * and not inside what the note is in.
 */
export const collectFeaturesWithin = (doc: Document, within: Feature): Set<Feature> => {
  const inside = new Set<Feature>();
  const stack: Stack = [];
  pushBlocks(doc.blocks, stack);
  drain(stack, new Set(), (work) => {
    if (!workContainers(work).includes(within)) return;
    // the node's own features go nowhere; its descendants' are what's inside it
    const sub: Stack = [];
    walk(work, new Set(), sub);
    for (let inner = sub.pop(); inner !== undefined; inner = sub.pop())
      walk(
        inner,
        inside,
        Predicate.isTagged(inner.n, "Note") && within !== "inline.note" ? [] : sub,
      );
  });
  return inside;
};

/** Features the document uses that are not in `allowed`. */
export const unsupportedFeatures = (doc: Document, allowed: ReadonlySet<Feature>): Feature[] => {
  return [...collectFeatures(doc)].filter((feature) => !allowed.has(feature));
};

/** The features of `whole` rules about rich cells that `ws`'s rich cells break. */
const wholeViolations = (ws: Worksheet, whole: ReadonlyArray<Whole>): ReadonlyArray<Feature> => {
  const rules = whole.filter((result) => result.within === "cell.richText");
  if (Array.isReadonlyArrayEmpty(rules)) return [];
  return rules
    .filter((rule) =>
      ws.rows.some((row) =>
        rowCellsOf(row).some((position) => {
          const sheetCell = cellNode(position);
          return Predicate.isTagged(sheetCell, "CellRichText") && breaksWhole(sheetCell.runs, rule);
        }),
      ),
    )
    .map((rule) => rule.feature);
};

/**
 * The features a document uses where a profile's `onlyWithin`, `fieldValues`
 * or `whole` rules keep them out: a node of an `onlyWithin` rule's
 * feature with no ancestor that is a qualifying `within` node, a node of a
 * `fieldValues` rule's feature whose field holds another value, and a `whole`
 * rule's feature over only part of a rich cell. One walk,
 * which carries for each `onlyWithin` rule whether it is inside a qualifying
 * node; without rules there is no walk.
 */
export const placementViolations = (
  doc: Document,
  onlyWithin: ReadonlyArray<OnlyWithin>,
  fieldValues: ReadonlyArray<FieldValues>,
  whole: ReadonlyArray<Whole> = [],
): Feature[] => {
  if (
    Array.isReadonlyArrayEmpty(onlyWithin) &&
    Array.isReadonlyArrayEmpty(fieldValues) &&
    Array.isReadonlyArrayEmpty(whole)
  )
    return [];
  const out: Feature[] = [];
  const outside: ReadonlyArray<boolean> = onlyWithin.map(() => false);
  const stack: Array<{ readonly work: Work; readonly inside: ReadonlyArray<boolean> }> =
    doc.blocks.map((block) => ({ work: { k: "block", n: block }, inside: outside }));
  const scratch = new Set<Feature>();
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { work, inside } = item;
    const feature = workFeature(work);
    const containers = workContainers(work);
    if (Predicate.isTagged(work.n, "Worksheet")) out.push(...wholeViolations(work.n, whole));
    fieldValues.forEach((rule) => {
      if (Option.contains(feature, rule.feature) && !fieldMatches(work.n, rule))
        out.push(rule.feature);
    });
    onlyWithin.forEach((rule, index) => {
      if (Option.contains(feature, rule.feature) && inside[index] !== true) out.push(rule.feature);
    });
    const childInside = onlyWithin.map(
      (rule, index) =>
        inside[index] === true || (containers.includes(rule.within) && isContainer(work.n, rule)),
    );
    const children: Stack = [];
    walk(work, scratch, children);
    children.forEach((child) => stack.push({ work: child, inside: childInside }));
  }
  return Array.dedupe(out);
};
