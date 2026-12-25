/**
 * Walks a document and reports the set of {@link Feature}s it actually uses.
 * This is the basis of profile conformance (`validate`/`is`) and of narrowing:
 * a document conforms to a profile iff every feature it uses is allowed.
 */

import * as Predicate from "effect/Predicate";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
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
const attrOf = (n: Inline | Block | Shape): Option.Option<Attributes> =>
  "attr" in n ? n.attr : Option.none();

const addTag = (tag: string, acc: Set<Feature>): void => {
  const f = featureOfTag(tag);
  if (Option.isSome(f)) acc.add(f.value);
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
  usedAttrFeatures(attr).forEach((f) => acc.add(FACET_OF[f](node)));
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
  ns.forEach((n) => stack.push({ k: "inline", n }));
};

const pushBlocks = (ns: ReadonlyArray<Block>, stack: Stack): void => {
  ns.forEach((n) => stack.push({ k: "block", n }));
};

type Walk<N extends { readonly _tag: string }> = TagHandlers<N, [Set<Feature>, Stack], void>;

const inlineContent = (
  n: { readonly content: ReadonlyArray<Inline> },
  _: Set<Feature>,
  stack: Stack,
) => pushInlines(n.content, stack);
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
  Cite: (n, _, stack) => {
    pushInlines(n.content, stack);
    n.citations.forEach((c) => {
      pushInlines(c.prefix, stack);
      pushInlines(c.suffix, stack);
    });
  },
  Image: (n, _, stack) => pushInlines(n.alt, stack),
  Note: (n, _, stack) => pushBlocks(n.content, stack),
  Str: leaf,
  Space: leaf,
  SoftBreak: leaf,
  LineBreak: leaf,
  Code: leaf,
  Math: leaf,
  RawInline: leaf,
};

const walkInline = (n: Inline, acc: Set<Feature>, stack: Stack): void => {
  addTag(n._tag, acc);
  addAttr(attrOf(n), n._tag, acc);
  dispatchTag(INLINE_CHILDREN, n, acc, stack);
};

const walkTable = (t: Table, acc: Set<Feature>, stack: Stack): void => {
  if (Option.isSome(t.caption)) pushInlines(t.caption.value, stack);
  const rows = [...t.head, ...t.body, ...t.foot];
  rows.forEach((row) =>
    row.cells.forEach((c) => {
      addAttr(c.attr, "TableCell", acc);
      pushBlocks(c.content, stack);
    }),
  );
};

const walkCell = (c: SheetCell, acc: Set<Feature>, stack: Stack): void => {
  addTag(c._tag, acc);
  if (Option.isSome(c.style)) acc.add("cell.style");
  if (Predicate.isTagged(c, "CellRichText")) pushInlines(c.runs, stack);
};

/** Whether an optional flag of a node is there and true. */
export const isSet = (flag: Option.Option<boolean>): boolean => Option.isSome(flag) && flag.value;

/** Whether a worksheet hides anything: itself, a column or a row (`sheet.hidden`). */
const hidesAnything = (w: Worksheet): boolean =>
  Option.isSome(w.visibility) ||
  w.columns.some((col) => isSet(col.hidden)) ||
  w.rows.some((row) => !isPlainRow(row) && isSet(row.hidden));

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
export const isThreadComment = (c: Comment): boolean =>
  Arr.isReadonlyArrayNonEmpty(c.replies) || Option.isSome(c.resolved);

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
const walkComment = (c: Comment, acc: Set<Feature>, stack: Stack): void => {
  if (isThreadComment(c)) acc.add("review.threads");
  pushBlocks(c.content, stack);
  c.replies.forEach((reply) => stack.push({ k: "comment", n: reply, thread: true }));
};

const walkWorksheet = (w: Worksheet, acc: Set<Feature>, stack: Stack): void => {
  if (Option.isSome(w.comments) && Arr.isReadonlyArrayNonEmpty(w.comments.value)) {
    acc.add("review.comments");
    w.comments.value.forEach(({ comment }) =>
      stack.push({ k: "comment", n: comment, thread: isThreadComment(comment) }),
    );
  }
  if (Arr.isReadonlyArrayNonEmpty(w.merges)) acc.add("sheet.merges");
  if (Arr.isReadonlyArrayNonEmpty(w.columns)) acc.add("sheet.columns");
  if (w.columns.some((col) => Option.isSome(col.style))) acc.add("cell.style");
  if (hidesAnything(w)) acc.add("sheet.hidden");
  w.rows.forEach((row) =>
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
  TextBox: (s, _, stack) => pushBlocks(s.content, stack),
  Placeholder: (s, _, stack) => pushBlocks(s.content, stack),
  TableShape: (s, acc, stack) => walkTable(s.table, acc, stack),
  Picture: leaf,
};

const walkShape = (s: Shape, acc: Set<Feature>, stack: Stack): void => {
  addTag(s._tag, acc);
  addAttr(attrOf(s), s._tag, acc);
  if (Option.isSome(s.geometry)) acc.add("shape.geometry");
  dispatchTag(SHAPE_CHILDREN, s, acc, stack);
};

const walkSlideShow = (d: SlideShow, acc: Set<Feature>, stack: Stack): void => {
  d.slides.forEach((sl) => {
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
  n: { readonly content: ReadonlyArray<Block> },
  _: Set<Feature>,
  stack: Stack,
) => pushBlocks(n.content, stack);
const listItems = (
  n: { readonly items: ReadonlyArray<ReadonlyArray<Block>> },
  _: Set<Feature>,
  stack: Stack,
) => {
  n.items.forEach((item) => pushBlocks(item, stack));
};

const BLOCK_CHILDREN: Walk<Block> = {
  Plain: inlineContent,
  Para: inlineContent,
  Header: inlineContent,
  LineBlock: (b, _, stack) => {
    b.lines.forEach((line) => pushInlines(line, stack));
  },
  CodeBlock: leaf,
  RawBlock: leaf,
  HorizontalRule: leaf,
  BlockQuote: blockContent,
  Div: blockContent,
  Figure: (b, _, stack) => {
    pushBlocks(b.caption, stack);
    pushBlocks(b.content, stack);
  },
  OrderedList: listItems,
  BulletList: listItems,
  DefinitionList: (b, _, stack) => {
    b.items.forEach((item) => {
      pushInlines(item.term, stack);
      item.definitions.forEach((def) => pushBlocks(def, stack));
    });
  },
  Table: walkTable,
  Worksheet: walkWorksheet,
  SlideShow: walkSlideShow,
};

const walkBlock = (b: Block, acc: Set<Feature>, stack: Stack): void => {
  addTag(b._tag, acc);
  addAttr(attrOf(b), b._tag, acc);
  dispatchTag(BLOCK_CHILDREN, b, acc, stack);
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
  while (Arr.isReadonlyArrayNonEmpty(stack)) {
    const work = stack.pop()!;
    visit?.(work);
    walk(work, acc, stack);
  }
};

/** The set of features a document uses. */
export const collectFeatures = (doc: Document): Set<Feature> => {
  const acc = new Set<Feature>();
  let worksheetCount = 0;
  for (const b of doc.blocks) if (Predicate.isTagged(b, "Worksheet")) worksheetCount += 1;
  if (worksheetCount > 1) acc.add("sheet.multiple");
  if (Option.exists(doc.resources, (bag) => !Rec.isEmptyRecord(bag))) acc.add("doc.resources");
  if (Option.isSome(doc.font)) acc.add("doc.font");

  const stack: Stack = [];
  pushBlocks(doc.blocks, stack);
  drain(stack, acc);
  return acc;
};

/**
 * The features a document uses inside nodes of the feature `within` (their
 * descendants, not the nodes themselves): what a profile's `notWithin` rules
 * check.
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
    drain(sub, inside);
  });
  return inside;
};

/** Features the document uses that are not in `allowed`. */
export const unsupportedFeatures = (doc: Document, allowed: ReadonlySet<Feature>): Feature[] => {
  return [...collectFeatures(doc)].filter((f) => !allowed.has(f));
};

/** The features of `whole` rules about rich cells that `ws`'s rich cells break. */
const wholeViolations = (ws: Worksheet, whole: ReadonlyArray<Whole>): ReadonlyArray<Feature> => {
  const rules = whole.filter((r) => r.within === "cell.richText");
  if (Arr.isReadonlyArrayEmpty(rules)) return [];
  return rules
    .filter((rule) =>
      ws.rows.some((row) =>
        rowCellsOf(row).some((position) => {
          const c = cellNode(position);
          return Predicate.isTagged(c, "CellRichText") && breaksWhole(c.runs, rule);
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
    Arr.isReadonlyArrayEmpty(onlyWithin) &&
    Arr.isReadonlyArrayEmpty(fieldValues) &&
    Arr.isReadonlyArrayEmpty(whole)
  )
    return [];
  const out: Feature[] = [];
  const outside: ReadonlyArray<boolean> = onlyWithin.map(() => false);
  const stack: Array<{ readonly work: Work; readonly inside: ReadonlyArray<boolean> }> =
    doc.blocks.map((n) => ({ work: { k: "block", n }, inside: outside }));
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
    onlyWithin.forEach((rule, i) => {
      if (Option.contains(feature, rule.feature) && inside[i] !== true) out.push(rule.feature);
    });
    const childInside = onlyWithin.map(
      (rule, i) =>
        inside[i] === true || (containers.includes(rule.within) && isContainer(work.n, rule)),
    );
    const children: Stack = [];
    walk(work, scratch, children);
    children.forEach((child) => stack.push({ work: child, inside: childInside }));
  }
  return Arr.dedupe(out);
};
