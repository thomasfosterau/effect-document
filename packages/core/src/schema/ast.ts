/**
 * The universal document AST - a Pandoc-superset that also models spreadsheets
 * (the `Worksheet` block + typed cells) and presentations (the `SlideShow`
 * block + slides/shapes). Every node is an Effect `Schema` class, so the whole
 * tree encodes to / decodes from plain JSON.
 *
 * The inline and block layers are mutually recursive (e.g. `Note` holds blocks,
 * table cells hold blocks, blocks hold inlines), so they live together here and
 * use suspended array helpers to tie the knot. The `*Encoded` interfaces give
 * TypeScript the plain-JSON shape it needs to type those suspended references.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
  type AttributesEncoded,
  Style,
  type StyleEncoded,
  attrField,
  optionField,
} from "./attributes.ts";

// ============================================================================
// Encoded (plain JSON) forms
// ============================================================================

type Attrs = AttributesEncoded;
type CellAlign = "left" | "right" | "center" | "default";
type NumberStyle =
  | "default"
  | "example"
  | "decimal"
  | "lower-roman"
  | "upper-roman"
  | "lower-alpha"
  | "upper-alpha";
type NumberDelim = "default" | "period" | "one-paren" | "two-parens";

interface WrapInlineEncoded<T extends string> {
  readonly _tag: T;
  readonly content: ReadonlyArray<InlineEncoded>;
}

/** The JSON (encoded) form of {@link Str}. */
export interface StrEncoded {
  readonly _tag: "Str";
  readonly text: string;
}
/** The JSON (encoded) form of a node with no fields (`Space`, `SoftBreak`, `LineBreak`, …). */
export interface NoFieldEncoded<T extends string> {
  readonly _tag: T;
}
/** The JSON (encoded) form of {@link Quoted}. */
export interface QuotedEncoded {
  readonly _tag: "Quoted";
  readonly quoteType: "single" | "double";
  readonly content: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link Citation}. */
export interface CitationEncoded {
  readonly id: string;
  readonly mode: "author-in-text" | "suppress-author" | "normal";
  readonly prefix: ReadonlyArray<InlineEncoded>;
  readonly suffix: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link Cite}. */
export interface CiteEncoded {
  readonly _tag: "Cite";
  readonly citations: ReadonlyArray<CitationEncoded>;
  readonly content: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link Code}. */
export interface CodeEncoded {
  readonly _tag: "Code";
  readonly attr?: Attrs | undefined;
  readonly text: string;
}
/** The JSON (encoded) form of {@link Math}. */
export interface MathEncoded {
  readonly _tag: "Math";
  readonly mathType: "inline" | "display";
  readonly text: string;
}
/** The JSON (encoded) form of {@link RawInline}. */
export interface RawInlineEncoded {
  readonly _tag: "RawInline";
  readonly format: string;
  readonly text: string;
}
/** The JSON (encoded) form of {@link Target}. */
export interface TargetEncoded {
  readonly url: string;
  readonly title?: string | undefined;
}
/** The JSON (encoded) form of {@link Link}. */
export interface LinkEncoded {
  readonly _tag: "Link";
  readonly attr?: Attrs | undefined;
  readonly content: ReadonlyArray<InlineEncoded>;
  readonly target: TargetEncoded;
}
/** The JSON (encoded) form of {@link Image}. */
export interface ImageEncoded {
  readonly _tag: "Image";
  readonly attr?: Attrs | undefined;
  readonly alt: ReadonlyArray<InlineEncoded>;
  readonly target: TargetEncoded;
}
/** The JSON (encoded) form of {@link Note}. */
export interface NoteEncoded {
  readonly _tag: "Note";
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link Span}. */
export interface SpanEncoded {
  readonly _tag: "Span";
  readonly attr?: Attrs | undefined;
  readonly content: ReadonlyArray<InlineEncoded>;
}

/** The JSON (encoded) form of {@link Inline}. */
export type InlineEncoded =
  | StrEncoded
  | NoFieldEncoded<"Space">
  | NoFieldEncoded<"SoftBreak">
  | NoFieldEncoded<"LineBreak">
  | WrapInlineEncoded<"Emph">
  | WrapInlineEncoded<"Strong">
  | WrapInlineEncoded<"Underline">
  | WrapInlineEncoded<"Strikeout">
  | WrapInlineEncoded<"Superscript">
  | WrapInlineEncoded<"Subscript">
  | WrapInlineEncoded<"SmallCaps">
  | QuotedEncoded
  | CiteEncoded
  | CodeEncoded
  | MathEncoded
  | RawInlineEncoded
  | LinkEncoded
  | ImageEncoded
  | NoteEncoded
  | SpanEncoded;

/** The JSON (encoded) form of {@link Plain}. */
export interface PlainEncoded {
  readonly _tag: "Plain";
  readonly content: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link Para}. */
export interface ParaEncoded {
  readonly _tag: "Para";
  readonly content: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link LineBlock}. */
export interface LineBlockEncoded {
  readonly _tag: "LineBlock";
  readonly lines: ReadonlyArray<ReadonlyArray<InlineEncoded>>;
}
/** The JSON (encoded) form of {@link CodeBlock}. */
export interface CodeBlockEncoded {
  readonly _tag: "CodeBlock";
  readonly attr?: Attrs | undefined;
  readonly text: string;
  readonly language?: string | undefined;
}
/** The JSON (encoded) form of {@link RawBlock}. */
export interface RawBlockEncoded {
  readonly _tag: "RawBlock";
  readonly format: string;
  readonly text: string;
}
/** The JSON (encoded) form of {@link BlockQuote}. */
export interface BlockQuoteEncoded {
  readonly _tag: "BlockQuote";
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link OrderedList}. */
export interface OrderedListEncoded {
  readonly _tag: "OrderedList";
  readonly attr?: Attrs | undefined;
  readonly start?: number | undefined;
  readonly numberStyle?: NumberStyle | undefined;
  readonly numberDelim?: NumberDelim | undefined;
  readonly items: ReadonlyArray<ReadonlyArray<BlockEncoded>>;
}
/** The JSON (encoded) form of {@link BulletList}. */
export interface BulletListEncoded {
  readonly _tag: "BulletList";
  readonly attr?: Attrs | undefined;
  readonly items: ReadonlyArray<ReadonlyArray<BlockEncoded>>;
}
/** The JSON (encoded) form of {@link DefinitionItem}. */
export interface DefinitionItemEncoded {
  readonly term: ReadonlyArray<InlineEncoded>;
  readonly definitions: ReadonlyArray<ReadonlyArray<BlockEncoded>>;
}
/** The JSON (encoded) form of {@link DefinitionList}. */
export interface DefinitionListEncoded {
  readonly _tag: "DefinitionList";
  readonly attr?: Attrs | undefined;
  readonly items: ReadonlyArray<DefinitionItemEncoded>;
}
/** The JSON (encoded) form of {@link Header}. */
export interface HeaderEncoded {
  readonly _tag: "Header";
  readonly level: number;
  readonly attr?: Attrs | undefined;
  readonly content: ReadonlyArray<InlineEncoded>;
}
/** The JSON (encoded) form of {@link Figure}. */
export interface FigureEncoded {
  readonly _tag: "Figure";
  readonly attr?: Attrs | undefined;
  readonly caption: ReadonlyArray<BlockEncoded>;
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link Div}. */
export interface DivEncoded {
  readonly _tag: "Div";
  readonly attr?: Attrs | undefined;
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link ColSpec}. */
export interface ColSpecEncoded {
  readonly align?: CellAlign | undefined;
  readonly width?: number | null | undefined;
}
/** The JSON (encoded) form of {@link TableCell}. */
export interface TableCellEncoded {
  readonly attr?: Attrs | undefined;
  readonly align?: CellAlign | undefined;
  readonly rowSpan?: number | undefined;
  readonly colSpan?: number | undefined;
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link TableRow}. */
export interface TableRowEncoded {
  readonly cells: ReadonlyArray<TableCellEncoded>;
}
/** The JSON (encoded) form of {@link Table}. */
export interface TableEncoded {
  readonly _tag: "Table";
  readonly attr?: Attrs | undefined;
  readonly caption?: ReadonlyArray<InlineEncoded> | undefined;
  readonly colSpecs: ReadonlyArray<ColSpecEncoded>;
  readonly head: ReadonlyArray<TableRowEncoded>;
  readonly body: ReadonlyArray<TableRowEncoded>;
  readonly foot: ReadonlyArray<TableRowEncoded>;
}

// Spreadsheet encoded forms
type StyleE = StyleEncoded;
/** The JSON (encoded) form of {@link CellText}. */
export interface CellTextEncoded {
  readonly _tag: "CellText";
  readonly value: string;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellNumber}. */
export interface CellNumberEncoded {
  readonly _tag: "CellNumber";
  readonly value: number;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellBoolean}. */
export interface CellBooleanEncoded {
  readonly _tag: "CellBoolean";
  readonly value: boolean;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellDate}. */
export interface CellDateEncoded {
  readonly _tag: "CellDate";
  readonly value: string; // ISO-8601 (Date encodes to string)
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellError}. */
export interface CellErrorEncoded {
  readonly _tag: "CellError";
  readonly value: string;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellBlank}. */
export interface CellBlankEncoded {
  readonly _tag: "CellBlank";
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellFormula}. */
export interface CellFormulaEncoded {
  readonly _tag: "CellFormula";
  readonly formula: string;
  readonly result?: number | string | boolean | CellErrorEncoded | undefined;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link CellRichText}. */
export interface CellRichTextEncoded {
  readonly _tag: "CellRichText";
  readonly runs: ReadonlyArray<InlineEncoded>;
  readonly style?: StyleE | undefined;
}
/** The JSON (encoded) form of {@link SheetCell}. */
export type SheetCellEncoded =
  | CellTextEncoded
  | CellNumberEncoded
  | CellBooleanEncoded
  | CellDateEncoded
  | CellErrorEncoded
  | CellBlankEncoded
  | CellFormulaEncoded
  | CellRichTextEncoded;
/** The JSON (encoded) form of {@link SheetColumn}. */
export interface SheetColumnEncoded {
  readonly width?: number | undefined;
  readonly style?: StyleE | undefined;
  readonly hidden?: boolean | undefined;
}
/** The JSON (encoded) form of one position of a row: a cell, a plain cell's bare value, or `null` for a gap. */
export type RowCellEncoded = SheetCellEncoded | number | string | boolean | null;
/** The JSON (encoded) form of {@link SheetRow}: a plain cell is its bare value, a gap `null`. */
export interface SheetRowEncoded {
  readonly index: number;
  readonly cells: ReadonlyArray<RowCellEncoded>;
  readonly height?: number | undefined;
  readonly hidden?: boolean | undefined;
}
/** The JSON (encoded) form of {@link MergeRange}. */
export interface MergeRangeEncoded {
  readonly fromRow: number;
  readonly fromCol: number;
  readonly toRow: number;
  readonly toCol: number;
}
/** The JSON (encoded) form of {@link Comment}. */
export interface CommentEncoded {
  readonly author?: string | undefined;
  readonly initials?: string | undefined;
  readonly date?: string | undefined; // ISO-8601 (Date encodes to string)
  readonly resolved?: boolean | undefined;
  readonly content: ReadonlyArray<BlockEncoded>;
  readonly replies: ReadonlyArray<CommentEncoded>;
}
/** The JSON (encoded) form of {@link CellComment}. */
export interface CellCommentEncoded {
  readonly row: number;
  readonly col: number;
  readonly comment: CommentEncoded;
}
/** The JSON (encoded) form of {@link Worksheet}. */
export interface WorksheetEncoded {
  readonly _tag: "Worksheet";
  readonly attr?: Attrs | undefined;
  readonly name: string;
  readonly columns: ReadonlyArray<SheetColumnEncoded>;
  /** A row, or a plain row's cells alone. */
  readonly rows: ReadonlyArray<SheetRowEncoded | ReadonlyArray<RowCellEncoded>>;
  readonly merges: ReadonlyArray<MergeRangeEncoded>;
  readonly visibility?: SheetVisibility | undefined;
  readonly comments?: ReadonlyArray<CellCommentEncoded> | undefined;
}

// Presentation encoded forms
/** The JSON (encoded) form of {@link ShapeGeometry}. */
export interface ShapeGeometryEncoded {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation?: number | undefined;
  readonly flip?: ShapeFlip | undefined;
}
/** The JSON (encoded) form of {@link TextBox}. */
export interface TextBoxEncoded {
  readonly _tag: "TextBox";
  readonly attr?: Attrs | undefined;
  readonly geometry?: ShapeGeometryEncoded | undefined;
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link Picture}. */
export interface PictureEncoded {
  readonly _tag: "Picture";
  readonly attr?: Attrs | undefined;
  readonly geometry?: ShapeGeometryEncoded | undefined;
  readonly src: string;
  readonly alt?: string | undefined;
}
/** The JSON (encoded) form of {@link TableShape}. */
export interface TableShapeEncoded {
  readonly _tag: "TableShape";
  readonly attr?: Attrs | undefined;
  readonly geometry?: ShapeGeometryEncoded | undefined;
  readonly table: TableEncoded;
}
/** The JSON (encoded) form of {@link Placeholder}. */
export interface PlaceholderEncoded {
  readonly _tag: "Placeholder";
  readonly attr?: Attrs | undefined;
  readonly geometry?: ShapeGeometryEncoded | undefined;
  readonly placeholderType: string;
  readonly idx?: number | undefined;
  readonly content: ReadonlyArray<BlockEncoded>;
}
/** The JSON (encoded) form of {@link Shape}. */
export type ShapeEncoded = TextBoxEncoded | PictureEncoded | TableShapeEncoded | PlaceholderEncoded;
/** The JSON (encoded) form of {@link Slide}. */
export interface SlideEncoded {
  readonly attr?: Attrs | undefined;
  readonly layout?: string | undefined;
  readonly shapes: ReadonlyArray<ShapeEncoded>;
  readonly notes?: ReadonlyArray<BlockEncoded> | undefined;
}
/** The JSON (encoded) form of {@link SlideSize}. */
export interface SlideSizeEncoded {
  readonly width: number;
  readonly height: number;
}
/** The JSON (encoded) form of {@link SlideShow}. */
export interface SlideShowEncoded {
  readonly _tag: "SlideShow";
  readonly attr?: Attrs | undefined;
  readonly size?: SlideSizeEncoded | undefined;
  readonly slides: ReadonlyArray<SlideEncoded>;
}

/** The JSON (encoded) form of {@link Block}. */
export type BlockEncoded =
  | PlainEncoded
  | ParaEncoded
  | LineBlockEncoded
  | CodeBlockEncoded
  | RawBlockEncoded
  | BlockQuoteEncoded
  | OrderedListEncoded
  | BulletListEncoded
  | DefinitionListEncoded
  | HeaderEncoded
  | NoFieldEncoded<"HorizontalRule">
  | FigureEncoded
  | DivEncoded
  | TableEncoded
  | WorksheetEncoded
  | SlideShowEncoded;

// ============================================================================
// Suspended recursion helpers
// ============================================================================

/** `ReadonlyArray<Inline>` as a schema, deferring the recursive reference. */
const InlineArray = Schema.Array(Schema.suspend((): Schema.Codec<Inline, InlineEncoded> => Inline));
/** `ReadonlyArray<Block>` as a schema, deferring the recursive reference. */
const BlockArray = Schema.Array(Schema.suspend((): Schema.Codec<Block, BlockEncoded> => Block));

// ============================================================================
// Inline nodes
// ============================================================================

/** A run of literal text. */
export class Str extends Schema.TaggedClass<Str, { readonly brand: unique symbol }>()("Str", {
  text: Schema.String,
}) {}
/** Inter-word space. */
export class Space extends Schema.TaggedClass<Space, { readonly brand: unique symbol }>()(
  "Space",
  {},
) {}
/** A soft line break (a newline that may be re-wrapped). */
export class SoftBreak extends Schema.TaggedClass<SoftBreak, { readonly brand: unique symbol }>()(
  "SoftBreak",
  {},
) {}
/** A hard line break. */
export class LineBreak extends Schema.TaggedClass<LineBreak, { readonly brand: unique symbol }>()(
  "LineBreak",
  {},
) {}
/** Emphasized (italic) content. */
export class Emph extends Schema.TaggedClass<Emph, { readonly brand: unique symbol }>()("Emph", {
  content: InlineArray,
}) {}
/** Strongly emphasized (bold) content. */
export class Strong extends Schema.TaggedClass<Strong, { readonly brand: unique symbol }>()(
  "Strong",
  { content: InlineArray },
) {}
/** Underlined content. */
export class Underline extends Schema.TaggedClass<Underline, { readonly brand: unique symbol }>()(
  "Underline",
  {
    content: InlineArray,
  },
) {}
/** Struck-out content. */
export class Strikeout extends Schema.TaggedClass<Strikeout, { readonly brand: unique symbol }>()(
  "Strikeout",
  {
    content: InlineArray,
  },
) {}
/** Superscripted content. */
export class Superscript extends Schema.TaggedClass<
  Superscript,
  { readonly brand: unique symbol }
>()("Superscript", {
  content: InlineArray,
}) {}
/** Subscripted content. */
export class Subscript extends Schema.TaggedClass<Subscript, { readonly brand: unique symbol }>()(
  "Subscript",
  {
    content: InlineArray,
  },
) {}
/** Small-caps content. */
export class SmallCaps extends Schema.TaggedClass<SmallCaps, { readonly brand: unique symbol }>()(
  "SmallCaps",
  {
    content: InlineArray,
  },
) {}

/** Which quotation marks a `Quoted` inline uses. */
export const QuoteType = Schema.Literals(["single", "double"]);
export type QuoteType = Schema.Schema.Type<typeof QuoteType>;
/** Quoted content (rendered with locale-appropriate quotation marks). */
export class Quoted extends Schema.TaggedClass<Quoted, { readonly brand: unique symbol }>()(
  "Quoted",
  {
    quoteType: QuoteType,
    content: InlineArray,
  },
) {}

/** How a citation renders: author in the text, author suppressed, or the normal form (Pandoc `CitationMode`). */
export const CitationMode = Schema.Literals(["author-in-text", "suppress-author", "normal"]);
export type CitationMode = Schema.Schema.Type<typeof CitationMode>;
/** A single citation within a `Cite`. */
export class Citation extends Schema.Class<Citation, { readonly brand: unique symbol }>("Citation")(
  {
    id: Schema.String,
    mode: CitationMode,
    prefix: InlineArray,
    suffix: InlineArray,
  },
) {}
/** A citation cluster. */
export class Cite extends Schema.TaggedClass<Cite, { readonly brand: unique symbol }>()("Cite", {
  citations: Schema.Array(Citation),
  content: InlineArray,
}) {}

/** Inline code span. */
export class Code extends Schema.TaggedClass<Code, { readonly brand: unique symbol }>()("Code", {
  attr: attrField,
  text: Schema.String,
}) {}

/** Whether a `Math` inline is set inline or as display math. */
export const MathType = Schema.Literals(["inline", "display"]);
export type MathType = Schema.Schema.Type<typeof MathType>;
/** Inline or display math (TeX). */
export class Math extends Schema.TaggedClass<Math, { readonly brand: unique symbol }>()("Math", {
  mathType: MathType,
  text: Schema.String,
}) {}

/** Raw inline content in a named target format (e.g. "html", "latex"). */
export class RawInline extends Schema.TaggedClass<RawInline, { readonly brand: unique symbol }>()(
  "RawInline",
  {
    format: Schema.String,
    text: Schema.String,
  },
) {}

/** A link target: URL plus optional title. */
export const Target = Schema.Struct({
  url: Schema.String,
  title: optionField(Schema.String),
});
export type Target = Schema.Schema.Type<typeof Target>;

/** A hyperlink. */
export class Link extends Schema.TaggedClass<Link, { readonly brand: unique symbol }>()("Link", {
  attr: attrField,
  content: InlineArray,
  target: Target,
}) {}
/** An image; `alt` is its alternate-text inlines. */
export class Image extends Schema.TaggedClass<Image, { readonly brand: unique symbol }>()("Image", {
  attr: attrField,
  alt: InlineArray,
  target: Target,
}) {}
/** A footnote/endnote, containing block content. */
export class Note extends Schema.TaggedClass<Note, { readonly brand: unique symbol }>()("Note", {
  content: BlockArray,
}) {}
/** A generic inline container carrying attributes. */
export class Span extends Schema.TaggedClass<Span, { readonly brand: unique symbol }>()("Span", {
  attr: attrField,
  content: InlineArray,
}) {}

/** Any inline-level node. */
export type Inline =
  | Str
  | Space
  | SoftBreak
  | LineBreak
  | Emph
  | Strong
  | Underline
  | Strikeout
  | Superscript
  | Subscript
  | SmallCaps
  | Quoted
  | Cite
  | Code
  | Math
  | RawInline
  | Link
  | Image
  | Note
  | Span;

export const Inline: Schema.Codec<Inline, InlineEncoded> = Schema.Union([
  Str,
  Space,
  SoftBreak,
  LineBreak,
  Emph,
  Strong,
  Underline,
  Strikeout,
  Superscript,
  Subscript,
  SmallCaps,
  Quoted,
  Cite,
  Code,
  Math,
  RawInline,
  Link,
  Image,
  Note,
  Span,
]);

// ============================================================================
// Block nodes (prose)
// ============================================================================

/** Inline content without paragraph semantics (used in tight contexts). */
export class Plain extends Schema.TaggedClass<Plain, { readonly brand: unique symbol }>()("Plain", {
  content: InlineArray,
}) {}
/** A paragraph. */
export class Para extends Schema.TaggedClass<Para, { readonly brand: unique symbol }>()("Para", {
  content: InlineArray,
}) {}
/** Lines whose breaks are significant (verse, addresses). */
export class LineBlock extends Schema.TaggedClass<LineBlock, { readonly brand: unique symbol }>()(
  "LineBlock",
  {
    lines: Schema.Array(InlineArray),
  },
) {}
/** A block of preformatted code. */
export class CodeBlock extends Schema.TaggedClass<CodeBlock, { readonly brand: unique symbol }>()(
  "CodeBlock",
  {
    attr: attrField,
    text: Schema.String,
    language: optionField(Schema.String),
  },
) {}
/** Raw block content in a named target format. */
export class RawBlock extends Schema.TaggedClass<RawBlock, { readonly brand: unique symbol }>()(
  "RawBlock",
  {
    format: Schema.String,
    text: Schema.String,
  },
) {}
/** A block quotation. */
export class BlockQuote extends Schema.TaggedClass<BlockQuote, { readonly brand: unique symbol }>()(
  "BlockQuote",
  {
    content: BlockArray,
  },
) {}

/** The numbering style of an ordered list (Pandoc `ListNumberStyle`). */
export const ListNumberStyle = Schema.Literals([
  "default",
  "example",
  "decimal",
  "lower-roman",
  "upper-roman",
  "lower-alpha",
  "upper-alpha",
]);
export type ListNumberStyle = Schema.Schema.Type<typeof ListNumberStyle>;
/** The punctuation after an ordered list number (Pandoc `ListNumberDelim`). */
export const ListNumberDelim = Schema.Literals(["default", "period", "one-paren", "two-parens"]);
export type ListNumberDelim = Schema.Schema.Type<typeof ListNumberDelim>;

/** An ordered (numbered) list; each item is a sequence of blocks. */
export class OrderedList extends Schema.TaggedClass<
  OrderedList,
  { readonly brand: unique symbol }
>()("OrderedList", {
  attr: attrField,
  start: optionField(Schema.Finite),
  numberStyle: optionField(ListNumberStyle),
  numberDelim: optionField(ListNumberDelim),
  items: Schema.Array(BlockArray),
}) {}
/** A bullet (unordered) list. */
export class BulletList extends Schema.TaggedClass<BulletList, { readonly brand: unique symbol }>()(
  "BulletList",
  {
    attr: attrField,
    items: Schema.Array(BlockArray),
  },
) {}

/** A term-with-definitions entry in a definition list. */
export class DefinitionItem extends Schema.Class<DefinitionItem, { readonly brand: unique symbol }>(
  "DefinitionItem",
)({
  term: InlineArray,
  definitions: Schema.Array(BlockArray),
}) {}
/** A definition list. */
export class DefinitionList extends Schema.TaggedClass<
  DefinitionList,
  { readonly brand: unique symbol }
>()("DefinitionList", {
  attr: attrField,
  items: Schema.Array(DefinitionItem),
}) {}

/** A section heading (level 1-6). */
export class Header extends Schema.TaggedClass<Header, { readonly brand: unique symbol }>()(
  "Header",
  {
    level: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
    attr: attrField,
    content: InlineArray,
  },
) {}
/** A horizontal rule / thematic break. */
export class HorizontalRule extends Schema.TaggedClass<
  HorizontalRule,
  { readonly brand: unique symbol }
>()("HorizontalRule", {}) {}
/** A figure: block content plus a caption. */
export class Figure extends Schema.TaggedClass<Figure, { readonly brand: unique symbol }>()(
  "Figure",
  {
    attr: attrField,
    caption: BlockArray,
    content: BlockArray,
  },
) {}
/** A generic block container carrying attributes. */
export class Div extends Schema.TaggedClass<Div, { readonly brand: unique symbol }>()("Div", {
  attr: attrField,
  content: BlockArray,
}) {}

// ---- prose table ----------------------------------------------------------

/** A table column width as a fraction of the text width. */
export const ColWidth = Schema.Finite;
/** A table column width as a fraction of the text width. */
export type ColWidth = typeof ColWidth.Type;
/** A column specification: alignment and relative width (none for the default; the JSON form may also be `null`). */
export class ColSpec extends Schema.Class<ColSpec, { readonly brand: unique symbol }>("ColSpec")({
  align: optionField(Schema.Literals(["left", "right", "center", "default"])),
  width: Schema.OptionFromOptionalNullOr(ColWidth).pipe(
    Schema.withConstructorDefault(Effect.succeed(Option.none<number>())),
  ),
}) {}
/** A prose table cell, holding block content (Pandoc style). */
export class TableCell extends Schema.Class<TableCell, { readonly brand: unique symbol }>(
  "TableCell",
)({
  attr: attrField,
  align: optionField(Schema.Literals(["left", "right", "center", "default"])),
  rowSpan: optionField(Schema.Finite),
  colSpan: optionField(Schema.Finite),
  content: BlockArray,
}) {}
/** A row of prose-table cells. */
export class TableRow extends Schema.Class<TableRow, { readonly brand: unique symbol }>("TableRow")(
  {
    cells: Schema.Array(TableCell),
  },
) {}
/** A prose table: caption, column specs, and head/body/foot rows. */
export class Table extends Schema.TaggedClass<Table, { readonly brand: unique symbol }>()("Table", {
  attr: attrField,
  caption: optionField(InlineArray),
  colSpecs: Schema.Array(ColSpec),
  head: Schema.Array(TableRow),
  body: Schema.Array(TableRow),
  foot: Schema.Array(TableRow),
}) {}

// ============================================================================
// Spreadsheet nodes
// ============================================================================

const styleField = optionField(Style);

/** A text cell. */
export class CellText extends Schema.TaggedClass<CellText, { readonly brand: unique symbol }>()(
  "CellText",
  {
    value: Schema.String,
    style: styleField,
  },
) {}
/** A numeric cell. */
export class CellNumber extends Schema.TaggedClass<CellNumber, { readonly brand: unique symbol }>()(
  "CellNumber",
  {
    // oxlint-disable-next-line effecttsgo/schema-number -- a computed cell can be NaN or infinite; writers say what they do with it
    value: Schema.Number,
    style: styleField,
  },
) {}
/** A boolean cell. */
export class CellBoolean extends Schema.TaggedClass<
  CellBoolean,
  { readonly brand: unique symbol }
>()("CellBoolean", {
  value: Schema.Boolean,
  style: styleField,
}) {}
/**
 * A date/time cell (a genuine date value, distinct from a number). A
 * spreadsheet's dates have no time zone: the UTC fields of `value` are what
 * the cell shows, and it is no instant until you say which zone it is in
 * (`DateTime.setZoneNamed` with `adjustForTimeZone`). A time alone and a
 * duration are number cells with a format.
 */
export class CellDate extends Schema.TaggedClass<CellDate, { readonly brand: unique symbol }>()(
  "CellDate",
  {
    value: Schema.DateTimeUtcFromString,
    style: styleField,
  },
) {}
/** An error cell (carries the error literal, e.g. "#DIV/0!"). */
export class CellError extends Schema.TaggedClass<CellError, { readonly brand: unique symbol }>()(
  "CellError",
  {
    value: Schema.String,
    style: styleField,
  },
) {}
/** An empty cell. */
export class CellBlank extends Schema.TaggedClass<CellBlank, { readonly brand: unique symbol }>()(
  "CellBlank",
  {
    style: styleField,
  },
) {}
/**
 * A plain cell: a finite number, a string or a boolean, standing in a row for
 * the unstyled {@link CellNumber}, {@link CellText} or {@link CellBoolean} of
 * that value. It is how a reader writes the common cell without a node for it
 * (one object fewer per value); `cellOf` gives the node it stands for.
 */
export const PlainCell = Schema.Union([Schema.Finite, Schema.String, Schema.Boolean]);
/** A plain cell, as a type: a finite number, a string or a boolean. */
export type PlainCell = typeof PlainCell.Type;

/**
 * What a formula last came to: a number, a string, a boolean or an error. A
 * number is finite, as an infinite one is an error to every spreadsheet.
 */
export const FormulaResult = Schema.Union([PlainCell, CellError]);
/** What a formula last came to, as a type. */
export type FormulaResult = typeof FormulaResult.Type;

/**
 * A formula cell: the expression plus an optional cached result. The
 * formula is stored without a leading `=` ("A1+1"); writers strip one if
 * present.
 */
export class CellFormula extends Schema.TaggedClass<
  CellFormula,
  { readonly brand: unique symbol }
>()("CellFormula", {
  formula: Schema.String,
  result: optionField(FormulaResult),
  style: styleField,
}) {}
/** A rich-text cell with character-level formatting (inline runs). */
export class CellRichText extends Schema.TaggedClass<
  CellRichText,
  { readonly brand: unique symbol }
>()("CellRichText", {
  runs: InlineArray,
  style: styleField,
}) {}

/** Any typed spreadsheet cell. */
export type SheetCell =
  | CellText
  | CellNumber
  | CellBoolean
  | CellDate
  | CellError
  | CellBlank
  | CellFormula
  | CellRichText;
export const SheetCell: Schema.Codec<SheetCell, SheetCellEncoded> = Schema.Union([
  CellText,
  CellNumber,
  CellBoolean,
  CellDate,
  CellError,
  CellBlank,
  CellFormula,
  CellRichText,
]);

/**
 * A column definition: its width (in characters of the default font), its
 * default style, and whether it is hidden (`Option.some(true)`; none is shown).
 */
export class SheetColumn extends Schema.Class<SheetColumn, { readonly brand: unique symbol }>(
  "SheetColumn",
)({
  width: optionField(Schema.Finite),
  style: styleField,
  hidden: optionField(Schema.Boolean),
}) {}
/** A 0-based row or column position in a worksheet. */
const SheetIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * One position of a row: its cell (a node, or a {@link PlainCell} standing for
 * an unstyled one), or `undefined` for a gap (a column the row has no cell
 * in), written `null` in JSON. A {@link CellBlank} is kept only when a format
 * has something to say about an empty cell, such as its style.
 */

/**
 * A row position's cell node on the type side: an instance of one of the
 * {@link SheetCell} classes. It is declared, not `Schema.toType(SheetCell)`,
 * because the union's constructor converts what it is given: `{ col: 0 }` is a
 * valid `CellBlank` constructor input (the tag has a default and `style` is
 * optional), so `new SheetRow` turned it into a blank cell where decoding
 * rejects it.
 */
const SheetCellInstance = Schema.declare(
  (input): input is SheetCell => {
    if (!Predicate.isObject(input)) return false;
    const proto: unknown = Object.getPrototypeOf(input);
    return (
      proto === CellText.prototype ||
      proto === CellNumber.prototype ||
      proto === CellBoolean.prototype ||
      proto === CellDate.prototype ||
      proto === CellError.prototype ||
      proto === CellBlank.prototype ||
      proto === CellFormula.prototype ||
      proto === CellRichText.prototype
    );
  },
  {
    identifier: "SheetCellInstance",
    title: "a SheetCell",
    description: "An instance of one of the SheetCell classes (CellText, CellNumber, …).",
    expected: "a SheetCell (CellText | CellNumber | … | CellRichText)",
  },
);

export const RowCell = Schema.NullOr(Schema.Union([PlainCell, SheetCell])).pipe(
  Schema.decodeTo(
    Schema.UndefinedOr(Schema.Union([PlainCell, SheetCellInstance])),
    SchemaTransformation.transform({
      decode: (cell) => cell ?? undefined,
      encode: (cell) => cell ?? null,
    }),
  ),
);
/** One position of a row, as a type: a cell, a plain cell, or `undefined` for a gap. */
export type RowCell = typeof RowCell.Type;

/** A filter requiring a row's last position to hold a cell, so each row has one form. */
const endsWithCell = Schema.makeFilter<ReadonlyArray<RowCell>>(
  (cells) =>
    Array.isReadonlyArrayEmpty(cells) || cells.at(-1) !== undefined
      ? []
      : [{ path: [cells.length - 1], issue: "a row's last position is a gap" }],
  {
    identifier: "SheetRowEndsWithCell",
    title: "a row ending with a cell",
    description:
      "A row's cells end with a cell, not a gap, so a row has one form: its width is its length.",
  },
);

/**
 * A spreadsheet row: its 0-based `index` and its cells by position, the
 * cell at array position `n` being in column `n` and `undefined` a gap (a
 * column with no cell). A position holds a cell node or a {@link PlainCell}
 * (a bare number, string or boolean standing for its unstyled node; the two
 * spellings are the same cell, though not `Equal`): read cells through
 * `cellOf`, `cellAt` or `rowEntries`, which always give the node. The last
 * position holds a cell, so `cells.length` is the row's width. A worksheet holds only the rows it has, so a row with
 * no cells exists only to carry a `height` or `hidden`. `height` is in
 * points; a true `hidden` hides the row (none is shown). See `denseRows` for a grid and
 * `rowEntries` for the cells a row holds with their columns.
 */
export class SheetRow extends Schema.Class<SheetRow, { readonly brand: unique symbol }>("SheetRow")(
  {
    index: SheetIndex,
    cells: Schema.Array(RowCell).check(endsWithCell),
    height: optionField(Schema.Finite),
    hidden: optionField(Schema.Boolean),
  },
) {}
/**
 * A plain row: a row's cells by position, as {@link SheetRow}'s `cells` are,
 * standing in a worksheet's `rows` for the unstyled `SheetRow` one past the
 * row before it (row 0 when it is the first) with no `height`. It is how a
 * reader writes the common row without a node for it, and is a bare
 * array in JSON; `rowsOf` gives the `SheetRow` it stands for (the two are
 * the same row, though not `Equal`).
 */
export const PlainRow = Schema.Array(RowCell).check(endsWithCell);
/** A plain row, as a type: a row's cells by position. */
export type PlainRow = typeof PlainRow.Type;

/**
 * One entry of a worksheet's `rows`: a {@link SheetRow}, or a
 * {@link PlainRow} standing for the row one past the row before it.
 */
export const WorksheetRow = Schema.Union([PlainRow, SheetRow]);
/** One entry of a worksheet's `rows`, as a type. */
export type WorksheetRow = typeof WorksheetRow.Type;

/**
 * Whether a worksheet row is a {@link PlainRow} (its cells alone) rather
 * than a {@link SheetRow}.
 *
 * @example
 * ```ts
 * import { isPlainRow, sheetRow } from "@thomasfosterau/effect-document/Document"
 *
 * isPlainRow(["a", 1]) // true
 * isPlainRow(sheetRow(0, ["a", 1])) // false
 * ```
 */
export const isPlainRow = (row: WorksheetRow): row is PlainRow => globalThis.Array.isArray(row);

/**
 * A filter requiring a worksheet's rows to have strictly ascending indexes,
 * a plain row's being one past the row before it.
 */
const rowsAscending = Schema.makeFilter<ReadonlyArray<WorksheetRow>>(
  (rows) =>
    Array.reduce(
      rows,
      { previous: -1, issues: Array.empty<Schema.FilterIssue>() },
      ({ previous, issues }, row, position) => {
        const index = isPlainRow(row) ? previous + 1 : row.index;
        if (index <= previous)
          issues.push({ path: [position], issue: `row ${index} is not after ${previous}` });
        return { previous: index, issues };
      },
    ).issues,
  {
    identifier: "WorksheetRowsAscending",
    title: "rows in ascending index order",
    description:
      "A worksheet's rows have strictly ascending indexes, a plain row's one past the row before it: each row once, in order.",
  },
);

/**
 * How a hidden worksheet is hidden: `"hidden"`, which a user can show again
 * from the app, or `"veryHidden"`, which only a program can (SpreadsheetML's
 * `state`). A shown worksheet's `visibility` is none.
 */
export const SheetVisibility = Schema.Literals(["hidden", "veryHidden"]);
/** How a hidden worksheet is hidden, as a type. */
export type SheetVisibility = typeof SheetVisibility.Type;

/** A rectangular merged-cell range (0-based, inclusive). */
export class MergeRange extends Schema.Class<MergeRange, { readonly brand: unique symbol }>(
  "MergeRange",
)({
  fromRow: Schema.Finite,
  fromCol: Schema.Finite,
  toRow: Schema.Finite,
  toCol: Schema.Finite,
}) {}
/**
 * A review comment: a note a reviewer attached to something, with who
 * wrote it, when, and whether the discussion is resolved. Its `content` is
 * blocks, as a note's is, and `replies` are the comments that answer it, in
 * order, so a thread is one `Comment` with its replies. It is not tied to a
 * place: a {@link CellComment} anchors one to a worksheet cell (and prose
 * comments, will anchor it in a document's text).
 */
export class Comment extends Schema.Class<Comment, { readonly brand: unique symbol }>("Comment")({
  author: optionField(Schema.String),
  initials: optionField(Schema.String),
  date: optionField(Schema.DateFromString),
  resolved: optionField(Schema.Boolean),
  content: BlockArray,
  replies: Schema.Array(Schema.suspend((): Schema.Codec<Comment, CommentEncoded> => Comment)),
}) {}

/**
 * A {@link Comment} anchored to the worksheet cell at 0-based `row` and `col`.
 * A worksheet lists its comments in `comments`, not on the cells, so a
 * cell without one costs nothing; the cell may be blank or beyond the rows the
 * sheet holds, as a note can sit on an empty cell.
 */
export class CellComment extends Schema.Class<CellComment, { readonly brand: unique symbol }>(
  "CellComment",
)({
  row: SheetIndex,
  col: SheetIndex,
  comment: Comment,
}) {}

/**
 * A spreadsheet worksheet: a named, sparse grid of typed cells. `rows` holds
 * only the rows that have cells (or a height), in strictly ascending `index`
 * order, so a sheet's size follows the cells it holds rather than its extent;
 * `denseRows` derives the rectangular grid when a caller wants one. An entry
 * is a {@link SheetRow} or a {@link PlainRow} (its cells alone, standing for
 * the row one past the one before it): read rows through `rowsOf`,
 * `rowIndexes` and `rowCellsOf`, which handle both. A hidden worksheet has a
 * {@link SheetVisibility}; a shown one has none. Its cell comments are
 * `comments`, one {@link CellComment} per commented cell; none for a sheet
 * without any.
 */
export class Worksheet extends Schema.TaggedClass<Worksheet, { readonly brand: unique symbol }>()(
  "Worksheet",
  {
    attr: attrField,
    name: Schema.String,
    columns: Schema.Array(SheetColumn),
    rows: Schema.Array(WorksheetRow).check(rowsAscending),
    merges: Schema.Array(MergeRange),
    visibility: optionField(SheetVisibility),
    comments: optionField(Schema.Array(CellComment)),
  },
) {}

// ============================================================================
// Presentation nodes
// ============================================================================

/** How a shape is flipped: left to right, top to bottom, or both. */
export const ShapeFlip = Schema.Literals(["horizontal", "vertical", "both"]);
export type ShapeFlip = (typeof ShapeFlip)["Type"];

/**
 * Where a shape sits on its slide, in points (72 to an inch) from the slide's
 * top left corner. The box is the shape's before it is flipped, and then
 * turned about its centre.
 */
export class ShapeGeometry extends Schema.Class<ShapeGeometry, { readonly brand: unique symbol }>(
  "ShapeGeometry",
)({
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  /** Degrees clockwise. */
  rotation: optionField(Schema.Finite),
  flip: optionField(ShapeFlip),
}) {}
const geometryField = optionField(ShapeGeometry);

/** A text box shape. */
export class TextBox extends Schema.TaggedClass<TextBox, { readonly brand: unique symbol }>()(
  "TextBox",
  {
    attr: attrField,
    geometry: geometryField,
    content: BlockArray,
  },
) {}
/** A picture shape. */
export class Picture extends Schema.TaggedClass<Picture, { readonly brand: unique symbol }>()(
  "Picture",
  {
    attr: attrField,
    geometry: geometryField,
    src: Schema.String,
    alt: optionField(Schema.String),
  },
) {}
/** A table shape (wraps a prose `Table`). */
export class TableShape extends Schema.TaggedClass<TableShape, { readonly brand: unique symbol }>()(
  "TableShape",
  {
    attr: attrField,
    geometry: geometryField,
    table: Schema.suspend((): Schema.Codec<Table, TableEncoded> => Table),
  },
) {}
/** A layout placeholder shape (title, body, ...). */
export class Placeholder extends Schema.TaggedClass<
  Placeholder,
  { readonly brand: unique symbol }
>()("Placeholder", {
  attr: attrField,
  geometry: geometryField,
  placeholderType: Schema.String,
  idx: optionField(Schema.Finite),
  content: BlockArray,
}) {}

/** Any slide shape. */
export type Shape = TextBox | Picture | TableShape | Placeholder;
export const Shape: Schema.Codec<Shape, ShapeEncoded> = Schema.Union([
  TextBox,
  Picture,
  TableShape,
  Placeholder,
]);

/**
 * A single slide: shapes plus optional speaker notes. A true `hidden` leaves
 * it out of the show, and `section` names the section it is in: adjacent
 * slides of one name are one section.
 */
export class Slide extends Schema.Class<Slide, { readonly brand: unique symbol }>("Slide")({
  attr: attrField,
  layout: optionField(Schema.String),
  hidden: optionField(Schema.Boolean),
  section: optionField(Schema.String),
  shapes: Schema.Array(Shape),
  notes: optionField(BlockArray),
}) {}
/** The size of a deck's slides, in points (72 to an inch). */
export class SlideSize extends Schema.Class<SlideSize, { readonly brand: unique symbol }>(
  "SlideSize",
)({
  width: Schema.Finite,
  height: Schema.Finite,
}) {}
/** A presentation deck: ordered slides plus deck geometry. */
export class SlideShow extends Schema.TaggedClass<SlideShow, { readonly brand: unique symbol }>()(
  "SlideShow",
  {
    attr: attrField,
    size: optionField(SlideSize),
    slides: Schema.Array(Slide),
  },
) {}

// ============================================================================
// Block union
// ============================================================================

/** Any block-level node (prose, spreadsheet, or presentation). */
export type Block =
  | Plain
  | Para
  | LineBlock
  | CodeBlock
  | RawBlock
  | BlockQuote
  | OrderedList
  | BulletList
  | DefinitionList
  | Header
  | HorizontalRule
  | Figure
  | Div
  | Table
  | Worksheet
  | SlideShow;

export const Block: Schema.Codec<Block, BlockEncoded> = Schema.Union([
  Plain,
  Para,
  LineBlock,
  CodeBlock,
  RawBlock,
  BlockQuote,
  OrderedList,
  BulletList,
  DefinitionList,
  Header,
  HorizontalRule,
  Figure,
  Div,
  Table,
  Worksheet,
  SlideShow,
]);
