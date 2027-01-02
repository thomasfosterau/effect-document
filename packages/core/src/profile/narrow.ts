/**
 * Transforming documents between profiles.
 *
 * `widen` is free: a document in a subset profile already satisfies any superset
 * profile, so widening is an identity (the types guarantee soundness).
 *
 * `narrow` is lossy: it rewrites a document so it conforms to a target profile,
 * dropping or down-converting whatever the target can't represent, and reports
 * exactly what changed. This is the "some conversions will be required" path -
 * e.g. writing an Excel workbook to CSV.
 */

import * as Match from "effect/Match";
import * as Number from "effect/Number";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Result from "effect/Result";
import * as Effect from "effect/Effect";
import { isSet, isThreadComment } from "./collect.ts";
import { Attributes, FontProps, Style } from "../schema/attributes.ts";
import {
  type Block,
  BlockQuote,
  BulletList,
  CellBlank,
  CellBoolean,
  CellComment,
  CellDate,
  CellError,
  CellFormula,
  type FormulaResult,
  CellNumber,
  CellRichText,
  CellText,
  Cite,
  Citation,
  Code,
  CodeBlock,
  Comment,
  DefinitionItem,
  DefinitionList,
  Div,
  Emph,
  Figure,
  Header,
  HorizontalRule,
  Image,
  type Inline,
  LineBlock,
  LineBreak,
  Link,
  MergeRange,
  Math,
  Note,
  OrderedList,
  Para,
  Picture,
  Placeholder,
  Plain,
  Quoted,
  RawInline,
  type ColSpec,
  type RowCell,
  type SheetCell,
  type Shape,
  SheetColumn,
  SheetRow,
  isPlainRow,
  type WorksheetRow,
  Slide,
  SlideShow,
  SmallCaps,
  Space,
  Span,
  Str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  TableShape,
  TextBox,
  Underline,
  Worksheet,
} from "../schema/ast.ts";
import { Document, blocksToText, cellToText, inlinesToText } from "../schema/document.ts";
import { tableGrid, tableText } from "../schema/tables.ts";
import { denseRows, rowCellsOf, rowIndexes, sheetRow } from "../schema/sheet.ts";
import { cellNode } from "../schema/trusted.ts";
import { type Resources, resourceIdOf, resourceUrl } from "../schema/resource.ts";
import {
  type Feature,
  ID_FEATURE,
  type IdNode,
  keyValueFeatureOf,
  styleFeatureOf,
  TAG_FEATURE,
  ALL_FEATURES,
} from "../schema/feature.ts";
import { type Doc, type NotWithin, type Profile, trustAs } from "./profile.ts";
import {
  breaksWhole,
  childInlines,
  type FieldValues,
  fieldMatches,
  isContainer,
  type OnlyWithin,
  type RuleNode,
  type Whole,
} from "./rules.ts";
import { dispatchTag, type TagHandlers } from "./dispatch.ts";
import {
  type LossEntry,
  type LossPathSegment,
  type LossReport,
  lossReport,
  severityOf,
} from "./loss.ts";

// ============================================================================
// Loss report
// ============================================================================

/** The narrowed document and the loss report for it. */
export interface NarrowResult<To extends Feature> {
  readonly document: Doc<To>;
  readonly loss: LossReport;
}

// ============================================================================
// widen
// ============================================================================

/**
 * Widen a document to a superset profile. Pure identity at runtime; the
 * constraint `From extends To` makes this safe only when `To` is a superset.
 */
export const widen = <To extends Feature, From extends To = To>(doc: Doc<From>): Doc<To> =>
  // `From extends To`, and `Doc`'s feature parameter is a phantom in a
  // covariant position, so every `Doc<From>` is already a `Doc<To>`.
  doc;

// ============================================================================
// narrow
// ============================================================================

/**
 * Where `narrow` records losses: one shared list of entries, seen from a
 * position in the document. `at` gives the recorder for a child (sharing the
 * entries), and an entry's path is read up the chain only when one is
 * recorded, so positions cost nothing where nothing is lost.
 */
class Recorder {
  readonly entries: LossEntry[];
  /** Why features are lost here, beyond the generic detail: the reasons of the rules in force. */
  private readonly reasons: ReadonlyMap<Feature, string>;
  /** The recorder this position is under, and where; none at the document's blocks. */
  private readonly position: Option.Option<readonly [parent: Recorder, segment: LossPathSegment]>;
  constructor(
    entries: LossEntry[] = [],
    reasons: ReadonlyMap<Feature, string> = new Map(),
    position: Option.Option<readonly [parent: Recorder, segment: LossPathSegment]> = Option.none(),
  ) {
    this.entries = entries;
    this.reasons = reasons;
    this.position = position;
  }
  private detail(feature: Feature, detail: string): string {
    const reason = this.reasons.get(feature);
    return reason === undefined ? detail : `${detail}: ${reason}`;
  }
  /** The path from the document's blocks to this position (read up the chain, as deep as the node). */
  private path(): LossPathSegment[] {
    if (Option.isNone(this.position)) return [];
    const [parent, segment] = this.position.value;
    const path = parent.path();
    path.push(segment);
    return path;
  }
  private record(feature: Feature, action: LossEntry["action"], detail: string): void {
    this.entries.push({
      feature,
      action,
      severity: severityOf(feature, action),
      path: this.path(),
      detail: this.detail(feature, detail),
    });
  }
  drop(feature: Feature, detail: string): void {
    this.record(feature, "dropped", detail);
  }
  convert(feature: Feature, detail: string): void {
    this.record(feature, "converted", detail);
  }
  /** A recorder at the same position that adds `reasons` to the details of their features. */
  within(reasons: ReadonlyMap<Feature, string>): Recorder {
    return new Recorder(this.entries, new Map([...this.reasons, ...reasons]), this.position);
  }
  /** A recorder at the same position with `reasons` and no others. */
  outside(reasons: ReadonlyMap<Feature, string>): Recorder {
    return new Recorder(this.entries, reasons, this.position);
  }
  /** The recorder for the child at `segment` of this position. */
  at(segment: LossPathSegment): Recorder {
    return new Recorder(this.entries, this.reasons, Option.some([this, segment]));
  }
}

/** The context for the child at `segment`. */
const at = (ctx: Ctx, segment: LossPathSegment): Ctx => ({ ...ctx, rec: ctx.rec.at(segment) });

/** A 0-based column's letters: 0 is `A`, 25 `Z`, 26 `AA`. */
const columnLetters = (col: number): string => {
  const last = String.fromCodePoint(65 + (col % 26));
  // (`Math` here is the schema's math inline, so the division is spelled out)
  return col < 26 ? last : columnLetters((col - (col % 26)) / 26 - 1) + last;
};

/** A worksheet cell's A1 address, from its 0-based column and row. */
const cellAddress = (col: number, row: number): string => `${columnLetters(col)}${row + 1}`;

/** The notes of a target without any, for the end of the document: each one's narrowed blocks, in order. */
type NoteList = Array<ReadonlyArray<Block>>;

interface Ctx {
  readonly allowed: ReadonlySet<Feature>;
  /** What is allowed outside any node, why the rest is not, and the rules there. */
  readonly outside: Pick<Ctx, "allowed" | "rules" | "onlyWithin" | "fieldValues"> & {
    readonly reasons: ReadonlyMap<Feature, string>;
  };
  readonly rec: Recorder;
  /** The target profile's structural rules. */
  readonly rules: ReadonlyArray<NotWithin>;
  /** The target profile's `onlyWithin` rules, for features it allows only inside certain nodes. */
  readonly onlyWithin: ReadonlyArray<OnlyWithin>;
  /** The target profile's `fieldValues` rules. */
  readonly fieldValues: ReadonlyArray<FieldValues>;
  /** The target profile's features, to allow an `onlyWithin` feature again inside its node. */
  readonly profile: ReadonlySet<Feature>;
  /** The target profile's `whole` rules. */
  readonly whole: ReadonlyArray<Whole>;
  /** Where the notes go that can't stay; none puts a note's text where the note is. */
  readonly notes: Option.Option<NoteList>;
}

/**
 * The context for the contents of a kept node (`node`, of the feature
 * `within`): the features an `onlyWithin` rule allows only inside such a node
 * are allowed again, and the features a `notWithin` rule keeps out of
 * it are no longer allowed there, their loss entries giving the rule's reason.
 */
const inside = (within: Feature, node: RuleNode, ctx: Ctx): Ctx => {
  const admitted = ctx.onlyWithin.filter(
    (onlyWithin) =>
      onlyWithin.within === within &&
      ctx.profile.has(onlyWithin.feature) &&
      !ctx.allowed.has(onlyWithin.feature) &&
      isContainer(node, onlyWithin),
  );
  const rules = ctx.rules.filter(
    (rule) =>
      rule.within === within &&
      (ctx.allowed.has(rule.feature) ||
        admitted.some((onlyWithin) => onlyWithin.feature === rule.feature)),
  );
  if (Array.isReadonlyArrayEmpty(rules) && Array.isReadonlyArrayEmpty(admitted)) return ctx;
  const excluded = new Set(rules.map((rule) => rule.feature));
  return {
    ...ctx,
    allowed: new Set(
      [...ctx.allowed, ...admitted.map((onlyWithin) => onlyWithin.feature)].filter(
        (feature) => !excluded.has(feature),
      ),
    ),
    rec: ctx.rec.within(new Map(rules.map((rule) => [rule.feature, rule.reason]))),
  };
};

/**
 * The context for the contents of a kept note. It is a text of its own, so the
 * rules for what the note is in don't reach into it.
 */
const insideNote = (note: Note, ctx: Ctx): Ctx =>
  inside("inline.note", note, {
    ...ctx,
    allowed: new Set([...ctx.allowed, ...ctx.outside.allowed]),
    rec: ctx.rec.outside(ctx.outside.reasons),
  });

/**
 * The `fieldValues` rule `node` (of `feature`) breaks, if any: the profile
 * allows the feature, but not with the value one of the node's fields holds.
 */
const brokenFieldRule = (feature: Feature, node: RuleNode, ctx: Ctx): Option.Option<FieldValues> =>
  Array.findFirst(
    ctx.fieldValues,
    (fieldValue) => fieldValue.feature === feature && !fieldMatches(node, fieldValue),
  );

/** The context for narrowing a node as if the profile lacked `rule.feature`, with the rule's reason. */
const breaking = (rule: FieldValues, ctx: Ctx): Ctx => ({
  ...ctx,
  allowed: new Set([...ctx.allowed].filter((feature) => feature !== rule.feature)),
  rec: ctx.rec.within(new Map([[rule.feature, rule.reason]])),
});

/** One populated attribute facet, kept if the target allows it, else recorded as dropped. */
const keepFacet = <A>(
  value: Option.Option<A>,
  feature: Feature,
  reason: string,
  ctx: Ctx,
): Option.Option<A> => {
  if (Option.isNone(value) || ctx.allowed.has(feature)) return value;
  ctx.rec.drop(feature, reason);
  return Option.none();
};

/** A node's attributes narrowed to the target; `node` is its tag, for its id facet. */
const narrowAttr = (
  attr: Option.Option<Attributes>,
  node: IdNode,
  ctx: Ctx,
): Option.Option<Attributes> => {
  if (Option.isNone(attr)) return attr;
  const { id, classes, style, data } = attr.value;
  // facets in this order, so the loss report lists them id → classes → style → data
  const kept: Attributes = {
    id: keepFacet(id, ID_FEATURE[node], `format does not support ids on ${node} nodes`, ctx),
    classes: keepFacet(
      Option.filter(classes, Array.isReadonlyArrayNonEmpty),
      "attr.classes",
      "format does not support classes",
      ctx,
    ),
    style: keepFacet(style, styleFeatureOf(node), "format does not support inline styling", ctx),
    data: keepFacet(
      Option.filter(data, (value) => !Record.isEmptyReadonlyRecord(value)),
      keyValueFeatureOf(node),
      "format does not support custom attributes",
      ctx,
    ),
  };
  return Record.some<string, Option.Option<unknown>>({ ...kept }, Option.isSome)
    ? Option.some(kept)
    : Option.none();
};

// ---- inlines --------------------------------------------------------------

const narrowInlines = (inlines: ReadonlyArray<Inline>, ctx: Ctx): Inline[] =>
  inlines.flatMap((inline, index) => narrowInline(inline, at(ctx, index)));

/**
 * A formatting wrapper: kept with its narrowed content when the profile has
 * `feature`, else replaced by that content (a `converted` loss).
 */
const wrapper =
  <N extends Inline & { readonly content: ReadonlyArray<Inline> }>(
    feature: Feature,
    detail: string,
    rebuild: (n: N, content: Inline[], ctx: Ctx) => Inline,
  ) =>
  (value: N, ctx: Ctx): Inline[] => {
    if (ctx.allowed.has(feature))
      return [rebuild(value, narrowInlines(value.content, inside(feature, value, ctx)), ctx)];
    const content = narrowInlines(value.content, ctx);
    ctx.rec.convert(feature, detail);
    return content;
  };

/** A text-bearing inline: kept when the profile has `feature`, else its text as a `Str`. */
const textual =
  <N extends { readonly text: string }>(
    feature: Feature,
    detail: string,
    rebuild: (n: N, ctx: Ctx) => Inline,
  ) =>
  (value: N, ctx: Ctx): Inline[] => {
    if (ctx.allowed.has(feature)) return [rebuild(value, ctx)];
    ctx.rec.convert(feature, detail);
    return [new Str({ text: value.text })];
  };

/** Kept as it is: every profile has these. */
const always = (inline: Inline): Inline[] => [inline];

/** A note as its text in brackets. What is not a paragraph of it is plain text. */
const noteInPlace = (note: Note, ctx: Ctx): Inline[] => {
  ctx.rec.convert("inline.note", "note converted to text in brackets");
  const content = note.content.flatMap((block, index) => {
    const isText = Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain");
    const inlines = isText ? narrowInlines(block.content, at(ctx, index)) : lineInlines(block);
    return index === 0 ? inlines : [new Space({}), ...inlines];
  });
  return [new Space({}), new Str({ text: "[" }), ...content, new Str({ text: "]" })];
};

/** The text of a block on one line. */
const lineInlines = (block: Block): Inline[] => [
  new Str({ text: blocksToText([block]).replaceAll(/\s*\n\s*/g, " ") }),
];

/** A note as its number, its blocks added to `notes`. */
const noteAtEnd = (note: Note, notes: NoteList, ctx: Ctx): Inline[] => {
  // its place first: a note inside it comes after it
  const index = notes.push([]) - 1;
  ctx.rec.convert("inline.note", "note moved to the end of the document");
  const outside: Ctx = {
    ...ctx,
    allowed: ctx.outside.allowed,
    rules: ctx.outside.rules,
    onlyWithin: ctx.outside.onlyWithin,
    fieldValues: ctx.outside.fieldValues,
    rec: ctx.rec.outside(ctx.outside.reasons),
  };
  notes[index] = narrowBlocks(note.content, outside);
  return [new Str({ text: noteMark(index) })];
};

const noteMark = (index: number): string => `[${index + 1}]`;

/** The notes moved to the end of the document: after a rule, each starting with its number. */
const notesSection = (notes: NoteList, ctx: Ctx): Block[] => [
  ...(ctx.allowed.has("block.horizontalRule") && Array.isReadonlyArrayNonEmpty(notes)
    ? [new HorizontalRule({})]
    : []),
  ...notes.flatMap((blocks, index) =>
    withLead([new Str({ text: noteMark(index) }), new Space({})], blocks),
  ),
];

/** `blocks` with `lead` at the start of their first paragraph, or as a paragraph before them. */
const withLead = (lead: ReadonlyArray<Inline>, blocks: ReadonlyArray<Block>): Block[] => {
  const [first, ...rest] = blocks;
  return first !== undefined &&
    (Predicate.isTagged(first, "Para") || Predicate.isTagged(first, "Plain"))
    ? [new Para({ content: [...lead, ...first.content] }), ...rest]
    : [new Para({ content: lead }), ...blocks];
};

/** Text as inlines, its lines kept apart. */
const textLines = (text: string): Inline[] =>
  Array.intersperse(
    text.split("\n").map((line): Inline => new Str({ text: line })),
    new LineBreak({}),
  );

const INLINE: TagHandlers<Inline, [Ctx], Inline[]> = {
  Str: always,
  Space: always,
  // kept by every profile, except where one of its `notWithin` rules keeps it out of a node
  SoftBreak: (softBreak, ctx) => {
    if (ctx.allowed.has("inline.softBreak") || !ctx.profile.has("inline.softBreak"))
      return [softBreak];
    ctx.rec.convert("inline.softBreak", "line break reduced to a space");
    return [new Space({})];
  },
  LineBreak: always,
  Emph: wrapper("inline.emph", "Emph unwrapped to its text", (_, content) => new Emph({ content })),
  Strong: wrapper(
    "inline.strong",
    "Strong unwrapped to its text",
    (_, content) => new Strong({ content }),
  ),
  Underline: wrapper(
    "inline.underline",
    "Underline unwrapped to its text",
    (_, content) => new Underline({ content }),
  ),
  Strikeout: wrapper(
    "inline.strikeout",
    "Strikeout unwrapped to its text",
    (_, content) => new Strikeout({ content }),
  ),
  Superscript: wrapper(
    "inline.superscript",
    "Superscript unwrapped to its text",
    (_, content) => new Superscript({ content }),
  ),
  Subscript: wrapper(
    "inline.subscript",
    "Subscript unwrapped to its text",
    (_, content) => new Subscript({ content }),
  ),
  SmallCaps: wrapper(
    "inline.smallCaps",
    "SmallCaps unwrapped to its text",
    (_, content) => new SmallCaps({ content }),
  ),
  Quoted: (quoted, ctx) => {
    if (ctx.allowed.has("inline.quoted"))
      return [
        new Quoted({
          quoteType: quoted.quoteType,
          content: narrowInlines(quoted.content, inside("inline.quoted", quoted, ctx)),
        }),
      ];
    const content = narrowInlines(quoted.content, ctx);
    ctx.rec.convert("inline.quoted", "Quoted reduced to its text in quotation marks");
    const [open, close] =
      quoted.quoteType === "single" ? ["\u2018", "\u2019"] : ["\u201C", "\u201D"];
    return [new Str({ text: open }), ...content, new Str({ text: close })];
  },
  Span: wrapper(
    "inline.span",
    "Span unwrapped to its content",
    (span, content, ctx) => new Span({ attr: narrowAttr(span.attr, "Span", ctx), content }),
  ),
  Link: wrapper(
    "inline.link",
    "Link reduced to its text",
    (link, content, ctx) =>
      new Link({ attr: narrowAttr(link.attr, "Link", ctx), content, target: link.target }),
  ),
  Image: (image, ctx) => {
    if (ctx.allowed.has("inline.image"))
      return [
        new Image({
          attr: narrowAttr(image.attr, "Image", ctx),
          alt: narrowInlines(image.alt, inside("inline.image", image, ctx)),
          target: image.target,
        }),
      ];
    // the alt text, then the URL in parentheses, so where the image was is kept
    const alt = narrowInlines(image.alt, ctx);
    // (an embedded one's is only an id in the document's media bag)
    const embedded = Option.isSome(resourceIdOf(image.target.url));
    const url =
      image.target.url === "" || embedded ? [] : [new Str({ text: `(${image.target.url})` })];
    ctx.rec.convert(
      "inline.image",
      embedded ? "embedded image reduced to its alt text" : "Image reduced to its alt text and URL",
    );
    return Array.isReadonlyArrayNonEmpty(alt) && Array.isReadonlyArrayNonEmpty(url)
      ? [...alt, ...narrowInlines([new Space({}), ...url], ctx)]
      : [...alt, ...narrowInlines(url, ctx)];
  },
  Code: textual(
    "inline.code",
    "Code reduced to text",
    (code, ctx) => new Code({ attr: narrowAttr(code.attr, "Code", ctx), text: code.text }),
  ),
  Math: textual(
    "inline.math",
    "Math reduced to text",
    (math) => new Math({ mathType: math.mathType, text: math.text }),
  ),
  Cite: (cite, ctx) => {
    if (!ctx.allowed.has("inline.cite")) {
      ctx.rec.convert("inline.cite", "Cite reduced to its text");
      return narrowInlines(cite.content, ctx);
    }
    const within = inside("inline.cite", cite, ctx);
    const citations = cite.citations.map(
      (citation) =>
        new Citation({
          id: citation.id,
          mode: citation.mode,
          prefix: narrowInlines(citation.prefix, within),
          suffix: narrowInlines(citation.suffix, within),
        }),
    );
    return [new Cite({ citations, content: narrowInlines(cite.content, within) })];
  },
  RawInline: (rawInline, ctx) => {
    if (ctx.allowed.has("inline.rawInline"))
      return [new RawInline({ format: rawInline.format, text: rawInline.text })];
    ctx.rec.drop("inline.rawInline", "raw inline content dropped");
    return [];
  },
  Note: (note, ctx) => {
    if (ctx.allowed.has("inline.note"))
      return [new Note({ content: narrowBlocks(note.content, insideNote(note, ctx)) })];
    return Option.match(ctx.notes, {
      onNone: () => noteInPlace(note, ctx),
      onSome: (notes) => noteAtEnd(note, notes, ctx),
    });
  },
};

const narrowInline = (inline: Inline, ctx: Ctx): Inline[] => dispatchTag(INLINE, inline, ctx);

// ---- spreadsheet ----------------------------------------------------------

type CellStyle = SheetCell["style"];

/** A typed cell: kept when the profile has `feature`, else converted to a text cell. */
const typedCell =
  <C extends SheetCell>(
    feature: Feature,
    detail: string,
    keep: (c: C, style: CellStyle, ctx: Ctx) => SheetCell,
    asText: (c: C, style: CellStyle, ctx: Ctx) => SheetCell,
  ) =>
  (value: C, style: CellStyle, ctx: Ctx): SheetCell => {
    if (ctx.allowed.has(feature)) return keep(value, style, ctx);
    ctx.rec.convert(feature, detail);
    return asText(value, style, ctx);
  };

const cellText = (sheetCell: SheetCell, style: CellStyle): SheetCell =>
  new CellText({ value: cellToText(sheetCell), style });

/** The first node of `feature` in `inlines`, depth first. */
const firstOf = (inlines: ReadonlyArray<Inline>, feature: Feature): Option.Option<Inline> =>
  Array.findFirst(inlines, (inline) =>
    TAG_FEATURE[inline._tag] === feature
      ? Option.some(inline)
      : firstOf(childInlines(inline), feature),
  );

/**
 * `runs` (a rich cell's) under the target's `whole` rules: where a rule's
 * feature covers only part of them, they are narrowed as if the profile
 * lacked it (each such node unwrapped, a `converted` loss with the rule's
 * reason), and a `Link` is then put back around all of them, keeping the
 * first link's target and attributes. A feature other than a link has no
 * target to keep, so it stays unwrapped.
 */
const keepWhole = (runs: ReadonlyArray<Inline>, ctx: Ctx): ReadonlyArray<Inline> =>
  ctx.whole
    .filter((rule) => rule.within === "cell.richText" && ctx.allowed.has(rule.feature))
    .reduce((acc, rule) => {
      if (!breaksWhole(acc, rule)) return acc;
      const first = firstOf(acc, rule.feature);
      const content = narrowInlines(acc, {
        ...ctx,
        allowed: new Set([...ctx.allowed].filter((feature) => feature !== rule.feature)),
        rec: ctx.rec.within(
          new Map([[rule.feature, `${rule.reason}; widened over the whole cell`]]),
        ),
      });
      return Option.match(
        Option.filter(first, (inline): inline is Link => Predicate.isTagged(inline, "Link")),
        {
          onNone: () => content,
          onSome: ({ attr, target }) => [new Link({ attr, target, content })],
        },
      );
    }, runs);

/** The cell a formula's result is on its own. */
const resultCell = (result: FormulaResult, style: CellStyle): SheetCell =>
  Match.value(result).pipe(
    Match.when(Match.number, (value) => new CellNumber({ value, style })),
    Match.when(Match.boolean, (value) => new CellBoolean({ value, style })),
    Match.when(Match.string, (value) => new CellText({ value, style })),
    Match.orElse(({ value }) => new CellError({ value, style })),
  );

const CELL: TagHandlers<SheetCell, [CellStyle, Ctx], SheetCell> = {
  CellText: (current, style) => new CellText({ value: current.value, style }),
  CellBlank: (_, style) => new CellBlank({ style }),
  CellNumber: typedCell<CellNumber>(
    "cell.number",
    "number cell converted to text",
    (cellNumber, style) => new CellNumber({ value: cellNumber.value, style }),
    cellText,
  ),
  CellBoolean: typedCell<CellBoolean>(
    "cell.boolean",
    "boolean cell converted to text",
    (cellBoolean, style) => new CellBoolean({ value: cellBoolean.value, style }),
    cellText,
  ),
  CellDate: typedCell<CellDate>(
    "cell.date",
    "date cell converted to ISO text",
    (cellDate, style) => new CellDate({ value: cellDate.value, style }),
    cellText,
  ),
  CellError: typedCell(
    "cell.error",
    "error cell converted to text",
    (error, style) => new CellError({ value: error.value, style }),
    (error, style) => new CellText({ value: error.value, style }),
  ),
  CellFormula: typedCell(
    "cell.formula",
    "formula cell converted to its cached result",
    (cellFormula, style) =>
      new CellFormula({ formula: cellFormula.formula, result: cellFormula.result, style }),
    (cellFormula, style, ctx) =>
      narrowCell(
        resultCell(
          Option.getOrElse(cellFormula.result, () => ""),
          style,
        ),
        ctx,
      ),
  ),
  CellRichText: typedCell(
    "cell.richText",
    "rich-text cell flattened to text",
    (cellRichText, style, ctx) =>
      new CellRichText({ runs: keepWhole(narrowInlines(cellRichText.runs, ctx), ctx), style }),
    (cellRichText, style) => new CellText({ value: inlinesToText(cellRichText.runs), style }),
  ),
};

/**
 * Whether narrowing keeps a cell exactly as it is: its style stays (it has
 * none, or the profile allows styles) and its type does (a rich-text cell's
 * runs are narrowed too, so it is always rebuilt). Nodes are immutable, so
 * such a cell is returned itself rather than rebuilt.
 */
const keepsCell = (sheetCell: SheetCell, ctx: Ctx): boolean => {
  const has = (feature: Feature) => ctx.allowed.has(feature);
  if (Option.isSome(sheetCell.style) && !has("cell.style")) return false;
  return (
    Predicate.isTagged(sheetCell, "CellText") ||
    Predicate.isTagged(sheetCell, "CellBlank") ||
    (Predicate.isTagged(sheetCell, "CellNumber") && has("cell.number")) ||
    (Predicate.isTagged(sheetCell, "CellBoolean") && has("cell.boolean")) ||
    (Predicate.isTagged(sheetCell, "CellDate") && has("cell.date")) ||
    (Predicate.isTagged(sheetCell, "CellError") && has("cell.error")) ||
    (Predicate.isTagged(sheetCell, "CellFormula") && has("cell.formula"))
  );
};

const narrowCell = (sheetCell: SheetCell, ctx: Ctx): SheetCell => {
  if (keepsCell(sheetCell, ctx)) return sheetCell;
  let style = sheetCell.style;
  if (Option.isSome(style) && !ctx.allowed.has("cell.style")) {
    ctx.rec.drop("cell.style", "cell styling dropped");
    style = Option.none();
  }
  return dispatchTag(CELL, sheetCell, style, ctx);
};

/**
 * A row position narrowed: a gap as it is, a node narrowed, and a plain cell
 * narrowed as the node it stands for, kept plain when that node is kept.
 */
const narrowPosition = (position: RowCell, ctx: Ctx, col: number, row: number): RowCell => {
  const node = cellNode(position);
  if (node === undefined || keepsCell(node, ctx)) return position;
  // the cell's address only for a cell that is narrowed: the rest cost nothing
  const narrowed = narrowCell(node, at(ctx, cellAddress(col, row)));
  return narrowed === node ? position : narrowed;
};

/** Whether a worksheet row is a `SheetRow` marked hidden. */
const isHiddenRow = (result: WorksheetRow): boolean => !isPlainRow(result) && isSet(result.hidden);

/**
 * A row with its cells narrowed, and shown when `show` (the target has no
 * `sheet.hidden`): the row itself when nothing changes, and a plain row stays
 * a plain row.
 */
const narrowRow = (result: WorksheetRow, row: number, ctx: Ctx, show: boolean): WorksheetRow => {
  const old = rowCellsOf(result);
  const cells = old.map((current, col) => narrowPosition(current, ctx, col, row));
  const unhide = show && isHiddenRow(result);
  if (!unhide && cells.every((cell, index) => cell === old[index])) return result;
  return isPlainRow(result)
    ? cells
    : new SheetRow({
        index: result.index,
        cells,
        height: result.height,
        hidden: unhide ? Option.none() : result.hidden,
      });
};

/**
 * A worksheet's columns narrowed: none without `sheet.columns`, and without
 * their styles (no `cell.style`) or their hidden marks (no `sheet.hidden`),
 * each loss reported once.
 */
const narrowColumns = (
  columns: ReadonlyArray<SheetColumn>,
  ctx: Ctx,
): ReadonlyArray<SheetColumn> => {
  if (Array.isReadonlyArrayEmpty(columns)) return columns;
  if (!ctx.allowed.has("sheet.columns")) {
    ctx.rec.drop("sheet.columns", "column metadata dropped");
    return [];
  }
  const unstyle =
    !ctx.allowed.has("cell.style") && columns.some((column) => Option.isSome(column.style));
  const unhide = !ctx.allowed.has("sheet.hidden") && columns.some((column) => isSet(column.hidden));
  if (unstyle) ctx.rec.drop("cell.style", "column styling dropped");
  if (unhide) ctx.rec.drop("sheet.hidden", "hidden columns shown");
  if (!unstyle && !unhide) return columns;
  return columns.map((column) =>
    (unstyle && Option.isSome(column.style)) || (unhide && isSet(column.hidden))
      ? new SheetColumn({
          width: column.width,
          style: unstyle ? Option.none() : column.style,
          hidden: unhide ? Option.none() : column.hidden,
        })
      : column,
  );
};

// ---- comments -------------------------------------------------------

/** "Author: text" for a reply's paragraph (just the text when the reply has no author). */
const replyText = (reply: Comment): string => {
  const text = blocksToText(reply.content);
  return Option.match(reply.author, {
    onNone: () => text,
    onSome: (author) => `${author}: ${text}`,
  });
};

/** A comment's replies, replies of replies after them, in thread order (depth first). */
const flattenReplies = (comment: Comment): ReadonlyArray<Comment> =>
  comment.replies.flatMap((reply) => [reply, ...flattenReplies(reply)]);

/**
 * A comment with its thread folded into it: each reply (and the replies to
 * those) a paragraph "Author: text" after its body, and no resolved mark,
 * for a target that has comments but not threads. A comment that is no thread
 * is returned as it is.
 */
const foldThread = (comment: Comment, ctx: Ctx): Comment => {
  if (!isThreadComment(comment)) return comment;
  const replies = flattenReplies(comment);
  ctx.rec.convert(
    "review.threads",
    Array.isReadonlyArrayEmpty(replies)
      ? "resolved mark dropped"
      : `${replies.length} repl${replies.length === 1 ? "y" : "ies"} folded into the comment${Option.isNone(comment.resolved) ? "" : ", resolved mark dropped"}`,
  );
  return new Comment({
    author: comment.author,
    initials: comment.initials,
    date: comment.date,
    content: [
      ...comment.content,
      ...replies.map((reply) => new Para({ content: [new Str({ text: replyText(reply) })] })),
    ],
    replies: [],
  });
};

/**
 * A comment kept by a target with comments: its thread folded unless the
 * target has threads, its body narrowed as blocks inside a comment (the
 * features a profile allows only there are allowed again), and its replies
 * narrowed likewise.
 */
const narrowComment = (comment: Comment, ctx: Ctx, reply = false): Comment => {
  const folded = ctx.allowed.has("review.threads") ? comment : foldThread(comment, ctx);
  // a comment of a thread (the root, or a reply) is also inside `review.threads`,
  // where a profile may keep less than in a note (XLSX: plain text only)
  const inComment = inside("review.comments", folded, ctx);
  const within =
    ctx.allowed.has("review.threads") && (reply || isThreadComment(folded))
      ? inside("review.threads", folded, inComment)
      : inComment;
  return new Comment({
    author: folded.author,
    initials: folded.initials,
    date: folded.date,
    resolved: folded.resolved,
    content: narrowBlocks(folded.content, at(within, "content")),
    replies: folded.replies.map((answer, index) =>
      narrowComment(answer, at(at(ctx, "replies"), index), true),
    ),
  });
};

/**
 * A worksheet's comments narrowed: without `review.comments` each is dropped,
 * reported at its cell's address; with it, each is kept, narrowed, and the
 * list is the sheet's own when nothing changed.
 */
const narrowComments = (
  comments: ReadonlyArray<CellComment>,
  ctx: Ctx,
): ReadonlyArray<CellComment> => {
  if (!ctx.allowed.has("review.comments")) {
    comments.forEach((comment) => {
      at(ctx, cellAddress(comment.col, comment.row)).rec.drop("review.comments", "comment dropped");
    });
    return [];
  }
  return comments.map((cellComment) => {
    const comment = narrowComment(
      cellComment.comment,
      at(ctx, cellAddress(cellComment.col, cellComment.row)),
    );
    return new CellComment({ row: cellComment.row, col: cellComment.col, comment });
  });
};

const narrowWorksheet = (worksheet: Worksheet, ctx: Ctx): Worksheet => {
  const has = (feature: Feature) => ctx.allowed.has(feature);
  let merges = worksheet.merges;
  if (Array.isReadonlyArrayNonEmpty(merges) && !has("sheet.merges")) {
    ctx.rec.drop("sheet.merges", "merged ranges dropped");
    merges = [];
  }
  const show = !has("sheet.hidden");
  let visibility = worksheet.visibility;
  if (Option.isSome(visibility) && show) {
    ctx.rec.drop("sheet.hidden", `hidden worksheet "${worksheet.name}" shown`);
    visibility = Option.none();
  }
  const columns = narrowColumns(worksheet.columns, ctx);
  if (show && worksheet.rows.some(isHiddenRow)) ctx.rec.drop("sheet.hidden", "hidden rows shown");
  const indexes = rowIndexes(worksheet);
  const rows = worksheet.rows.map((row, index) =>
    narrowRow(row, indexes[index] ?? index, ctx, show),
  );
  const comments = Option.map(worksheet.comments, (cs) => narrowComments(cs, ctx));
  // nothing narrowed: the worksheet itself (nodes are immutable)
  if (
    Option.isNone(worksheet.attr) &&
    visibility === worksheet.visibility &&
    columns === worksheet.columns &&
    merges === worksheet.merges &&
    Option.isNone(worksheet.comments) &&
    rows.every((row, index) => row === worksheet.rows[index])
  )
    return worksheet;
  return new Worksheet({
    attr: narrowAttr(worksheet.attr, "Worksheet", ctx),
    name: worksheet.name,
    columns,
    rows,
    merges,
    visibility,
    comments: Option.filter(comments, Array.isReadonlyArrayNonEmpty),
  });
};

/**
 * A worksheet's comments as the notes a prose table keeps them in: for
 * each commented cell of `grid`, a `Note` after the cell's text holding the
 * comments' blocks, each reply a paragraph "Author: text", keyed by
 * `"row,col"`. Each comment is reported `converted`; one on a cell outside the
 * grid (a blank cell past the rows the sheet holds, or one a merged cell covers) has no table cell and is
 * reported `dropped`.
 */
const noteComments = (
  worksheet: Worksheet,
  grid: ReadonlyArray<ReadonlyArray<SheetCell>>,
  covered: ReadonlySet<string>,
  ctx: Ctx,
): Readonly<Record<string, ReadonlyArray<readonly [key: string, note: Note]>>> =>
  Array.groupBy(
    Option.getOrElse(worksheet.comments, () => []).flatMap((cellComment) => {
      const here = at(ctx, cellAddress(cellComment.col, cellComment.row));
      if (
        grid[cellComment.row]?.[cellComment.col] === undefined ||
        covered.has(`${cellComment.row},${cellComment.col}`)
      ) {
        here.rec.drop("review.comments", "comment on a cell outside the table dropped");
        return [];
      }
      const replies = flattenReplies(cellComment.comment).map(
        (reply) => new Para({ content: [new Str({ text: replyText(reply) })] }),
      );
      here.rec.convert("review.comments", "comment converted to a note in the table cell");
      return [
        [
          `${cellComment.row},${cellComment.col}`,
          new Note({ content: [...cellComment.comment.content, ...replies] }),
        ] as const,
      ];
    }),
    ([key]) => key,
  );

/** The marks a cell's font is as an inline's. */
const FONT_MARKS = {
  bold: Strong,
  italic: Emph,
  underline: Underline,
  strike: Strikeout,
} as const;

/** What a worksheet's cell has as a prose table's: marks and an alignment, and the rest as a style. */
const cellLook = (sheetCell: SheetCell, text: Inline) => {
  const look = Option.getOrElse(sheetCell.style, () => Style.make({}));
  const font = Option.getOrElse(look.font, () => FontProps.make({}));
  const { family, size, color } = font;
  const align = Option.flatMap(look.align, (left) =>
    left === "justify" ? Option.none() : Option.some(left),
  );
  const rest = {
    font: Record.some<string, Option.Option<unknown>>({ family, size, color }, Option.isSome)
      ? Option.some(FontProps.make({ family, size, color }))
      : Option.none(),
    background: look.background,
    align: Option.filter(look.align, (left) => left === "justify"),
    verticalAlign: look.verticalAlign,
    // a prose cell's text wraps unless it says otherwise
    wrap: Option.filter(look.wrap, (wrap) => !wrap),
    borders: look.borders,
  };
  return {
    text: Record.toEntries(FONT_MARKS).reduce<Inline>(
      (content, [mark, Mark]) => (isSet(font[mark]) ? new Mark({ content: [content] }) : content),
      text,
    ),
    align,
    attr: Record.some<string, Option.Option<unknown>>(rest, Option.isSome)
      ? Option.some(Attributes.make({ style: Option.some(Style.make(rest)) }))
      : Option.none(),
  };
};

/** A worksheet's merged ranges on `grid`: how far each one's first cell spans, and the positions it covers. */
interface Merged {
  readonly spans: ReadonlyMap<string, readonly [rowSpan: number, colSpan: number]>;
  readonly covered: ReadonlySet<string>;
}

/** The merged ranges within `grid`, which leaves out one that overlaps another before it. */
const mergedCells = (
  worksheet: Worksheet,
  grid: ReadonlyArray<ReadonlyArray<SheetCell>>,
): Merged => {
  const spans = new Map<string, readonly [number, number]>();
  const covered = new Set<string>();
  worksheet.merges.forEach(({ fromRow, fromCol, toRow, toCol }) => {
    const width = grid[fromRow]?.length ?? 0;
    const rows = Number.min(toRow + 1, grid.length) - fromRow;
    const cols = Number.min(toCol + 1, width) - fromCol;
    if (rows < 1 || cols < 1 || rows * cols < 2) return;
    const keys = Array.makeBy(rows, (index) =>
      Array.makeBy(cols, (code) => `${fromRow + index},${fromCol + code}`),
    ).flat();
    if (keys.some((key) => covered.has(key) || spans.has(key))) return;
    keys.slice(1).forEach((key) => covered.add(key));
    spans.set(`${fromRow},${fromCol}`, [rows, cols]);
  });
  return { spans, covered };
};

const worksheetToTable = (worksheet: Worksheet, ctx: Ctx): Block[] => {
  // A prose table has no column positions, so it takes the dense view; a
  // sheet whose grid is over budget (one cell far out is billions of blanks)
  // is dropped and reported rather than laid out.
  const grid = denseRows(worksheet);
  if (Result.isFailure(grid)) {
    ctx.rec.drop(
      "sheet.worksheet",
      `worksheet "${worksheet.name}" dropped: ${grid.failure.message}, too large to lay out as a prose table`,
    );
    return [];
  }
  const { spans, covered } = mergedCells(worksheet, grid.success);
  const noted = noteComments(worksheet, grid.success, covered, ctx);
  const tableCell = (sheetCell: SheetCell, row: number, col: number): ReadonlyArray<TableCell> => {
    const key = `${row},${col}`;
    if (covered.has(key)) {
      if (!Predicate.isTagged(sheetCell, "CellBlank"))
        at(ctx, cellAddress(col, row)).rec.drop(
          TAG_FEATURE[sheetCell._tag],
          "covered by a merged cell",
        );
      return [];
    }
    const { text, align, attr } = cellLook(sheetCell, new Str({ text: cellToText(sheetCell) }));
    const span = (axis: 0 | 1) =>
      Option.fromUndefinedOr(spans.get(key)?.[axis]).pipe(Option.filter((count) => count > 1));
    return [
      new TableCell({
        attr,
        align,
        rowSpan: span(0),
        colSpan: span(1),
        content: [new Plain({ content: [text, ...(noted[key] ?? []).map(([, note]) => note)] })],
      }),
    ];
  };
  const rows = grid.success.map(
    (row, index) =>
      new TableRow({ cells: row.flatMap((sheetCell, col) => tableCell(sheetCell, index, col)) }),
  );
  ctx.rec.convert("sheet.worksheet", `worksheet "${worksheet.name}" converted to a prose table`);
  // Re-narrow: the produced Table carries the worksheet's attr and Plain/Str
  // cells, which must themselves be checked against the target profile.
  return narrowBlocks(
    [new Table({ attr: worksheet.attr, colSpecs: [], head: [], body: rows, foot: [] })],
    ctx,
  );
};

/** A prose cell's style as a worksheet's: its own, with its alignment or its column's. */
const sheetStyle = (cell: TableCell, column: Option.Option<ColSpec>): SheetCell["style"] => {
  const own = Option.flatMap(cell.attr, (attr) => attr.style);
  const align = cell.align.pipe(
    Option.orElse(() => Option.flatMap(own, (style) => style.align)),
    Option.orElse(() => Option.flatMap(column, (spec) => spec.align)),
    Option.filter((left) => left !== "default"),
  );
  return Option.isNone(own) && Option.isNone(align)
    ? Option.none()
    : Option.some(Style.make({ ...Option.getOrElse(own, () => Style.make({})), align }));
};

const tableToWorksheet = (table: Table, ctx: Ctx): Block[] => {
  const grid = tableGrid(table);
  // a merged cell's text is in its first position, the others it covers being gaps
  const rows = grid.map((placed, index) => {
    const cells: Array<RowCell> = [];
    placed.forEach(({ cell, column }) => {
      cells[column] = new CellText({
        value: blocksToText(cell.content),
        style: sheetStyle(cell, Option.fromUndefinedOr(table.colSpecs[column])),
      });
    });
    return sheetRow(index, globalThis.Array.from(cells));
  });
  const merges = grid.flatMap((placed, fromRow) =>
    placed
      .filter(({ rowSpan, colSpan }) => rowSpan > 1 || colSpan > 1)
      .map(
        ({ column: fromCol, rowSpan, colSpan }) =>
          new MergeRange({
            fromRow,
            fromCol,
            toRow: fromRow + rowSpan - 1,
            toCol: fromCol + colSpan - 1,
          }),
      ),
  );
  ctx.rec.convert("block.table", "prose table converted to a worksheet");
  if (Option.isSome(table.caption))
    ctx.rec.at("caption").drop("block.table", "table caption dropped");
  // Re-narrow: the produced Worksheet carries the table's attr and CellText
  // cells, which must themselves be checked against the target profile.
  return narrowBlocks(
    [new Worksheet({ attr: table.attr, name: "Sheet1", columns: [], rows, merges })],
    ctx,
  );
};

// ---- presentation ---------------------------------------------------------

/** A shape: kept (rebuilt) when the profile has `feature`, else dropped. */
const shape =
  <S extends Shape>(feature: Feature, detail: string, rebuild: (s: S, ctx: Ctx) => Shape) =>
  (value: S, ctx: Ctx): Shape[] => {
    const allowed = ctx.allowed.has(feature);
    const broken = allowed ? brokenFieldRule(feature, value, ctx) : Option.none();
    if (allowed && Option.isNone(broken)) return [rebuild(value, inside(feature, value, ctx))];
    const here = Option.match(broken, { onNone: () => ctx, onSome: (rule) => breaking(rule, ctx) });
    here.rec.drop(feature, detail);
    return [];
  };

/** A shape's place, dropped where the profile has none. */
const narrowGeometry = (geometry: Shape["geometry"], ctx: Ctx): Shape["geometry"] => {
  if (Option.isNone(geometry) || ctx.allowed.has("shape.geometry")) return geometry;
  at(ctx, "geometry").rec.drop("shape.geometry", "shape position and size dropped");
  return Option.none();
};

const SHAPE: TagHandlers<Shape, [Ctx], Shape[]> = {
  TextBox: shape(
    "shape.textBox",
    "text box dropped",
    (textBox, ctx) =>
      new TextBox({
        attr: narrowAttr(textBox.attr, "TextBox", ctx),
        geometry: narrowGeometry(textBox.geometry, ctx),
        content: narrowBlocks(textBox.content, ctx),
      }),
  ),
  Picture: shape(
    "shape.picture",
    "picture dropped",
    (picture, ctx) =>
      new Picture({
        attr: narrowAttr(picture.attr, "Picture", ctx),
        geometry: narrowGeometry(picture.geometry, ctx),
        src: picture.src,
        alt: picture.alt,
      }),
  ),
  TableShape: shape(
    "shape.table",
    "table shape dropped",
    (tableShape, ctx) =>
      new TableShape({
        attr: narrowAttr(tableShape.attr, "TableShape", ctx),
        geometry: narrowGeometry(tableShape.geometry, ctx),
        table: narrowTable(tableShape.table, ctx),
      }),
  ),
  Placeholder: shape(
    "shape.placeholder",
    "placeholder dropped",
    (placeholder, ctx) =>
      new Placeholder({
        attr: narrowAttr(placeholder.attr, "Placeholder", ctx),
        geometry: narrowGeometry(placeholder.geometry, ctx),
        placeholderType: placeholder.placeholderType,
        idx: placeholder.idx,
        content: narrowBlocks(placeholder.content, ctx),
      }),
  ),
};

const narrowShape = (state: Shape, ctx: Ctx): Shape[] => dispatchTag(SHAPE, state, ctx);

/** Whether a hidden slide is shown, as the target has none (`deck.hidden`). */
const showSlide = ({ hidden }: Slide, ctx: Ctx): boolean => {
  const shown = isSet(hidden) && !ctx.allowed.has("deck.hidden");
  if (shown) ctx.rec.drop("deck.hidden", "hidden slide shown");
  return shown;
};

/** Whether a slide's section is left out, as the target has none (`deck.section`). */
const leaveSection = ({ section }: Slide, ctx: Ctx): boolean => {
  const left = Option.isSome(section) && !ctx.allowed.has("deck.section");
  if (left) at(ctx, "section").rec.drop("deck.section", "slide's section name dropped");
  return left;
};

const narrowSlideShow = (slideShow: SlideShow, ctx: Ctx): SlideShow => {
  const slides = slideShow.slides.map((sl, index) => {
    const here = at(ctx, index);
    let notes = sl.notes;
    if (Option.isSome(notes) && !here.allowed.has("deck.notes")) {
      at(here, "notes").rec.drop("deck.notes", "speaker notes dropped");
      notes = Option.none();
    }
    let layout = sl.layout;
    if (Option.isSome(layout) && !here.allowed.has("deck.layout")) {
      at(here, "layout").rec.drop("deck.layout", "slide layout name dropped");
      layout = Option.none();
    }
    return new Slide({
      attr: narrowAttr(sl.attr, "Slide", here),
      layout,
      hidden: showSlide(sl, here) ? Option.none() : sl.hidden,
      section: leaveSection(sl, here) ? Option.none() : sl.section,
      shapes: sl.shapes.flatMap((sh, position) => narrowShape(sh, at(here, position))),
      notes: Option.map(notes, (bs) => narrowBlocks(bs, at(here, "notes"))),
    });
  });
  return new SlideShow({
    attr: narrowAttr(slideShow.attr, "SlideShow", ctx),
    size: slideShow.size,
    slides,
  });
};

// ---- prose table ----------------------------------------------------------

const narrowTableRow = (tableRow: TableRow, ctx: Ctx): TableRow =>
  new TableRow({
    cells: tableRow.cells.map((cell, index) => narrowTableCell(cell, at(ctx, index))),
  });

const narrowTableCell = (tableCell: TableCell, ctx: Ctx): TableCell =>
  new TableCell({
    attr: narrowAttr(tableCell.attr, "TableCell", ctx),
    align: tableCell.align,
    rowSpan: tableCell.rowSpan,
    colSpan: tableCell.colSpan,
    content: narrowBlocks(tableCell.content, ctx),
  });

const narrowTable = (table: Table, ctx: Ctx): Table =>
  new Table({
    attr: narrowAttr(table.attr, "Table", ctx),
    caption: Option.map(table.caption, (inlines) => narrowInlines(inlines, at(ctx, "caption"))),
    colSpecs: table.colSpecs,
    head: table.head.map((tableRow, index) => narrowTableRow(tableRow, at(at(ctx, "head"), index))),
    body: table.body.map((tableRow, index) => narrowTableRow(tableRow, at(at(ctx, "body"), index))),
    foot: table.foot.map((tableRow, index) => narrowTableRow(tableRow, at(at(ctx, "foot"), index))),
  });

const EVERYTHING_BUT_NOTES: ReadonlySet<Feature> = new Set(
  ALL_FEATURES.filter((feature) => feature !== "inline.note"),
);

/** The context for a table about to become plain text, which has no place for the text of a note. */
const notesOnly = (ctx: Ctx): Ctx => ({
  ...ctx,
  allowed: EVERYTHING_BUT_NOTES,
  rules: [],
  onlyWithin: [],
  fieldValues: [],
});

// ---- blocks ---------------------------------------------------------------

const blockFeature = (tag: Block["_tag"]): Feature => TAG_FEATURE[tag];

const narrowBlocks = (blocks: ReadonlyArray<Block>, ctx: Ctx): Block[] =>
  blocks.flatMap((block, index) => narrowBlock(block, at(ctx, index)));

/** A slide's picture as an image of prose. */
const pictureImage = ({ attr, alt, src }: Picture): Image =>
  new Image({
    attr,
    alt: Option.toArray(alt).map((text) => new Str({ text })),
    target: { url: src },
  });

/** A slide shape's block content, for flattening a deck into prose. */
const shapeBlocks = (sh: Shape): ReadonlyArray<Block> =>
  Predicate.isTagged(sh, "TextBox") || Predicate.isTagged(sh, "Placeholder")
    ? sh.content
    : Predicate.isTagged(sh, "TableShape")
      ? [sh.table]
      : [new Para({ content: [pictureImage(sh)] })];

/** Rewrite a block the profile lacks (`feature`) as blocks it may have, re-narrowed. */
const FALLBACK: TagHandlers<Block, [Feature, Ctx], Block[]> = {
  Header: (header, feature, ctx) => {
    const inner = narrowInlines(header.content, ctx);
    ctx.rec.convert(feature, "heading converted to a paragraph");
    // (not bold within bold: a heading's text may be all strong)
    const isBold = inner.length === 1 && Array.every(inner, Predicate.isTagged("Strong"));
    const content =
      ctx.allowed.has("inline.strong") && Array.isReadonlyArrayNonEmpty(inner) && !isBold
        ? [new Strong({ content: inner })]
        : inner;
    return narrowBlock(new Para({ content }), ctx);
  },
  BlockQuote: (blockQuote, feature, ctx) => {
    ctx.rec.convert(feature, `${blockQuote._tag} unwrapped to its contents`);
    return narrowBlocks(blockQuote.content, ctx);
  },
  Div: (div, feature, ctx) => {
    ctx.rec.convert(feature, `${div._tag} unwrapped to its contents`);
    return narrowBlocks(div.content, ctx);
  },
  Figure: (figure, feature, ctx) => {
    ctx.rec.convert(feature, "figure unwrapped to caption + contents");
    return narrowBlocks([...figure.caption, ...figure.content], ctx);
  },
  OrderedList: (orderedList, feature, ctx) => {
    ctx.rec.convert(feature, "list flattened to its item blocks");
    return narrowBlocks(orderedList.items.flat(), ctx);
  },
  BulletList: (bulletList, feature, ctx) => {
    ctx.rec.convert(feature, "list flattened to its item blocks");
    return narrowBlocks(bulletList.items.flat(), ctx);
  },
  DefinitionList: (definitionList, feature, ctx) => {
    ctx.rec.convert(feature, "definition list flattened");
    return narrowBlocks(
      definitionList.items.flatMap((it) => [
        new Para({ content: it.term }),
        ...it.definitions.flat(),
      ]),
      ctx,
    );
  },
  LineBlock: (lineBlock, feature, ctx) => {
    ctx.rec.convert(feature, "line block converted to a paragraph");
    return narrowBlock(
      new Para({
        content: lineBlock.lines.flatMap((line, index) =>
          index === 0 ? line : [new LineBreak({}), ...line],
        ),
      }),
      ctx,
    );
  },
  CodeBlock: (codeBlock, feature, ctx) => {
    ctx.rec.convert(feature, `${codeBlock._tag} converted to a paragraph`);
    return narrowBlock(new Para({ content: textLines(codeBlock.text) }), ctx);
  },
  RawBlock: (rawBlock, feature, ctx) => {
    ctx.rec.convert(feature, `${rawBlock._tag} converted to a paragraph`);
    return narrowBlock(new Para({ content: textLines(rawBlock.text) }), ctx);
  },
  Table: (original, feature, ctx) => {
    const table = narrowTable(original, notesOnly(ctx));
    if (ctx.allowed.has("sheet.worksheet")) return tableToWorksheet(table, ctx);
    const rows = tableText(table);
    ctx.rec.convert(
      feature,
      `table converted to ${rows.length} paragraph(s), one per row, cells tab-separated`,
    );
    const caption = Option.toArray(table.caption).map((content) => new Para({ content }));
    return [...narrowBlocks(caption, at(ctx, "caption")), ...rowParagraphs(rows, ctx)];
  },
  Worksheet: (worksheet, feature, ctx) => {
    if (ctx.allowed.has("block.table")) return worksheetToTable(worksheet, ctx);
    const grid = denseRows(worksheet);
    if (Result.isFailure(grid)) {
      ctx.rec.drop(
        feature,
        `worksheet "${worksheet.name}" dropped: ${grid.failure.message}, too large to lay out as paragraphs`,
      );
      return [];
    }
    const rows = grid.success.map((row) => row.map(cellToText));
    Option.getOrElse(worksheet.comments, () => []).forEach((cellComment) => {
      at(ctx, cellAddress(cellComment.col, cellComment.row)).rec.drop(
        "review.comments",
        "comment dropped: the worksheet became paragraphs",
      );
    });
    ctx.rec.convert(
      feature,
      `worksheet "${worksheet.name}" converted to ${rows.length} paragraph(s), one per row, cells tab-separated`,
    );
    return rowParagraphs(rows, ctx);
  },
  SlideShow: (slideShow, feature, ctx) => {
    ctx.rec.convert(feature, "slides flattened to their block content");
    slideShow.slides.forEach((slide, index) => {
      showSlide(slide, at(ctx, index));
      leaveSection(slide, at(ctx, index));
    });
    return narrowBlocks(
      slideShow.slides.flatMap((slide) => [
        ...slide.shapes.flatMap(shapeBlocks),
        ...Option.getOrElse(slide.notes, () => []),
      ]),
      ctx,
    );
  },
  Para: (para, feature, ctx) => {
    ctx.rec.drop(feature, `${para._tag} dropped`);
    return [];
  },
  Plain: (plain, feature, ctx) => {
    ctx.rec.drop(feature, `${plain._tag} dropped`);
    return [];
  },
  HorizontalRule: (_, feature, ctx) => {
    ctx.rec.convert(feature, "horizontal rule converted to a *** paragraph");
    return narrowBlock(new Para({ content: [new Str({ text: "***" })] }), ctx);
  },
};

/**
 * A grid's rows as paragraphs, for a target with neither tables nor
 * worksheets: one per row, its cells' text joined by tabs, so the data stays
 * readable (and splittable) instead of being dropped. Re-narrowed, so a target
 * without paragraphs gets what it has.
 */
const rowParagraphs = (rows: ReadonlyArray<ReadonlyArray<string>>, ctx: Ctx): Block[] =>
  rows.flatMap((cells, index) =>
    narrowBlock(new Para({ content: [new Str({ text: cells.join("\t") })] }), at(ctx, index)),
  );

/** The context for a sheet or a deck, whose notes don't go below it. */
const notesInPlace = (ctx: Ctx): Ctx => ({ ...ctx, notes: Option.none() });

/** Narrow the contents of a block the profile has. */
const KEEP: TagHandlers<Block, [Ctx], Block[]> = {
  Plain: (plain, ctx) => [new Plain({ content: narrowInlines(plain.content, ctx) })],
  Para: (para, ctx) => [new Para({ content: narrowInlines(para.content, ctx) })],
  Header: (header, ctx) => [
    new Header({
      level: header.level,
      attr: narrowAttr(header.attr, "Header", ctx),
      content: narrowInlines(header.content, ctx),
    }),
  ],
  BlockQuote: (blockQuote, ctx) => [
    new BlockQuote({ content: narrowBlocks(blockQuote.content, ctx) }),
  ],
  Div: (div, ctx) => [
    new Div({ attr: narrowAttr(div.attr, "Div", ctx), content: narrowBlocks(div.content, ctx) }),
  ],
  Figure: (figure, ctx) => [
    new Figure({
      attr: narrowAttr(figure.attr, "Figure", ctx),
      caption: narrowBlocks(figure.caption, ctx),
      content: narrowBlocks(figure.content, ctx),
    }),
  ],
  OrderedList: (orderedList, ctx) => [
    new OrderedList({
      attr: narrowAttr(orderedList.attr, "OrderedList", ctx),
      start: orderedList.start,
      numberStyle: orderedList.numberStyle,
      numberDelim: orderedList.numberDelim,
      items: orderedList.items.map((it, index) => narrowBlocks(it, at(ctx, index))),
    }),
  ],
  BulletList: (bulletList, ctx) => [
    new BulletList({
      attr: narrowAttr(bulletList.attr, "BulletList", ctx),
      items: bulletList.items.map((it, index) => narrowBlocks(it, at(ctx, index))),
    }),
  ],
  Table: (table, ctx) => [narrowTable(table, ctx)],
  Worksheet: (worksheet, ctx) => [narrowWorksheet(worksheet, notesInPlace(ctx))],
  SlideShow: (slideShow, ctx) => [narrowSlideShow(slideShow, notesInPlace(ctx))],
  DefinitionList: (definitionList, ctx) => [
    new DefinitionList({
      attr: narrowAttr(definitionList.attr, "DefinitionList", ctx),
      items: definitionList.items.map(
        (item, index) =>
          new DefinitionItem({
            term: narrowInlines(item.term, at(at(ctx, index), "term")),
            definitions: item.definitions.map((definition, innerIndex) =>
              narrowBlocks(definition, at(at(ctx, index), innerIndex)),
            ),
          }),
      ),
    }),
  ],
  LineBlock: (lineBlock, ctx) => [
    new LineBlock({
      lines: lineBlock.lines.map((line, index) => narrowInlines(line, at(ctx, index))),
    }),
  ],
  CodeBlock: (codeBlock, ctx) => [
    new CodeBlock({
      attr: narrowAttr(codeBlock.attr, "CodeBlock", ctx),
      text: codeBlock.text,
      language: codeBlock.language,
    }),
  ],
  // no inline content or attributes to narrow
  RawBlock: (rawBlock) => [rawBlock],
  HorizontalRule: (horizontalRule) => [horizontalRule],
};

const narrowBlock = (block: Block, ctx: Ctx): Block[] => {
  const feature = blockFeature(block._tag);
  if (!ctx.allowed.has(feature)) return dispatchTag(FALLBACK, block, feature, ctx);
  const broken = brokenFieldRule(feature, block, ctx);
  return Option.match(broken, {
    onNone: () => dispatchTag(KEEP, block, inside(feature, block, ctx)),
    onSome: (rule) => dispatchTag(FALLBACK, block, feature, breaking(rule, ctx)),
  });
};

/**
 * Narrow a document so it conforms to `to`, recording everything that had to be
 * dropped or down-converted.
 */
export const narrow = <To extends Feature>(doc: Document, to: Profile<To>): NarrowResult<To> => {
  // a feature an `onlyWithin` rule admits only inside certain nodes starts
  // out disallowed; `inside` allows it again within such a node
  const confined = to.onlyWithin.filter((onlyWithin) => to.features.has(onlyWithin.feature));
  const allowed = Array.isReadonlyArrayEmpty(confined)
    ? to.features
    : new Set(
        [...to.features].filter(
          (feature) => !confined.some((onlyWithin) => onlyWithin.feature === feature),
        ),
      );
  const reasons = new Map(confined.map((onlyWithin) => [onlyWithin.feature, onlyWithin.reason]));
  const notes: NoteList = [];
  const ctx: Ctx = {
    allowed,
    outside: {
      allowed,
      reasons,
      rules: to.notWithin,
      onlyWithin: to.onlyWithin,
      fieldValues: to.fieldValues,
    },
    rec: new Recorder(undefined, reasons),
    rules: to.notWithin,
    onlyWithin: to.onlyWithin,
    fieldValues: to.fieldValues,
    profile: to.features,
    whole: to.whole,
    // a target with notes lacks them only in some nodes, and a second list would be confusing
    notes:
      !to.features.has("inline.note") && allowed.has("block.para")
        ? Option.some(notes)
        : Option.none(),
  };
  let blocks = [...doc.blocks];

  const worksheets = blocks.filter((block) => Predicate.isTagged(block, "Worksheet"));
  if (worksheets.length > 1 && !ctx.allowed.has("sheet.multiple")) {
    // The target cannot represent multiple worksheets, so "keep" is not
    // honorable here - we must reduce to the first sheet and report the loss.
    let seen = false;
    blocks = blocks.filter((block) => {
      if (!Predicate.isTagged(block, "Worksheet")) return true;
      if (seen) return false;
      seen = true;
      return true;
    });
    ctx.rec.drop("sheet.multiple", `kept first of ${worksheets.length} worksheets`);
  }

  const body = narrowBlocks(blocks, ctx);
  const narrowed = [...body, ...notesSection(notes, ctx)];
  // `narrowBlocks` rebuilt every node through the `ctx.allowed` check, so the
  // tree uses only the target profile's features.
  const document = trustAs<To>(
    new Document({
      meta: doc.meta,
      blocks: narrowed,
      resources: narrowResources(doc, ctx),
      font: narrowFont(doc, ctx),
    }),
  );
  return {
    document,
    loss: lossReport(ctx.rec.entries),
  };
};

/**
 * The media bag the target keeps: `doc`'s when it allows
 * `doc.resources`, otherwise none, each resource reported at the path
 * `["resources", id]`. The `resource:` URLs that referred to them are left as
 * they are, so a caller that wants the files (Pandoc's `--extract-media`)
 * takes `doc.resources` before narrowing.
 */
const narrowResources = (doc: Document, ctx: Ctx): Option.Option<Resources> => {
  const resources = Option.filter(doc.resources, (bag) => !Record.isEmptyRecord(bag));
  if (Option.isNone(resources) || ctx.allowed.has("doc.resources")) return resources;
  const rec = ctx.rec.at("resources");
  Record.toEntries(resources.value).forEach(([id, resource]) =>
    rec
      .at(id)
      .drop(
        "doc.resources",
        `embedded ${resource.mediaType} (${resource.bytes.length} bytes); references to ${resourceUrl(id)} are left dangling`,
      ),
  );
  return Option.none();
};

/** The document's font, where the target allows `doc.font`. */
const narrowFont = (doc: Document, ctx: Ctx): Document["font"] => {
  if (Option.isNone(doc.font) || ctx.allowed.has("doc.font")) return doc.font;
  ctx.rec.drop("doc.font", "the document's default font dropped");
  return Option.none();
};

/** Narrow within an Effect. */
export const narrowEffect = <To extends Feature>(
  doc: Document,
  to: Profile<To>,
): Effect.Effect<NarrowResult<To>> => Effect.sync(() => narrow(doc, to));
