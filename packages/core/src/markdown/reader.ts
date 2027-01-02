/** The Markdown reader: the syntax tree of `Markdown.ts` -> a document. */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  type Block,
  BlockQuote,
  BulletList,
  Code,
  CodeBlock,
  ColSpec,
  DEFAULT_MAX_NESTING_DEPTH,
  document,
  Emph,
  Header,
  HorizontalRule,
  Image,
  type Inline,
  LineBreak,
  Link,
  Math as MathInline,
  Note,
  OrderedList,
  Para,
  Plain,
  RawBlock,
  RawInline,
  SoftBreak,
  str,
  Strikeout,
  Strong,
  Table,
  TableCell,
  TableRow,
} from "../schema/index.ts";
import { type Doc, type Profile, trustAs } from "../profile/index.ts";
import { DocumentParseError, limitNestingDepth, makeReader, type Reader } from "../io/index.ts";
import { withText } from "../io/decode.ts";
import { checked, limitSetting, setting, settingOr } from "../io/settings.ts";
import * as Tree from "./Markdown.ts";
import { type Issues, logIssues, note } from "./notes.ts";
import { CommonMark, Gfm, type GfmFeature } from "./profile.ts";

/** Options for the Markdown readers. */
export const MarkdownReaderOptions = Schema.Struct({
  /**
   * Whether raw HTML is read as `RawBlock` and `RawInline`, the default. When
   * `false`, tags and comments are text, and what is between them is Markdown.
   */
  html: setting(Schema.Boolean),
  /** The deepest nesting read; a deeper document fails with a `"LimitExceeded"` error. Default 128. */
  maxDepth: limitSetting,
  /** The longest input read, in UTF-16 code units. No limit by default: reading takes time in proportion to it. */
  maxLength: limitSetting,
  /**
   * How much longer than the input the document may be, in UTF-16 code units,
   * for a footnote or a link's definition used many times over. Default 10,000,000.
   */
  maxRepeated: limitSetting,
});
export type MarkdownReaderOptions = typeof MarkdownReaderOptions.Type;

export const DEFAULT_MAX_REPEATED = 10_000_000;

/** The `"☐ "` or `"☒ "` a task starts with, which the writers turn back into `[ ]` and `[x]`. */
export const TASK = { open: "☐ ", done: "☒ " } as const;

interface Limits {
  readonly maxDepth: number;
  readonly maxRepeated: number;
}

/** How one text is read into blocks. */
export interface BlockSettings extends Limits {
  /** The format that its errors name. */
  readonly format: string;
  readonly extensions: Tree.Extensions;
  readonly html: Option.Option<boolean>;
  readonly maxLength: Option.Option<number>;
  /** What could not be kept is counted here. */
  readonly issues: Issues;
  /** The address an image has in the document. */
  readonly imageUrl: (url: string) => string;
}

/** A limit met while converting, which ends the read. */
type Limit = keyof Limits;

/** Runs of text with a `SoftBreak` at each of its line endings. */
const textInlines = (value: string): ReadonlyArray<Inline> => {
  const inlines: globalThis.Array<Inline> = [];
  value.split("\n").forEach((line, index) => {
    if (index > 0) inlines.push(new SoftBreak());
    if (line !== "") inlines.push(str(line));
  });
  return inlines;
};

/** Maps the syntax tree of one `input`, which its spans point into. */
class Converter {
  /** The limit that was met, once one is: what is converted after it is dropped. */
  exceeded: Option.Option<Limit> = Option.none();
  private readonly footnotes = new Map<string, Tree.FootnoteDefinition>();
  /** The footnotes being converted, outermost first. */
  private readonly within = new Set<string>();
  private readonly used = new Set<string>();
  repeated = 0;
  private depth = 0;

  private readonly input: string;
  private readonly options: BlockSettings;

  constructor(input: string, options: BlockSettings) {
    this.input = input;
    this.options = options;
  }

  root({ children }: Tree.Root): ReadonlyArray<Block> {
    this.define(children);
    return this.blocks(children);
  }

  /** Gathers the footnotes, which can be defined in any container; the first of a label counts. */
  private define(children: ReadonlyArray<Tree.Block>): void {
    const pending: Array<Tree.Block | Tree.ListItem> = [...children];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (node.type === "footnoteDefinition") {
        const known = this.footnotes.get(node.identifier);
        if (known === undefined || known.span.start > node.span.start)
          this.footnotes.set(node.identifier, node);
      }
      if (
        node.type === "footnoteDefinition" ||
        node.type === "blockquote" ||
        node.type === "listItem" ||
        node.type === "list"
      )
        for (const child of node.children) pending.push(child);
    }
  }

  /** Counts `length` more characters that the document has and the input hasn't. */
  private repeat(length: number): void {
    this.repeated += Math.max(0, length);
    if (this.repeated > this.options.maxRepeated) this.exceed("maxRepeated");
  }

  private exceed(limit: Limit): void {
    if (Option.isNone(this.exceeded)) this.exceeded = Option.some(limit);
  }

  private nested<Child, Node>(
    children: ReadonlyArray<Child>,
    convert: (child: Child) => ReadonlyArray<Node>,
  ): ReadonlyArray<Node> {
    if (this.depth >= this.options.maxDepth) this.exceed("maxDepth");
    if (Option.isSome(this.exceeded)) return [];
    this.depth += 1;
    const nodes = children.flatMap(convert);
    this.depth -= 1;
    return nodes;
  }

  private blocks(children: ReadonlyArray<Tree.Block>): ReadonlyArray<Block> {
    return this.nested(children, this.block);
  }

  private inlines(children: ReadonlyArray<Tree.Inline>): ReadonlyArray<Inline> {
    return this.nested(children, this.inline);
  }

  private readonly block: (node: Tree.Block) => ReadonlyArray<Block> =
    Match.type<Tree.Block>().pipe(
      Match.withReturnType<ReadonlyArray<Block>>(),
      Match.discriminatorsExhaustive("type")({
        paragraph: ({ children }) => [new Para({ content: this.inlines(children) })],
        heading: ({ depth, children }) => [
          new Header({ level: depth, content: this.inlines(children) }),
        ],
        thematicBreak: () => [new HorizontalRule()],
        blockquote: ({ children }) => [new BlockQuote({ content: this.blocks(children) })],
        list: (list) => [this.list(list)],
        code: ({ lang, meta, value }) => {
          if (Option.isSome(meta)) note(this.options.issues, "codeInfo");
          return [new CodeBlock({ language: lang, text: value })];
        },
        math: ({ value }) => [
          new Para({ content: [new MathInline({ mathType: "display", text: value })] }),
        ],
        html: ({ value }) => [new RawBlock({ format: "html", text: value })],
        // used where a link or a footnote refers to them
        definition: () => [],
        footnoteDefinition: () => [],
        table: (table) => [this.table(table)],
      }),
    );

  private list(list: Tree.List): Block {
    const isLoose = list.spread || list.children.some(({ spread }) => spread);
    const items = list.children.map((item) => this.item(item, isLoose));
    if (!list.ordered) return new BulletList({ items });
    // the tree doesn't say which delimiter follows the number
    const marker = /^\s*\d+(.)/.exec(this.input.slice(list.span.start, list.span.start + 16));
    return new OrderedList({
      start: Option.filter(list.start, (start) => start !== 1),
      numberDelim: marker?.[1] === ")" ? Option.some("one-paren") : Option.none(),
      items,
    });
  }

  private item({ checked: isDone, children }: Tree.ListItem, isLoose: boolean) {
    const blocks = this.blocks(children).map((block) =>
      !isLoose && Predicate.isTagged(block, "Para") ? new Plain({ content: block.content }) : block,
    );
    if (Option.isNone(isDone)) return blocks;
    const box = str(isDone.value ? TASK.done : TASK.open);
    const [first, ...rest] = blocks;
    if (first !== undefined && Predicate.isTagged(first, "Plain"))
      return [new Plain({ content: [box, ...first.content] }), ...rest];
    return first !== undefined && Predicate.isTagged(first, "Para")
      ? [new Para({ content: [box, ...first.content] }), ...rest]
      : [new Plain({ content: [box] }), ...blocks];
  }

  private table({ align, children }: Tree.Table): Block {
    const [head, ...body] = children.map(
      (row) =>
        new TableRow({
          // a row may leave out its last cells
          cells: align.map((_, index) => {
            const content = this.inlines(row.children[index]?.children ?? []);
            return new TableCell({
              content: Array.isReadonlyArrayNonEmpty(content) ? [new Plain({ content })] : [],
            });
          }),
        }),
    );
    // Markdown can't leave the head out, only leave it empty
    const hasHead =
      head?.cells.some(({ content }) => Array.isReadonlyArrayNonEmpty(content)) ?? false;
    return new Table({
      colSpecs: align.map((side) => new ColSpec({ align: side })),
      head: head !== undefined && hasHead ? [head] : [],
      body,
      foot: [],
    });
  }

  private readonly inline: (node: Tree.Inline) => ReadonlyArray<Inline> =
    Match.type<Tree.Inline>().pipe(
      Match.withReturnType<ReadonlyArray<Inline>>(),
      Match.discriminatorsExhaustive("type")({
        text: ({ value }) => textInlines(value),
        break: () => [new LineBreak()],
        inlineCode: ({ value }) => [new Code({ text: value })],
        inlineMath: ({ value, span }) => [
          new MathInline({
            mathType: this.input.startsWith("$$", span.start) ? "display" : "inline",
            text: value,
          }),
        ],
        emphasis: ({ children }) => [new Emph({ content: this.inlines(children) })],
        strong: ({ children }) => [new Strong({ content: this.inlines(children) })],
        delete: ({ children }) => [new Strikeout({ content: this.inlines(children) })],
        link: ({ url, title, children, span }) => {
          this.repeatTarget(url, title, span);
          return [new Link({ target: { url, title }, content: this.inlines(children) })];
        },
        image: ({ url, title, alt, span }) => {
          this.repeatTarget(url, title, span);
          return [
            new Image({
              target: { url: this.options.imageUrl(url), title },
              alt: alt === "" ? [] : [str(alt)],
            }),
          ];
        },
        footnoteReference: ({ identifier }) => this.footnote(identifier),
        // the only way to break a line in a table's cell
        html: ({ value }) => [
          /^<br\s*\/?>$/i.test(value)
            ? new LineBreak()
            : new RawInline({ format: "html", text: value }),
        ],
      }),
    );

  private repeatTarget(url: string, title: Option.Option<string>, { start, end }: Tree.Span): void {
    this.repeat(url.length + Option.getOrElse(title, () => "").length - (end - start));
  }

  private footnote(identifier: string): ReadonlyArray<Inline> {
    const definition = this.footnotes.get(identifier);
    if (definition === undefined) return [];
    if (this.within.has(identifier)) {
      note(this.options.issues, "noteInItself");
      return [];
    }
    if (this.used.has(identifier)) this.repeat(definition.span.end - definition.span.start);
    this.used.add(identifier);
    this.within.add(identifier);
    const content = this.blocks(definition.children);
    this.within.delete(identifier);
    return [new Note({ content })];
  }
}

const exceeded = (format: string, reason: string, cause?: unknown): DocumentParseError =>
  new DocumentParseError({ format, code: Option.some("LimitExceeded"), reason, cause });

/** The blocks of one text, and how much longer than it they are for what is used many times over. */
export const readBlocks = (
  input: string,
  settings: BlockSettings,
): Result.Result<
  { readonly blocks: ReadonlyArray<Block>; readonly repeated: number },
  DocumentParseError
> => {
  const { format, extensions, html, maxLength, maxDepth, maxRepeated } = settings;
  const tooDeep = `Document nests more than ${maxDepth} levels deep (maxDepth)`;
  const root = Result.mapError(
    Tree.parse(input, {
      extensions: Option.some(extensions),
      html,
      maxLength,
      // a list is two deep here and its item none
      maxDepth: Option.some(2 * maxDepth + 1),
    }),
    (cause) =>
      exceeded(
        format,
        Option.match(cause.cause, {
          onNone: () => cause.message,
          onSome: ({ limit, maximum }) =>
            limit === "maxDepth"
              ? tooDeep
              : `Document is longer than ${maximum} characters (maxLength)`,
        }),
        cause,
      ),
  );
  return Result.flatMap(root, (tree) => {
    const converter = new Converter(input, settings);
    const blocks = converter.root(tree);
    return Option.match(converter.exceeded, {
      onNone: () => Result.succeed({ blocks, repeated: converter.repeated }),
      onSome: (limit) =>
        Result.fail(
          exceeded(
            format,
            limit === "maxDepth"
              ? tooDeep
              : `Footnotes and links repeat more than ${maxRepeated} characters (maxRepeated)`,
          ),
        ),
    });
  });
};

/** A reader of the dialect with `extensions`, whose documents are in `profile`. */
const readerOf =
  <F extends GfmFeature>(format: string, profile: Profile<F>, extensions: Tree.Extensions) =>
  (given: MarkdownReaderOptions = {}): Reader<F> => {
    const options = checked(MarkdownReaderOptions, given);
    const maxDepth = settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH);
    const read = Effect.fnUntraced(function* (input: string) {
      const issues: Issues = new Map();
      const { blocks } = yield* Effect.fromResult(
        readBlocks(input, {
          format,
          extensions,
          html: options.html ?? Option.none(),
          maxLength: options.maxLength ?? Option.none(),
          maxDepth,
          maxRepeated: settingOr(options.maxRepeated, DEFAULT_MAX_REPEATED),
          issues,
          imageUrl: (url) => url,
        }),
      );
      const doc: Doc<F> = trustAs(document(blocks));
      yield* logIssues(format, "read", issues);

      return yield* limitNestingDepth(format, doc, maxDepth);
    });
    return makeReader({
      format,
      profile,
      readStream: Option.none(),
      read: (content) => withText(format, content, read),
    });
  };

/** What GitHub reads as Markdown. */
export const github: Tree.Extensions = { ...Tree.gfm, math: true };

/** Create a reader of Markdown as GitHub renders it: with tables, strikeout, task lists, bare links, footnotes and maths. */
export const makeMarkdownReader = readerOf("markdown", Gfm, github);

/** Create a reader of CommonMark without extensions. */
export const makeCommonMarkReader = readerOf("commonmark", CommonMark, Tree.commonmark);

/** A reader of Markdown as GitHub renders it, as a service: a program that depends on it can have one provided. */
export class MarkdownReader extends Context.Service<MarkdownReader, Reader<GfmFeature>>()(
  "@thomasfosterau/effect-document/MarkdownReader",
) {
  /** The Markdown reader with its default options. */
  static readonly layer = Layer.sync(MarkdownReader, () => makeMarkdownReader());

  /** A Markdown reader with `options`. */
  static readonly layerWith = (options: MarkdownReaderOptions): Layer.Layer<MarkdownReader> =>
    Layer.sync(MarkdownReader, () => makeMarkdownReader(options));
}
