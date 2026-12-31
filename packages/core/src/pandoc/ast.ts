/**
 * Pandoc's document model as JSON (`pandoc -t json`), as schemas: a node is
 * `{ "t": <constructor>, "c": <arguments> }`, and a record with one
 * constructor (`Attr`, a table row) is its arguments as an array.
 */

import * as Schema from "effect/Schema";

/** The `pandoc-types` API version written: Pandoc 3.0 and later read it. */
export const ApiVersion: readonly [number, number, number] = [1, 23, 1];
/** The `pandoc-types` API versions read, by their first two numbers: Pandoc 2.11 and later write them. */
export const ReadableApiVersions: ReadonlyArray<readonly [number, number]> = [
  [1, 22],
  [1, 23],
  [1, 24],
];

/** An identifier, classes and key/value pairs (Pandoc `Attr`). */
export const PandocAttr = Schema.Tuple([
  Schema.String,
  Schema.Array(Schema.String),
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
]);
export type PandocAttr = typeof PandocAttr.Type;

/** A URL and a title (Pandoc `Target`). */
export const PandocTarget = Schema.Tuple([Schema.String, Schema.String]);
export type PandocTarget = typeof PandocTarget.Type;

/** A node whose constructor takes no arguments. */
export type PandocConstant<T extends string> = T extends string ? { readonly t: T } : never;
/** A node: its constructor and arguments (one member of a union for each constructor of `T`). */
export type PandocNode<T extends string, C> = T extends string
  ? { readonly t: T; readonly c: C }
  : never;

/** How a citation renders (Pandoc `CitationMode`). */
export type PandocCitationMode = PandocConstant<
  "AuthorInText" | "SuppressAuthor" | "NormalCitation"
>;
/** One citation of a `Cite` (Pandoc `Citation`). */
export type PandocCitation = {
  readonly citationId: string;
  readonly citationPrefix: ReadonlyArray<PandocInline>;
  readonly citationSuffix: ReadonlyArray<PandocInline>;
  readonly citationMode: PandocCitationMode;
  readonly citationNoteNum: number;
  readonly citationHash: number;
};

/** The inlines that only wrap other inlines. */
export type PandocWrapper =
  | "Emph"
  | "Underline"
  | "Strong"
  | "Strikeout"
  | "Superscript"
  | "Subscript"
  | "SmallCaps";

/** A run of inlines. */
export type PandocInlines = ReadonlyArray<PandocInline>;
/** A sequence of blocks. */
export type PandocBlocks = ReadonlyArray<PandocBlock>;

/** An inline element (Pandoc `Inline`). */
export type PandocInline =
  | PandocNode<"Str", string>
  | PandocNode<PandocWrapper, PandocInlines>
  | PandocNode<
      "Quoted",
      readonly [quoteType: PandocConstant<"SingleQuote" | "DoubleQuote">, content: PandocInlines]
    >
  | PandocNode<"Cite", readonly [citations: ReadonlyArray<PandocCitation>, content: PandocInlines]>
  | PandocNode<"Code", readonly [attr: PandocAttr, text: string]>
  | PandocConstant<"Space" | "SoftBreak" | "LineBreak">
  | PandocNode<
      "Math",
      readonly [mathType: PandocConstant<"DisplayMath" | "InlineMath">, text: string]
    >
  | PandocNode<"RawInline", readonly [format: string, text: string]>
  | PandocNode<
      "Link" | "Image",
      readonly [attr: PandocAttr, content: PandocInlines, target: PandocTarget]
    >
  | PandocNode<"Note", PandocBlocks>
  | PandocNode<"Span", readonly [attr: PandocAttr, content: PandocInlines]>;

/** The start number, style and delimiter of an ordered list (Pandoc `ListAttributes`). */
export type PandocListAttributes = readonly [
  start: number,
  style: PandocConstant<
    | "DefaultStyle"
    | "Example"
    | "Decimal"
    | "LowerRoman"
    | "UpperRoman"
    | "LowerAlpha"
    | "UpperAlpha"
  >,
  delimiter: PandocConstant<"DefaultDelim" | "Period" | "OneParen" | "TwoParens">,
];

/** The alignment of a column or cell (Pandoc `Alignment`). */
export type PandocAlignment = PandocConstant<
  "AlignLeft" | "AlignRight" | "AlignCenter" | "AlignDefault"
>;
/** A column's alignment and width (Pandoc `ColSpec`). */
export type PandocColSpec = readonly [
  align: PandocAlignment,
  width: PandocNode<"ColWidth", number> | PandocConstant<"ColWidthDefault">,
];
/** A caption: a short form for lists of tables and figures, and the full one (Pandoc `Caption`). */
// oxlint-disable-next-line effect/prefer-option-over-null -- the JSON form itself, which writes `null` for no short caption
export type PandocCaption = readonly [short: PandocInlines | null, long: PandocBlocks];
/** A table cell (Pandoc `Cell`). */
export type PandocCell = readonly [
  attr: PandocAttr,
  align: PandocAlignment,
  rowSpan: number,
  colSpan: number,
  content: PandocBlocks,
];
/** A table row (Pandoc `Row`). */
export type PandocRow = readonly [attr: PandocAttr, cells: ReadonlyArray<PandocCell>];
/** A table's head or foot (Pandoc `TableHead`, `TableFoot`). */
export type PandocTableEnd = readonly [attr: PandocAttr, rows: ReadonlyArray<PandocRow>];
/** One body of a table: how many leading columns are headers, its own head rows and its rows (Pandoc `TableBody`). */
export type PandocTableBody = readonly [
  attr: PandocAttr,
  rowHeadColumns: number,
  head: ReadonlyArray<PandocRow>,
  rows: ReadonlyArray<PandocRow>,
];
/** The arguments of a `Table`. */
export type PandocTable = readonly [
  attr: PandocAttr,
  caption: PandocCaption,
  colSpecs: ReadonlyArray<PandocColSpec>,
  head: PandocTableEnd,
  bodies: ReadonlyArray<PandocTableBody>,
  foot: PandocTableEnd,
];

/** A block element (Pandoc `Block`). `Null` was removed in API version 1.23, which added `Figure`. */
export type PandocBlock =
  | PandocNode<"Plain" | "Para", PandocInlines>
  | PandocNode<"LineBlock", ReadonlyArray<PandocInlines>>
  | PandocNode<"CodeBlock", readonly [attr: PandocAttr, text: string]>
  | PandocNode<"RawBlock", readonly [format: string, text: string]>
  | PandocNode<"BlockQuote", PandocBlocks>
  | PandocNode<
      "OrderedList",
      readonly [attributes: PandocListAttributes, items: ReadonlyArray<PandocBlocks>]
    >
  | PandocNode<"BulletList", ReadonlyArray<PandocBlocks>>
  | PandocNode<
      "DefinitionList",
      ReadonlyArray<readonly [term: PandocInlines, definitions: ReadonlyArray<PandocBlocks>]>
    >
  | PandocNode<"Header", readonly [level: number, attr: PandocAttr, content: PandocInlines]>
  | PandocConstant<"HorizontalRule" | "Null">
  | PandocNode<"Table", PandocTable>
  | PandocNode<"Figure", readonly [attr: PandocAttr, caption: PandocCaption, content: PandocBlocks]>
  | PandocNode<"Div", readonly [attr: PandocAttr, content: PandocBlocks]>;

/** A metadata value (Pandoc `MetaValue`). */
export type PandocMetaValue =
  | PandocNode<"MetaMap", { readonly [key: string]: PandocMetaValue }>
  | PandocNode<"MetaList", ReadonlyArray<PandocMetaValue>>
  | PandocNode<"MetaBool", boolean>
  | PandocNode<"MetaString", string>
  | PandocNode<"MetaInlines", PandocInlines>
  | PandocNode<"MetaBlocks", PandocBlocks>;

const constant = <const T extends ReadonlyArray<string>>(...tags: T) =>
  Schema.Struct({ t: Schema.Literals(tags) });
const node = <const T extends string, C extends Schema.Top>(tag: T, value: C) =>
  Schema.Struct({ t: Schema.Literal(tag), c: value });

const Inlines = Schema.Array(Schema.suspend((): Schema.Codec<PandocInline> => PandocInline));
const Blocks = Schema.Array(Schema.suspend((): Schema.Codec<PandocBlock> => PandocBlock));

/** One citation of a `Cite` (Pandoc `Citation`). */
export const PandocCitation: Schema.Codec<PandocCitation> = Schema.Struct({
  citationId: Schema.String,
  citationPrefix: Inlines,
  citationSuffix: Inlines,
  citationMode: constant("AuthorInText", "SuppressAuthor", "NormalCitation"),
  citationNoteNum: Schema.Int,
  citationHash: Schema.Int,
});

const linked = Schema.Tuple([PandocAttr, Inlines, PandocTarget]);

/** An inline element (Pandoc `Inline`). */
export const PandocInline: Schema.Codec<PandocInline> = Schema.Union([
  node("Str", Schema.String),
  node("Emph", Inlines),
  node("Underline", Inlines),
  node("Strong", Inlines),
  node("Strikeout", Inlines),
  node("Superscript", Inlines),
  node("Subscript", Inlines),
  node("SmallCaps", Inlines),
  node("Quoted", Schema.Tuple([constant("SingleQuote", "DoubleQuote"), Inlines])),
  node("Cite", Schema.Tuple([Schema.Array(PandocCitation), Inlines])),
  node("Code", Schema.Tuple([PandocAttr, Schema.String])),
  constant("Space"),
  constant("SoftBreak"),
  constant("LineBreak"),
  node("Math", Schema.Tuple([constant("DisplayMath", "InlineMath"), Schema.String])),
  node("RawInline", Schema.Tuple([Schema.String, Schema.String])),
  node("Link", linked),
  node("Image", linked),
  node("Note", Blocks),
  node("Span", Schema.Tuple([PandocAttr, Inlines])),
]);

const Alignment = constant("AlignLeft", "AlignRight", "AlignCenter", "AlignDefault");
const ListAttributes = Schema.Tuple([
  Schema.Int,
  constant(
    "DefaultStyle",
    "Example",
    "Decimal",
    "LowerRoman",
    "UpperRoman",
    "LowerAlpha",
    "UpperAlpha",
  ),
  constant("DefaultDelim", "Period", "OneParen", "TwoParens"),
]);
const Caption = Schema.Tuple([Schema.NullOr(Inlines), Blocks]);
const Rows = Schema.Array(
  Schema.Tuple([
    PandocAttr,
    Schema.Array(Schema.Tuple([PandocAttr, Alignment, Schema.Int, Schema.Int, Blocks])),
  ]),
);
const Table = Schema.Tuple([
  PandocAttr,
  Caption,
  Schema.Array(
    Schema.Tuple([
      Alignment,
      Schema.Union([node("ColWidth", Schema.Finite), constant("ColWidthDefault")]),
    ]),
  ),
  Schema.Tuple([PandocAttr, Rows]),
  Schema.Array(Schema.Tuple([PandocAttr, Schema.Int, Rows, Rows])),
  Schema.Tuple([PandocAttr, Rows]),
]);

/** A block element (Pandoc `Block`). */
export const PandocBlock: Schema.Codec<PandocBlock> = Schema.Union([
  node("Plain", Inlines),
  node("Para", Inlines),
  node("LineBlock", Schema.Array(Inlines)),
  node("CodeBlock", Schema.Tuple([PandocAttr, Schema.String])),
  node("RawBlock", Schema.Tuple([Schema.String, Schema.String])),
  node("BlockQuote", Blocks),
  node("OrderedList", Schema.Tuple([ListAttributes, Schema.Array(Blocks)])),
  node("BulletList", Schema.Array(Blocks)),
  node("DefinitionList", Schema.Array(Schema.Tuple([Inlines, Schema.Array(Blocks)]))),
  node("Header", Schema.Tuple([Schema.Int, PandocAttr, Inlines])),
  constant("HorizontalRule"),
  constant("Null"),
  node("Table", Table),
  node("Figure", Schema.Tuple([PandocAttr, Caption, Blocks])),
  node("Div", Schema.Tuple([PandocAttr, Blocks])),
]);

/** A metadata value (Pandoc `MetaValue`). */
export const PandocMetaValue: Schema.Codec<PandocMetaValue> = Schema.suspend(() =>
  Schema.Union([
    node("MetaMap", Schema.Record(Schema.String, PandocMetaValue)),
    node("MetaList", Schema.Array(PandocMetaValue)),
    node("MetaBool", Schema.Boolean),
    node("MetaString", Schema.String),
    node("MetaInlines", Inlines),
    node("MetaBlocks", Blocks),
  ]),
);

/** A whole document as `pandoc -t json` writes it (Pandoc `Pandoc`). */
export const PandocDocument = Schema.Struct({
  "pandoc-api-version": Schema.Array(Schema.Int),
  meta: Schema.Record(Schema.String, PandocMetaValue),
  blocks: Blocks,
});
export type PandocDocument = typeof PandocDocument.Type;
