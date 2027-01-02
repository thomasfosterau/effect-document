/**
 * Markdown to a typed syntax tree, close to
 * [mdast](https://github.com/syntax-tree/mdast): nodes have a `span` in place
 * of `position`, an absent value is an `Option`, and reference links are
 * resolved. Raw HTML and `javascript:` URLs are kept as they are written, so
 * **sanitise what you render**.
 */
import * as Option from "effect/Option";
import type * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { Fail } from "@thomasfosterau/effect-parse/Input";
import type { State } from "@thomasfosterau/effect-parse/Input";
import * as Blocks from "./blocks.ts";
import { Inlines } from "./inlines.ts";
import { settingOr } from "../io/settings.ts";
import type { Settings } from "./settings.ts";
import type { ParseError } from "@thomasfosterau/effect-parse/ParseError";
import * as Parser from "@thomasfosterau/effect-parse/Parser";

// -----------------------------------------------------------------------------
// Nodes
// -----------------------------------------------------------------------------

/**
 * What a node's schema encodes it to: plain JSON, with `null` for an absent
 * value.
 */
export type Encoded<A> =
  A extends Option.Option<infer B>
    ? // oxlint-disable-next-line effect/prefer-option-over-null -- the JSON form, where mdast has `null` for an absent value
      Encoded<B> | null
    : A extends ReadonlyArray<infer B>
      ? ReadonlyArray<Encoded<B>>
      : A extends object
        ? { readonly [K in keyof A]: Encoded<A[K]> }
        : A;

/**
 * The part of the input a node came from: UTF-16 offsets, `end` excluded.
 * What a container's lines start with (`> `, indentation) lies within the
 * spans of nodes that go on over several lines.
 */
export interface Span extends Parser.Span {}

export const Span: Schema.Codec<Span, Encoded<Span>> = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
});

const inlines = Schema.Array(Schema.suspend((): Schema.Codec<Inline, Encoded<Inline>> => Inline));
const blocks = Schema.Array(Schema.suspend((): Schema.Codec<Block, Encoded<Block>> => Block));

/**
 * Text. A soft line break is a `"\n"` in it.
 */
export interface Text {
  readonly type: "text";
  readonly value: string;
  readonly span: Span;
}

export const Text: Schema.Codec<Text, Encoded<Text>> = Schema.Struct({
  type: Schema.Literal("text"),
  value: Schema.String,
  span: Span,
});

/**
 * A hard line break.
 */
export interface Break {
  readonly type: "break";
  readonly span: Span;
}

export const Break: Schema.Codec<Break, Encoded<Break>> = Schema.Struct({
  type: Schema.Literal("break"),
  span: Span,
});

/**
 * A code span.
 */
export interface InlineCode {
  readonly type: "inlineCode";
  readonly value: string;
  readonly span: Span;
}

export const InlineCode: Schema.Codec<InlineCode, Encoded<InlineCode>> = Schema.Struct({
  type: Schema.Literal("inlineCode"),
  value: Schema.String,
  span: Span,
});

/**
 * `*emphasis*`.
 */
export interface Emphasis {
  readonly type: "emphasis";
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Emphasis: Schema.Codec<Emphasis, Encoded<Emphasis>> = Schema.Struct({
  type: Schema.Literal("emphasis"),
  children: inlines,
  span: Span,
});

/**
 * `**strong**`.
 */
export interface Strong {
  readonly type: "strong";
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Strong: Schema.Codec<Strong, Encoded<Strong>> = Schema.Struct({
  type: Schema.Literal("strong"),
  children: inlines,
  span: Span,
});

/**
 * `~~struck through~~`, with the `strikethrough` extension.
 */
export interface Delete {
  readonly type: "delete";
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Delete: Schema.Codec<Delete, Encoded<Delete>> = Schema.Struct({
  type: Schema.Literal("delete"),
  children: inlines,
  span: Span,
});

/**
 * A link, of any kind: inline, by reference, or an autolink.
 */
export interface Link {
  readonly type: "link";
  /** With its escapes and character references replaced, but not percent-encoded. */
  readonly url: string;
  readonly title: Option.Option<string>;
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Link: Schema.Codec<Link, Encoded<Link>> = Schema.Struct({
  type: Schema.Literal("link"),
  url: Schema.String,
  title: Schema.OptionFromNullOr(Schema.String),
  children: inlines,
  span: Span,
});

/**
 * An image.
 */
export interface Image {
  readonly type: "image";
  /** As a {@link Link}'s. */
  readonly url: string;
  readonly title: Option.Option<string>;
  /** The text of its description, without markup. */
  readonly alt: string;
  readonly span: Span;
}

export const Image: Schema.Codec<Image, Encoded<Image>> = Schema.Struct({
  type: Schema.Literal("image"),
  url: Schema.String,
  title: Schema.OptionFromNullOr(Schema.String),
  alt: Schema.String,
  span: Span,
});

/**
 * `[^label]`, with the `footnotes` extension. There is one only where the footnote is defined.
 */
export interface FootnoteReference {
  readonly type: "footnoteReference";
  /** That of its {@link FootnoteDefinition}. */
  readonly identifier: string;
  /** As it was written. */
  readonly label: string;
  readonly span: Span;
}

export const FootnoteReference: Schema.Codec<
  FootnoteReference,
  Encoded<FootnoteReference>
> = Schema.Struct({
  type: Schema.Literal("footnoteReference"),
  identifier: Schema.String,
  label: Schema.String,
  span: Span,
});

/**
 * Raw HTML, as it was written: a block, or a single tag or comment in text.
 */
export interface Html {
  readonly type: "html";
  readonly value: string;
  readonly span: Span;
}

export const Html: Schema.Codec<Html, Encoded<Html>> = Schema.Struct({
  type: Schema.Literal("html"),
  value: Schema.String,
  span: Span,
});

/**
 * Maths in text, `$…$` or `$$…$$`, with the `math` extension.
 */
export interface InlineMath {
  readonly type: "inlineMath";
  /** The TeX as it was written, without the white space around it. */
  readonly value: string;
  readonly span: Span;
}

export const InlineMath: Schema.Codec<InlineMath, Encoded<InlineMath>> = Schema.Struct({
  type: Schema.Literal("inlineMath"),
  value: Schema.String,
  span: Span,
});

/**
 * A paragraph.
 */
export interface Paragraph {
  readonly type: "paragraph";
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Paragraph: Schema.Codec<Paragraph, Encoded<Paragraph>> = Schema.Struct({
  type: Schema.Literal("paragraph"),
  children: inlines,
  span: Span,
});

/**
 * A heading, of either style.
 */
export interface Heading {
  readonly type: "heading";
  /** From 1 to 6. */
  readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const Heading: Schema.Codec<Heading, Encoded<Heading>> = Schema.Struct({
  type: Schema.Literal("heading"),
  depth: Schema.Literals([1, 2, 3, 4, 5, 6]),
  children: inlines,
  span: Span,
});

/**
 * A line across the page: `---`.
 */
export interface ThematicBreak {
  readonly type: "thematicBreak";
  readonly span: Span;
}

export const ThematicBreak: Schema.Codec<ThematicBreak, Encoded<ThematicBreak>> = Schema.Struct({
  type: Schema.Literal("thematicBreak"),
  span: Span,
});

/**
 * A block quote.
 */
export interface Blockquote {
  readonly type: "blockquote";
  readonly children: ReadonlyArray<Block>;
  readonly span: Span;
}

export const Blockquote: Schema.Codec<Blockquote, Encoded<Blockquote>> = Schema.Struct({
  type: Schema.Literal("blockquote"),
  children: blocks,
  span: Span,
});

/**
 * An item of a {@link List}.
 */
export interface ListItem {
  readonly type: "listItem";
  /** Whether a blank line separates two of its children. */
  readonly spread: boolean;
  /** With the `taskListItems` extension, whether a task is done; `None` if it is not a task. */
  readonly checked: Option.Option<boolean>;
  readonly children: ReadonlyArray<Block>;
  readonly span: Span;
}

export const ListItem: Schema.Codec<ListItem, Encoded<ListItem>> = Schema.Struct({
  type: Schema.Literal("listItem"),
  spread: Schema.Boolean,
  checked: Schema.OptionFromNullOr(Schema.Boolean),
  children: blocks,
  span: Span,
});

/**
 * A list.
 */
export interface List {
  readonly type: "list";
  readonly ordered: boolean;
  /** The number of the first item of an ordered list. */
  readonly start: Option.Option<number>;
  /**
   * Whether a blank line separates two of its items. CommonMark calls a list loose, and
   * puts the paragraphs of its items in `<p>`, when it or any of its items is `spread`.
   */
  readonly spread: boolean;
  readonly children: ReadonlyArray<ListItem>;
  readonly span: Span;
}

export const List: Schema.Codec<List, Encoded<List>> = Schema.Struct({
  type: Schema.Literal("list"),
  ordered: Schema.Boolean,
  start: Schema.OptionFromNullOr(Schema.Int),
  spread: Schema.Boolean,
  children: Schema.Array(ListItem),
  span: Span,
});

/**
 * A code block, fenced or indented.
 */
export interface Code {
  readonly type: "code";
  /** The first word of the text after the opening fence. */
  readonly lang: Option.Option<string>;
  /** The rest of that text. */
  readonly meta: Option.Option<string>;
  /** Its lines, without the last line ending. */
  readonly value: string;
  readonly span: Span;
}

export const Code: Schema.Codec<Code, Encoded<Code>> = Schema.Struct({
  type: Schema.Literal("code"),
  lang: Schema.OptionFromNullOr(Schema.String),
  meta: Schema.OptionFromNullOr(Schema.String),
  value: Schema.String,
  span: Span,
});

/**
 * A block of maths between `$$`, with the `math` extension.
 */
export interface Math {
  readonly type: "math";
  /** The TeX as it was written, without the white space around it. */
  readonly value: string;
  readonly span: Span;
}

export const Math: Schema.Codec<Math, Encoded<Math>> = Schema.Struct({
  type: Schema.Literal("math"),
  value: Schema.String,
  span: Span,
});

/**
 * A link reference definition. The first of those with the same `identifier` is the one links use.
 */
export interface Definition {
  readonly type: "definition";
  /** The label with its case folded and its white space collapsed: what definitions are matched by. */
  readonly identifier: string;
  /** As it was written. */
  readonly label: string;
  /** As a {@link Link}'s. */
  readonly url: string;
  readonly title: Option.Option<string>;
  readonly span: Span;
}

export const Definition: Schema.Codec<Definition, Encoded<Definition>> = Schema.Struct({
  type: Schema.Literal("definition"),
  identifier: Schema.String,
  label: Schema.String,
  url: Schema.String,
  title: Schema.OptionFromNullOr(Schema.String),
  span: Span,
});

/**
 * `[^label]: …`, with the `footnotes` extension.
 */
export interface FootnoteDefinition {
  readonly type: "footnoteDefinition";
  /** As a {@link Definition}'s. */
  readonly identifier: string;
  /** As it was written. */
  readonly label: string;
  readonly children: ReadonlyArray<Block>;
  readonly span: Span;
}

export const FootnoteDefinition: Schema.Codec<
  FootnoteDefinition,
  Encoded<FootnoteDefinition>
> = Schema.Struct({
  type: Schema.Literal("footnoteDefinition"),
  identifier: Schema.String,
  label: Schema.String,
  children: blocks,
  span: Span,
});

/**
 * A cell of a {@link TableRow}.
 */
export interface TableCell {
  readonly type: "tableCell";
  readonly children: ReadonlyArray<Inline>;
  readonly span: Span;
}

export const TableCell: Schema.Codec<TableCell, Encoded<TableCell>> = Schema.Struct({
  type: Schema.Literal("tableCell"),
  children: inlines,
  span: Span,
});

/**
 * A row of a {@link Table}.
 */
export interface TableRow {
  readonly type: "tableRow";
  /** No more than the table has columns, but there may be fewer. */
  readonly children: ReadonlyArray<TableCell>;
  readonly span: Span;
}

export const TableRow: Schema.Codec<TableRow, Encoded<TableRow>> = Schema.Struct({
  type: Schema.Literal("tableRow"),
  children: Schema.Array(TableCell),
  span: Span,
});

/**
 * A table, with the `tables` extension.
 */
export interface Table {
  readonly type: "table";
  /** The alignment of each column. */
  readonly align: ReadonlyArray<Option.Option<"left" | "center" | "right">>;
  /** The header row, then the others. */
  readonly children: ReadonlyArray<TableRow>;
  readonly span: Span;
}

export const Table: Schema.Codec<Table, Encoded<Table>> = Schema.Struct({
  type: Schema.Literal("table"),
  align: Schema.Array(Schema.OptionFromNullOr(Schema.Literals(["left", "center", "right"]))),
  children: Schema.Array(TableRow),
  span: Span,
});

/**
 * What text is made of.
 */
export type Inline =
  | Text
  | Break
  | InlineCode
  | InlineMath
  | Emphasis
  | Strong
  | Delete
  | Link
  | Image
  | FootnoteReference
  | Html;

export const Inline: Schema.Codec<Inline, Encoded<Inline>> = Schema.Union([
  Text,
  Break,
  InlineCode,
  InlineMath,
  Emphasis,
  Strong,
  Delete,
  Link,
  Image,
  FootnoteReference,
  Html,
]);

/**
 * What a document, and each container in it, is made of.
 */
export type Block =
  | Paragraph
  | Heading
  | ThematicBreak
  | Blockquote
  | List
  | Code
  | Math
  | Html
  | Definition
  | FootnoteDefinition
  | Table;

export const Block: Schema.Codec<Block, Encoded<Block>> = Schema.Union([
  Paragraph,
  Heading,
  ThematicBreak,
  Blockquote,
  List,
  Code,
  Math,
  Html,
  Definition,
  FootnoteDefinition,
  Table,
]);

/**
 * A document.
 */
export interface Root {
  readonly type: "root";
  readonly children: ReadonlyArray<Block>;
  /** The whole input. */
  readonly span: Span;
}

/**
 * The schema of a document. Its encoded form is plain JSON, for a tree that
 * is stored or sent elsewhere.
 */
export const Root: Schema.Codec<Root, Encoded<Root>> = Schema.Struct({
  type: Schema.Literal("root"),
  children: blocks,
  span: Span,
});

/**
 * Any node of the tree. Tell them apart by `type`.
 */
export type Node = Root | Block | ListItem | TableRow | TableCell | Inline;

// -----------------------------------------------------------------------------
// Parsing
// -----------------------------------------------------------------------------

/**
 * Which extensions to CommonMark are on. Start from {@link commonmark} or
 * {@link gfm}: `{ ...Markdown.gfm, math: true }`.
 */
export interface Extensions {
  /** Tables, with cells between `|`. */
  readonly tables: boolean;
  /** `~text~` and `~~text~~`. */
  readonly strikethrough: boolean;
  /** List items that start with `[ ]` or `[x]`. */
  readonly taskListItems: boolean;
  /** Links from `https://`, `http://` and `ftp://` URLs, `www.` domains and email addresses without `<>`. */
  readonly autolinkLiterals: boolean;
  /** `[^label]` and `[^label]: …`, as on GitHub. They are not in the GFM spec. */
  readonly footnotes: boolean;
  /**
   * Maths as TeX: `$…$` in text, and `$$…$$` in text or as a block. A `$` is
   * text where white space follows the first or precedes the second, or a
   * digit follows the second, so "$5 and $10" has no maths. `\$` is always
   * text. Not in the GFM spec, nor in {@link gfm}.
   */
  readonly math: boolean;
}

/** No extension: plain CommonMark. */
export const commonmark: Extensions = {
  tables: false,
  strikethrough: false,
  taskListItems: false,
  autolinkLiterals: false,
  footnotes: false,
  math: false,
};

/**
 * Every extension but `math`: Markdown as GitHub reads it, except that maths is
 * text and nothing is filtered from raw HTML.
 *
 * @example
 * ```ts
 * import * as Option from "effect/Option"
 * import * as Markdown from "@thomasfosterau/effect-document/Markdown"
 *
 * Markdown.parse("- [x] ~~done~~", { extensions: Option.some(Markdown.gfm) })
 * ```
 */
export const gfm: Extensions = {
  tables: true,
  strikethrough: true,
  taskListItems: true,
  autolinkLiterals: true,
  footnotes: true,
  math: false,
};

/** Options of {@link parser} and {@link parse}. */
export interface ParserOptions {
  /** Defaults to {@link commonmark}. */
  readonly extensions?: Option.Option<Extensions>;
  /**
   * Whether raw HTML makes `html` nodes, as in CommonMark; the default. When
   * `false`, tags and comments are text, and what is between them is Markdown.
   */
  readonly html?: Option.Option<boolean>;
  /**
   * How deep nodes may nest: a child of the root is at depth 1. Defaults to
   * {@link defaultMaxDepth}. Parsing doesn't recurse, so it copes with any
   * depth (`Infinity` turns the limit off), but most programs that walk the
   * tree do, the schemas here included.
   */
  readonly maxDepth?: Option.Option<number>;
  /**
   * The longest input accepted, in UTF-16 code units. Defaults to `Infinity`:
   * parsing takes time in proportion to the input's length.
   */
  readonly maxLength?: Option.Option<number>;
}

/**
 * The `maxDepth` of {@link ParserOptions} unless it is given: 200.
 */
export const defaultMaxDepth = 200;

/**
 * The input is beyond a limit of {@link ParserOptions}: the only way that
 * Markdown fails to parse, as the `cause` of the `ParseError`.
 *
 * @example
 * ```ts
 * import { Option, Result } from "effect"
 * import * as Markdown from "@thomasfosterau/effect-document/Markdown"
 *
 * const result = Markdown.parse("> > > deep", { maxDepth: Option.some(2) })
 * if (Result.isFailure(result)) {
 *   Option.map(result.failure.cause, (error) => error.limit) // Option.some("maxDepth")
 * }
 * ```
 */
export class LimitError extends Schema.TaggedError<
  LimitError,
  { readonly LimitError: unique symbol }
>()("LimitError", {
  /** The option whose limit it is. */
  limit: Schema.Literals(["maxDepth", "maxLength"]),
  /** What that option was. */
  maximum: Schema.Finite,
}) {
  override get message(): string {
    return this.limit === "maxDepth"
      ? `the document nests deeper than maxDepth: ${this.maximum}`
      : `the document is longer than maxLength: ${this.maximum}`;
  }
}

const exceeded = (
  state: State<string>,
  limit: LimitError["limit"],
  maximum: number,
  offset: number,
): Fail => state.failCause("Cut", "Verify", new LimitError({ limit, maximum }), offset);

/**
 * A parser of a whole document, which takes the rest of the input. In a
 * stream it waits for the end, as a definition there can change what comes
 * before it.
 *
 * @example
 * ```ts
 * import { Effect, Option, Stream } from "effect"
 * import * as Markdown from "@thomasfosterau/effect-document/Markdown"
 * import { ParserStream } from "@thomasfosterau/effect-parse"
 *
 * const document = Markdown.parser({
 *   extensions: Option.some(Markdown.gfm),
 *   maxLength: Option.some(1_000_000),
 * })
 *
 * Stream.make("# Tit", "le\n\nText").pipe(
 *   ParserStream.parseAll(document),
 *   Effect.map((root) => root.children.length) // 2
 * )
 * ```
 */
export const parser = (options: ParserOptions = {}): Parser.Parser<Root, LimitError> => {
  const maxDepth = settingOr(options.maxDepth, defaultMaxDepth);
  const maxLength = settingOr(options.maxLength, Infinity);
  const settings: Settings = {
    ...settingOr(options.extensions, commonmark),
    html: settingOr(options.html, true),
    maxDepth,
  };
  return Parser.make((state): Root | Fail => {
    const start = state.pos;
    if (state.end - start > maxLength) return exceeded(state, "maxLength", maxLength, start);
    if (state.partial) return state.incomplete(0);
    // A replacement character is as long as what it replaces, so offsets stay the same
    const input = state.input.replaceAll("\0", "\uFFFD");
    const hasByteOrderMark = start === 0 && input.startsWith("\uFEFF");
    const document = Blocks.parse(input, hasByteOrderMark ? 1 : start, settings);
    if ("tooDeepAt" in document) return exceeded(state, "maxDepth", maxDepth, document.tooDeepAt);
    const { children, footnotes, links, pending } = document;
    const inlineParser = new Inlines(settings, { links, footnotes });
    for (const { depth, out, source } of pending) {
      const tooDeepAt = inlineParser.parse(source, input, depth, out);
      if (tooDeepAt !== undefined) return exceeded(state, "maxDepth", maxDepth, tooDeepAt);
    }
    state.pos = state.end;
    return { type: "root", children, span: { start, end: state.end } };
  }, "markdown");
};

/**
 * Parses a document. It succeeds on any input within the limits of
 * `options`.
 *
 * @example
 * ```ts
 * import { Result } from "effect"
 * import * as Markdown from "@thomasfosterau/effect-document/Markdown"
 *
 * Result.map(Markdown.parse("Hi"), (root) => root.children)
 * // Result.succeed([{
 * //   type: "paragraph",
 * //   children: [{ type: "text", value: "Hi", span: { start: 0, end: 2 } }],
 * //   span: { start: 0, end: 2 }
 * // }])
 * ```
 */
export const parse = (
  input: string,
  options?: ParserOptions,
): Result.Result<Root, ParseError<LimitError>> => Parser.parse(parser(options), input);
