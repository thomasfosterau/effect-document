/**
 * The `Document` top level - metadata plus a sequence of blocks - together with
 * ergonomic constructors and text-collapse utilities.
 */

import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type RowCell,
  Block,
  BulletList,
  CellBlank,
  CellBoolean,
  CellDate,
  CellError,
  CellFormula,
  type FormulaResult,
  CellNumber,
  CellRichText,
  CellText,
  CodeBlock,
  ColSpec,
  Emph,
  Header,
  type Inline,
  Link,
  OrderedList,
  Para,
  Plain,
  type SheetCell,
  Slide,
  SlideShow,
  type Shape,
  Str,
  Strong,
  Table,
  TableCell,
  TableRow,
  TextBox,
  Worksheet,
} from "./ast.ts";
import { type Resource, Resources, addResource, resourceIdOf, resourceUrl } from "./resource.ts";
import { optionOf } from "../io/settings.ts";
import { FontProps, optionField } from "./attributes.ts";
import { rowEntries, sheetRow } from "./sheet.ts";
import {
  trustedBlank,
  trustedBoolean,
  trustedNumber,
  trustedStr,
  trustedText,
  trustedWorksheet,
} from "./trusted.ts";

// ============================================================================
// Document
// ============================================================================

/** Document metadata (title, author, arbitrary key/values). */
export const Meta = Schema.Record(Schema.String, Schema.Unknown);
export type Meta = Schema.Schema.Type<typeof Meta>;

/**
 * A complete document: metadata, a sequence of blocks and, when it embeds
 * any, its media bag (`resources`): the binary resources its nodes
 * refer to by `resource:<id>` URLs. A document without one has
 * none as its `resources`, and a document using one has the `doc.resources` feature.
 * Its `font` (the `doc.font` feature) is what its text is in where a style names
 * nothing else: a style's own font says only what differs from it.
 */
export class Document extends Schema.Class<Document, { readonly brand: unique symbol }>("Document")(
  {
    meta: Meta,
    blocks: Schema.Array(Block),
    resources: optionField(Resources),
    font: optionField(FontProps),
  },
) {}

/** The plain-JSON encoded form of a `Document`. */
export type DocumentEncoded = Schema.Codec.Encoded<typeof Document>;

// ============================================================================
// Constructors - inline
// ============================================================================

/** A `Str`: a run of text. */
export const str = (text: string): Str =>
  // a string is all the schema pass would check, so skip it (readers build a
  // run per span of text)
  Predicate.isString(text) ? trustedStr(text) : new Str({ text });
/** An `Emph` (emphasis, usually italic) around `content`. */
export const emph = (content: ReadonlyArray<Inline>): Emph => new Emph({ content });
/** A `Strong` (strong emphasis, usually bold) around `content`. */
export const strong = (content: ReadonlyArray<Inline>): Strong => new Strong({ content });
/** A `Link` to `url` (with an optional `title`) around `content`. */
export const link = (content: ReadonlyArray<Inline>, url: string, title?: string): Link =>
  new Link({ content, target: { url, title: Option.fromUndefinedOr(title) } });

// ============================================================================
// Constructors - block
// ============================================================================

/** A `Para`: a paragraph of inline content. */
export const para = (content: ReadonlyArray<Inline>): Para => new Para({ content });
/** A `Plain` block: inline content with no paragraph semantics (as in a tight list item). */
export const plain = (content: ReadonlyArray<Inline>): Plain => new Plain({ content });
/** A `Plain` block holding a single `Str` of `text`. */
export const plainText = (text: string): Plain => new Plain({ content: [str(text)] });
/** A `Header` of `level` 1–6 around `content`. */
export const header = (level: number, content: ReadonlyArray<Inline>): Header =>
  new Header({ level, content });
/** A `CodeBlock` of verbatim `text`, optionally tagged with its `language`. */
export const codeBlock = (text: string, language?: string): CodeBlock =>
  new CodeBlock({ text, language: Option.fromUndefinedOr(language) });
/** A `BulletList`; each item is a sequence of blocks. */
export const bulletList = (items: ReadonlyArray<ReadonlyArray<Block>>): BulletList =>
  new BulletList({ items });
/** An `OrderedList` with default numbering; each item is a sequence of blocks. */
export const orderedList = (items: ReadonlyArray<ReadonlyArray<Block>>): OrderedList =>
  new OrderedList({ items });

/** A prose table from header strings and a grid of block-cell content. */
export const table = (options: {
  readonly caption?: Option.Option<ReadonlyArray<Inline>>;
  readonly headers?: Option.Option<ReadonlyArray<string>>;
  readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<Block>>>;
}): Table => {
  const headers = optionOf(options.headers);
  // a fold, not `Math.max(...widths)`: a spread of every row overflows the
  // stack on a large table
  const colCount = options.rows.reduce(
    (total, row) => Math.max(total, row.length),
    Option.match(headers, { onNone: () => 0, onSome: (hs) => hs.length }),
  );
  const head = Option.toArray(headers).map(
    (hs) => new TableRow({ cells: hs.map((h) => new TableCell({ content: [plainText(h)] })) }),
  );
  const body = options.rows.map(
    (row) => new TableRow({ cells: row.map((blocks) => new TableCell({ content: blocks })) }),
  );
  return new Table({
    caption: optionOf(options.caption),
    colSpecs: Array.from({ length: colCount }, () => new ColSpec({})),
    head,
    body,
    foot: [],
  });
};

// ============================================================================
// Constructors - spreadsheet
// ============================================================================

/**
 * Ergonomic spreadsheet-cell constructors. `text`, `number`, `boolean` and
 * `blank` skip the schema pass for a value of the right primitive type (the
 * readers build cells by the million, and the pass is most of their time);
 * any other value goes through the class constructor and fails as it does.
 */
export const cell = {
  text: (value: string): CellText =>
    Predicate.isString(value) ? trustedText(value) : new CellText({ value }),
  number: (value: number): CellNumber =>
    Predicate.isNumber(value) ? trustedNumber(value) : new CellNumber({ value }),
  boolean: (value: boolean): CellBoolean =>
    Predicate.isBoolean(value) ? trustedBoolean(value) : new CellBoolean({ value }),
  date: (value: DateTime.Utc): CellDate => new CellDate({ value }),
  error: (value: string): CellError => new CellError({ value }),
  blank: (): CellBlank => trustedBlank(),
  formula: (formula: string, result?: FormulaResult): CellFormula =>
    new CellFormula({ formula, result: Option.fromUndefinedOr(result) }),
  richText: (runs: ReadonlyArray<Inline>): CellRichText => new CellRichText({ runs }),
} as const;

/**
 * A worksheet from optional header strings and a dense grid of cells: row `r`
 * of the grid (after the header row, if any) becomes the row at index `r`,
 * and every cell given is kept, blanks included (see `sheetRow`).
 */
export const worksheet = (
  name: string,
  rows: ReadonlyArray<ReadonlyArray<RowCell>>,
  headers?: ReadonlyArray<string>,
): Worksheet => {
  const allRows = headers === undefined ? rows : [headers.map((h) => cell.text(h)), ...rows];
  const sheetRows = allRows.map((cells, index) => sheetRow(index, cells));
  // `sheetRow` returns a SheetRow at each index 0, 1, 2, …, so the rows are
  // already what the schema pass would accept; only the name is left to check
  return Predicate.isString(name)
    ? trustedWorksheet(name, sheetRows)
    : new Worksheet({ name, columns: [], rows: sheetRows, merges: [] });
};

// ============================================================================
// Constructors - presentation
// ============================================================================

/** A `TextBox` shape holding prose blocks. */
export const textBox = (content: ReadonlyArray<Block>): TextBox => new TextBox({ content });
/** A `Slide` of `shapes`, with optional speaker `notes`. */
export const slide = (shapes: ReadonlyArray<Shape>, notes?: ReadonlyArray<Block>): Slide =>
  new Slide({ shapes, notes: Option.fromUndefinedOr(notes) });
/** A `SlideShow` block: the presentation as a sequence of slides. */
export const slideShow = (slides: ReadonlyArray<Slide>): SlideShow => new SlideShow({ slides });

// ============================================================================
// Document constructor
// ============================================================================

/**
 * Construct a document from blocks, with optional metadata and media bag.
 * An empty bag is the same as none.
 */
export const document = (
  blocks: ReadonlyArray<Block>,
  meta: Meta = {},
  resources?: Resources,
): Document =>
  new Document({
    meta,
    blocks,
    resources: Option.filter(
      Option.fromUndefinedOr(resources),
      (bag) => !Record.isEmptyRecord(bag),
    ),
  });

/** The resource a `resource:` URL in `doc` refers to; `None` for another URL or an id the bag lacks. */
export const resourceOf = (doc: Document, url: string): Option.Option<Resource> =>
  Option.flatMap(resourceIdOf(url), (id) =>
    Option.flatMap(doc.resources, (bag) => Record.get(bag, id)),
  );

/** A document with a resource added to its media bag, and the URL to refer to it by. */
export interface WithResource {
  /** The document, its blocks and metadata unchanged. */
  readonly document: Document;
  /** The `resource:` URL of the resource (an existing one when the bag held the same content). */
  readonly url: string;
}

/**
 * Add `resource` to `doc`'s media bag, deduplicated by content (see
 * `addResource`), returning the new document and the `resource:` URL for an
 * `Image` or `Picture` to refer to it by.
 */
export const withResource = (doc: Document, resource: Resource): WithResource => {
  const added = addResource(
    Option.getOrElse(doc.resources, () => ({})),
    resource,
  );
  return {
    document: new Document({
      meta: doc.meta,
      blocks: doc.blocks,
      resources: Option.some(added.resources),
      font: doc.font,
    }),
    url: resourceUrl(added.id),
  };
};

// ============================================================================
// Text-collapse utilities
// ============================================================================

// The collapse runs on an explicit stack so arbitrarily deep documents can't
// overflow the call stack: each node expands into the strings and child nodes
// of its text, in order, until only strings remain.

type TextPart =
  | string
  | { readonly b: Block }
  | { readonly i: Inline }
  | { readonly s: Shape }
  | { readonly c: SheetCell };

const inlineParts = (inlines: ReadonlyArray<Inline>): TextPart[] =>
  inlines.map((inline) => ({ i: inline }));

/** `groups` joined by `sep`, like `groups.map(toText).join(sep)`. */
const joinParts = (groups: ReadonlyArray<ReadonlyArray<TextPart>>, sep: string): TextPart[] => {
  const out: TextPart[] = [];
  groups.forEach((group, index) => {
    if (index > 0) out.push(sep);
    out.push(...group);
  });
  return out;
};

/** A node's own `text`, as its only part. */
const textPart = (node: { readonly text: string }): TextPart[] => [node.text];
/** A node's inline `content`, as parts. */
const contentParts = (node: { readonly content: ReadonlyArray<Inline> }): TextPart[] =>
  inlineParts(node.content);
/** A space, as its only part. */
const spacePart = (): TextPart[] => [" "];
/** A cell's own `value`, as its only part. */
const valuePart = (node: { readonly value: string }): TextPart[] => [node.value];
/** A shape's blocks, one per line. */
const proseParts = (node: { readonly content: ReadonlyArray<Block> }): TextPart[] =>
  joinParts(
    node.content.map((block) => [{ b: block }]),
    "\n",
  );
/** Blocks, one per line. */
const blockParts = (bs: ReadonlyArray<Block>): TextPart[] =>
  joinParts(
    bs.map((block) => [{ b: block }]),
    "\n",
  );
/** A container's blocks, one per line. */
const nestedParts = (node: { readonly content: ReadonlyArray<Block> }): TextPart[] =>
  blockParts(node.content);
/** A list's items, one per line. */
const itemParts = (node: { readonly items: ReadonlyArray<ReadonlyArray<Block>> }): TextPart[] =>
  joinParts(node.items.map(blockParts), "\n");

const expandInline = (inline: Inline): TextPart[] => {
  return Match.valueTags(inline, {
    Str: textPart,
    Code: textPart,
    Math: textPart,
    RawInline: textPart,
    Space: spacePart,
    SoftBreak: spacePart,
    LineBreak: () => ["\n"],
    Image: (image) => inlineParts(image.alt),
    Emph: contentParts,
    Strong: contentParts,
    Underline: contentParts,
    Strikeout: contentParts,
    Superscript: contentParts,
    Subscript: contentParts,
    SmallCaps: contentParts,
    Quoted: contentParts,
    Cite: contentParts,
    Link: contentParts,
    Span: contentParts,
    Note: () => [],
  });
};

/** A formula's cached result as text; "" without one. */
const resultText = (cellFormula: CellFormula): string =>
  Option.match(cellFormula.result, {
    onNone: () => "",
    onSome: (result) => (Predicate.isTagged(result, "CellError") ? result.value : String(result)),
  });

const expandCell = (sheetCell: SheetCell): TextPart[] => {
  return Match.valueTags(sheetCell, {
    CellText: valuePart,
    CellError: valuePart,
    CellNumber: (cellNumber) => [String(cellNumber.value)],
    CellBoolean: (cellBoolean) => [cellBoolean.value ? "true" : "false"],
    CellDate: (cellDate) => [DateTime.formatIso(cellDate.value)],
    CellBlank: () => [""],
    CellFormula: (cellFormula) => [resultText(cellFormula)],
    CellRichText: (cellRichText) => inlineParts(cellRichText.runs),
  });
};

const expandShape = (shape: Shape): TextPart[] => {
  return Match.valueTags(shape, {
    Picture: (picture) => [Option.getOrElse(picture.alt, () => "")],
    TableShape: (tableShape) => [{ b: tableShape.table }],
    TextBox: proseParts,
    Placeholder: proseParts,
  });
};

const expandBlock = (block: Block): TextPart[] => {
  return Match.valueTags(block, {
    Plain: contentParts,
    Para: contentParts,
    Header: contentParts,
    LineBlock: (lineBlock) => joinParts(lineBlock.lines.map(inlineParts), "\n"),
    CodeBlock: textPart,
    RawBlock: textPart,
    BlockQuote: nestedParts,
    Div: nestedParts,
    Figure: nestedParts,
    OrderedList: itemParts,
    BulletList: itemParts,
    DefinitionList: (definitionList) =>
      joinParts(
        definitionList.items.map((it) => [
          ...inlineParts(it.term),
          "\n",
          ...joinParts(it.definitions.map(blockParts), "\n"),
        ]),
        "\n",
      ),
    HorizontalRule: () => [""],
    Table: (node) =>
      joinParts(
        [...node.head, ...node.body, ...node.foot].map((row) =>
          joinParts(
            row.cells.map((cl) => blockParts(cl.content)),
            "\t",
          ),
        ),
        "\n",
      ),
    // A worksheet's text is its cells, tab-separated within a row and one line
    // per row it holds: gaps are not laid out, so the text stays proportional
    // to the cells however far apart they are.
    Worksheet: (node) =>
      joinParts(
        node.rows.map((row) =>
          joinParts(
            rowEntries(row).map(([, sheetCell]) => [{ c: sheetCell }]),
            "\t",
          ),
        ),
        "\n",
      ),
    SlideShow: (node) =>
      joinParts(
        node.slides.map((sl) =>
          joinParts(
            sl.shapes.map((shape) => [{ s: shape }]),
            "\n",
          ),
        ),
        "\n\n",
      ),
  });
};

const collapse = (parts: ReadonlyArray<TextPart>): string => {
  let out = "";
  const stack: TextPart[] = parts.toReversed();
  for (let part = stack.pop(); part !== undefined; part = stack.pop()) {
    if (Predicate.isString(part)) {
      out += part;
      continue;
    }
    const next =
      "b" in part
        ? expandBlock(part.b)
        : "i" in part
          ? expandInline(part.i)
          : "s" in part
            ? expandShape(part.s)
            : expandCell(part.c);
    for (let count = next.length - 1; count >= 0; count--) stack.push(next[count]!);
  }
  return out;
};

/** Collapse a sequence of inlines to plain text. */
export const inlinesToText = (inlines: ReadonlyArray<Inline>): string =>
  collapse(inlineParts(inlines));

/** Collapse a single spreadsheet cell to plain text. */
export const cellToText = (sheetCell: SheetCell): string => {
  // Every cell but rich text is a single value, read directly: writers call
  // this once per cell, and the collapse (a stack, a part per node, a
  // `Match` per node) costs several times the value itself. The texts are
  // the ones `expandCell` gives.
  if (Predicate.isTagged(sheetCell, "CellText") || Predicate.isTagged(sheetCell, "CellError"))
    return sheetCell.value;
  if (Predicate.isTagged(sheetCell, "CellNumber")) return String(sheetCell.value);
  if (Predicate.isTagged(sheetCell, "CellBoolean")) return sheetCell.value ? "true" : "false";
  if (Predicate.isTagged(sheetCell, "CellBlank")) return "";
  if (Predicate.isTagged(sheetCell, "CellFormula")) return resultText(sheetCell);
  if (Predicate.isTagged(sheetCell, "CellDate")) return DateTime.formatIso(sheetCell.value);
  return collapse([{ c: sheetCell }]);
};

/** Collapse a single slide shape to plain text. */
export const shapeToText = (shape: Shape): string => collapse([{ s: shape }]);

/** Collapse a sequence of blocks to plain text (one line per block). */
export const blocksToText = (blocks: ReadonlyArray<Block>): string =>
  collapse(
    joinParts(
      blocks.map((block) => [{ b: block }]),
      "\n",
    ),
  );
