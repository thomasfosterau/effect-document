/**
 * The Pandoc JSON reader: `pandoc -t json` output -> a document. The JSON is
 * decoded by the schemas in `ast.ts`, then each node is mapped to its
 * counterpart; what the schema has no place for is reported.
 */

import * as Context from "effect/Context";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  Attributes,
  type Block,
  BlockQuote,
  blocksToText,
  BulletList,
  Citation,
  Cite,
  Code,
  CodeBlock,
  ColSpec,
  DEFAULT_MAX_NESTING_DEPTH,
  DefinitionItem,
  DefinitionList,
  Div,
  document,
  Emph,
  Figure,
  Header,
  HorizontalRule,
  Image,
  type Inline,
  inlinesToText,
  LineBlock,
  LineBreak,
  Link,
  Math as MathInline,
  Note,
  OrderedList,
  Para,
  Plain,
  Quoted,
  RawBlock,
  RawInline,
  SmallCaps,
  SoftBreak,
  Space,
  Span,
  str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  Underline,
} from "../schema/index.ts";
import { type Doc, trustAs } from "../profile/index.ts";
import {
  type Content,
  contentToText,
  text as textContent,
  limitNestingDepth,
  DocumentParseError,
  type ParseErrorCode,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { withText } from "../io/decode.ts";
import { checked, limitSetting, settingOr } from "../io/settings.ts";
import {
  type PandocAlignment,
  type PandocAttr,
  type PandocBlock,
  type PandocBlocks,
  type PandocCaption,
  PandocDocument,
  type PandocInline,
  type PandocInlines,
  type PandocListAttributes,
  type PandocMetaValue,
  type PandocRow,
  type PandocTable,
  type PandocTarget,
  ReadableApiVersions,
} from "./ast.ts";
import { FORMAT, makeNotes, type Notes } from "./notes.ts";
import { Pandoc, type PandocFeature } from "./profile.ts";

/** Options for the Pandoc JSON reader. */
export const PandocReaderOptions = Schema.Struct({
  /** The deepest nesting read; a deeper document fails with a `"LimitExceeded"` error. Default 128. */
  maxDepth: limitSetting,
});
export type PandocReaderOptions = typeof PandocReaderOptions.Type;

const failure = (code: ParseErrorCode, reason: string, cause?: unknown): DocumentParseError =>
  new DocumentParseError({ format: FORMAT, code: Option.some(code), reason, cause });

// ============================================================================
// Nodes
// ============================================================================

/** `text`, unless it is empty. */
const nonEmpty = (text: string): Option.Option<string> =>
  text === "" ? Option.none() : Option.some(text);

const ALIGN: Readonly<Record<PandocAlignment["t"], ColSpec["align"]>> = {
  AlignLeft: Option.some("left"),
  AlignRight: Option.some("right"),
  AlignCenter: Option.some("center"),
  AlignDefault: Option.none(),
};
const alignOf = (align: PandocAlignment) => ALIGN[align.t];

const NUMBER_STYLE: Readonly<Record<PandocListAttributes[1]["t"], OrderedList["numberStyle"]>> = {
  DefaultStyle: Option.none(),
  Example: Option.some("example"),
  Decimal: Option.some("decimal"),
  LowerRoman: Option.some("lower-roman"),
  UpperRoman: Option.some("upper-roman"),
  LowerAlpha: Option.some("lower-alpha"),
  UpperAlpha: Option.some("upper-alpha"),
};

const NUMBER_DELIM: Readonly<Record<PandocListAttributes[2]["t"], OrderedList["numberDelim"]>> = {
  DefaultDelim: Option.none(),
  Period: Option.some("period"),
  OneParen: Option.some("one-paren"),
  TwoParens: Option.some("two-parens"),
};

const CITATION_MODE = {
  AuthorInText: "author-in-text",
  SuppressAuthor: "suppress-author",
  NormalCitation: "normal",
} as const;

/** `n`, unless it is the 1 that Pandoc writes for an unset start or span. */
const unlessOne = (count: number): Option.Option<number> =>
  count === 1 ? Option.none() : Option.some(count);

const targetOf = ([url, title]: PandocTarget) => ({ url, title: nonEmpty(title) });

const isEmptyAttr = ([id, classes, pairs]: PandocAttr): boolean =>
  id === "" && Array.isReadonlyArrayEmpty(classes) && Array.isReadonlyArrayEmpty(pairs);

/** Whether inlines are words and spaces only, so that their text says all they do. */
const isText = (inlines: PandocInlines): boolean =>
  inlines.every((inline) => inline.t === "Str" || inline.t === "Space" || inline.t === "SoftBreak");

/** Metadata as plain data: text, booleans, and lists and records of them. */
type MetaData = string | boolean | ReadonlyArray<MetaData> | { readonly [key: string]: MetaData };

/** The functions that map each kind of node, reporting to `notes`. */
const makeConverter = (notes: Notes) => {
  const attrOf = (attr: PandocAttr): Option.Option<Attributes> => {
    if (isEmptyAttr(attr)) return Option.none();
    const [id, classes, pairs] = attr;
    const data = Record.fromEntries(pairs);
    if (Record.size(data) < pairs.length) notes.add("duplicateAttribute");
    return Option.some(
      Attributes.make({
        id: nonEmpty(id),
        classes: Option.filter(Option.some(classes), Array.isReadonlyArrayNonEmpty),
        data: Option.filter(Option.some(data), (value) => !Record.isEmptyRecord(value)),
      }),
    );
  };

  const inlines = (content: PandocInlines): ReadonlyArray<Inline> => content.map(inline);
  const blocks = (content: PandocBlocks): ReadonlyArray<Block> => content.flatMap(block);

  const inline: (node: PandocInline) => Inline = Match.type<PandocInline>().pipe(
    Match.withReturnType<Inline>(),
    Match.discriminatorsExhaustive("t")({
      Str: ({ c: character }) => str(character),
      Emph: ({ c: pandocInlines }) => new Emph({ content: inlines(pandocInlines) }),
      Underline: ({ c: pandocInlines }) => new Underline({ content: inlines(pandocInlines) }),
      Strong: ({ c: pandocInlines }) => new Strong({ content: inlines(pandocInlines) }),
      Strikeout: ({ c: pandocInlines }) => new Strikeout({ content: inlines(pandocInlines) }),
      Superscript: ({ c: pandocInlines }) => new Superscript({ content: inlines(pandocInlines) }),
      Subscript: ({ c: pandocInlines }) => new Subscript({ content: inlines(pandocInlines) }),
      SmallCaps: ({ c: pandocInlines }) => new SmallCaps({ content: inlines(pandocInlines) }),
      Quoted: ({ c: [type, content] }) =>
        new Quoted({
          quoteType: type.t === "SingleQuote" ? "single" : "double",
          content: inlines(content),
        }),
      Cite: ({ c: [citations, content] }) =>
        new Cite({
          citations: citations.map(
            (citation) =>
              new Citation({
                id: citation.citationId,
                mode: CITATION_MODE[citation.citationMode.t],
                prefix: inlines(citation.citationPrefix),
                suffix: inlines(citation.citationSuffix),
              }),
          ),
          content: inlines(content),
        }),
      Code: ({ c: [attr, text] }) => new Code({ attr: attrOf(attr), text }),
      Space: () => new Space(),
      SoftBreak: () => new SoftBreak(),
      LineBreak: () => new LineBreak(),
      Math: ({ c: [type, text] }) =>
        new MathInline({ mathType: type.t === "InlineMath" ? "inline" : "display", text }),
      RawInline: ({ c: [format, text] }) => new RawInline({ format, text }),
      Link: ({ c: [attr, content, target] }) =>
        new Link({ attr: attrOf(attr), content: inlines(content), target: targetOf(target) }),
      Image: ({ c: [attr, alt, target] }) =>
        new Image({ attr: attrOf(attr), alt: inlines(alt), target: targetOf(target) }),
      Note: ({ c: pandocBlocks }) => new Note({ content: blocks(pandocBlocks) }),
      Span: ({ c: [attr, content] }) => new Span({ attr: attrOf(attr), content: inlines(content) }),
    }),
  );

  /** A caption's blocks; its short form has no counterpart. */
  const captionOf = ([short, long]: PandocCaption): PandocBlocks => {
    if (short !== null) notes.add("shortCaption");
    return long;
  };

  /** A table's caption, which is one run of inlines here. */
  const tableCaption = (caption: PandocCaption): Option.Option<ReadonlyArray<Inline>> => {
    const [first, ...rest] = captionOf(caption);
    if (first === undefined) return Option.none();
    if (Array.isReadonlyArrayEmpty(rest) && (first.t === "Plain" || first.t === "Para"))
      return Option.some(inlines(first.c));
    notes.add("captionText");
    return Option.some([str(blocksToText(blocks([first, ...rest])))]);
  };

  const row = ([, cells]: PandocRow): TableRow =>
    new TableRow({
      cells: cells.map(
        ([attr, align, rowSpan, colSpan, content]) =>
          new TableCell({
            attr: attrOf(attr),
            align: alignOf(align),
            rowSpan: unlessOne(rowSpan),
            colSpan: unlessOne(colSpan),
            content: blocks(content),
          }),
      ),
    });

  const table = ([attr, caption, colSpecs, head, bodies, foot]: PandocTable): Table => {
    const rows = [
      ...head[1],
      ...bodies.flatMap(([, , own, body]) => [...own, ...body]),
      ...foot[1],
    ];
    const plain =
      bodies.length <= 1 &&
      bodies.every(
        ([bodyAttr, headColumns, own]) =>
          isEmptyAttr(bodyAttr) && headColumns === 0 && Array.isReadonlyArrayEmpty(own),
      ) &&
      isEmptyAttr(head[0]) &&
      isEmptyAttr(foot[0]) &&
      rows.every(([rowAttr]) => isEmptyAttr(rowAttr));
    if (!plain) notes.add("tableStructure");
    return new Table({
      attr: attrOf(attr),
      caption: tableCaption(caption),
      colSpecs: colSpecs.map(
        ([align, width]) =>
          new ColSpec({
            align: alignOf(align),
            width: width.t === "ColWidth" ? Option.some(width.c) : Option.none(),
          }),
      ),
      head: head[1].map(row),
      body: bodies.flatMap(([, , own, body]) => [...own, ...body].map(row)),
      foot: foot[1].map(row),
    });
  };

  /** A code block, whose first class is its language. */
  const codeBlock = ([id, classes, pairs]: PandocAttr, text: string): CodeBlock =>
    new CodeBlock({
      attr: attrOf([id, classes.slice(1), pairs]),
      text,
      language: Array.head(classes),
    });

  const heading = (level: number, attr: PandocAttr, content: PandocInlines): Header => {
    const kept = Math.min(6, Math.max(1, level));
    if (kept !== level) notes.add("headingLevel");
    return new Header({ level: kept, attr: attrOf(attr), content: inlines(content) });
  };

  const block: (node: PandocBlock) => ReadonlyArray<Block> = Match.type<PandocBlock>().pipe(
    Match.withReturnType<ReadonlyArray<Block>>(),
    Match.discriminatorsExhaustive("t")({
      Plain: ({ c: pandocInlines }) => [new Plain({ content: inlines(pandocInlines) })],
      Para: ({ c: pandocInlines }) => [new Para({ content: inlines(pandocInlines) })],
      LineBlock: ({ c: pandocInlineses }) => [
        new LineBlock({ lines: pandocInlineses.map(inlines) }),
      ],
      CodeBlock: ({ c: [attr, text] }) => [codeBlock(attr, text)],
      RawBlock: ({ c: [format, text] }) => [new RawBlock({ format, text })],
      BlockQuote: ({ c: pandocBlocks }) => [new BlockQuote({ content: blocks(pandocBlocks) })],
      OrderedList: ({ c: [[start, style, delim], items] }) => [
        new OrderedList({
          start: unlessOne(start),
          numberStyle: NUMBER_STYLE[style.t],
          numberDelim: NUMBER_DELIM[delim.t],
          items: items.map(blocks),
        }),
      ],
      BulletList: ({ c: pandocBlockses }) => [
        new BulletList({ items: pandocBlockses.map(blocks) }),
      ],
      DefinitionList: ({ c: coefficients }) => [
        new DefinitionList({
          items: coefficients.map(
            ([term, definitions]) =>
              new DefinitionItem({ term: inlines(term), definitions: definitions.map(blocks) }),
          ),
        }),
      ],
      Header: ({ c: [level, attr, content] }) => [heading(level, attr, content)],
      HorizontalRule: () => [new HorizontalRule()],
      Null: () => [],
      Table: ({ c: pandocTable }) => [table(pandocTable)],
      Figure: ({ c: [attr, caption, content] }) => [
        new Figure({
          attr: attrOf(attr),
          caption: blocks(captionOf(caption)),
          content: blocks(content),
        }),
      ],
      Div: ({ c: [attr, content] }) => [new Div({ attr: attrOf(attr), content: blocks(content) })],
    }),
  );

  /** A metadata value as plain data; formatted text is its text. */
  const metaValue: (value: PandocMetaValue) => MetaData = Match.type<PandocMetaValue>().pipe(
    Match.withReturnType<MetaData>(),
    Match.discriminatorsExhaustive("t")({
      MetaMap: ({ c: current }) => Record.map(current, metaValue),
      MetaList: ({ c: pandocMetaValues }) => pandocMetaValues.map(metaValue),
      MetaBool: ({ c: flag }) => flag,
      MetaString: ({ c: character }) => character,
      MetaInlines: ({ c: pandocInlines }) => {
        if (!isText(pandocInlines)) notes.add("metadataText");
        return inlinesToText(inlines(pandocInlines));
      },
      MetaBlocks: ({ c: pandocBlocks }) => {
        const [only] = pandocBlocks;
        const text =
          only === undefined ||
          (pandocBlocks.length === 1 &&
            (only.t === "Para" || only.t === "Plain") &&
            isText(only.c));
        if (!text) notes.add("metadataText");
        return blocksToText(blocks(pandocBlocks));
      },
    }),
  );

  return { block, metaValue };
};

// ============================================================================
// Reading
// ============================================================================

const parseJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const decodeDocument = Schema.decodeUnknownResult(PandocDocument);

/**
 * How deep `json`'s nodes (objects with a `t`) nest, or its arrays and objects
 * where that is more than ten to a node, which no document reaches (a table is
 * the most, with nine). Stops just past `limit`. It keeps its own stack, so a hostile
 * document can't overflow the decoder's before it is refused.
 */
const jsonDepth = (json: unknown, limit: number): number => {
  interface Frame {
    readonly value: object;
    readonly nodes: number;
    readonly levels: number;
  }
  const stack: Array<Frame> = [];
  let deepest = 0;
  const push = (value: unknown, nodes: number, levels: number) => {
    if (Predicate.isObjectKeyword(value)) stack.push({ value, nodes, levels });
  };
  push(json, 0, 0);
  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    const nodes = frame.nodes + ("t" in frame.value ? 1 : 0);
    deepest = Math.max(deepest, nodes, Math.floor(frame.levels / 10));
    if (deepest > limit) return deepest;
    for (const child of Object.values(frame.value)) push(child, nodes, frame.levels + 1);
  }
  return deepest;
};

/** Whether `json` has the three members of a Pandoc document, of the right kinds. */
export const isPandocJson = (
  json: unknown,
): json is { readonly "pandoc-api-version": ReadonlyArray<unknown> } =>
  Predicate.isObject(json) &&
  globalThis.Array.isArray(json["pandoc-api-version"]) &&
  Predicate.isObject(json["meta"]) &&
  globalThis.Array.isArray(json["blocks"]);

/** Whether the reader takes `version` (see {@link ReadableApiVersions}). */
export const isReadableVersion = (version: ReadonlyArray<unknown>): boolean =>
  ReadableApiVersions.some(([major, minor]) => version[0] === major && version[1] === minor);

const checkedJson = (
  content: Content,
  maxDepth: number,
): Result.Result<unknown, DocumentParseError> =>
  parseJson(contentToText(content).replace(/^\uFEFF/, "")).pipe(
    Result.mapError((cause) => failure("MalformedText", "The input is not JSON", cause)),
    Result.flatMap((json) => {
      if (!isPandocJson(json))
        return Result.fail(
          failure(
            "WrongFormat",
            `The JSON is not a Pandoc document: it needs "pandoc-api-version", "meta" and "blocks"`,
          ),
        );
      const version = json["pandoc-api-version"];
      if (!isReadableVersion(version))
        return Result.fail(
          failure(
            "Unsupported",
            `Pandoc API version ${version.join(".")} is not supported (${ReadableApiVersions.map((values) => values.join(".")).join(", ")} are)`,
          ),
        );
      // two more for the leaf nodes (an alignment, a quote type) of the deepest block
      return jsonDepth(json, maxDepth + 2) > maxDepth + 2
        ? Result.fail(
            failure("LimitExceeded", `Document nests more than ${maxDepth} levels deep (maxDepth)`),
          )
        : Result.succeed(json);
    }),
  );

/**
 * `run`, whose only throw is a stack overflow: a caller who raises `maxDepth`
 * can admit a document deeper than the recursion below holds.
 */
const withinStack = <A>(run: () => A): Effect.Effect<A, DocumentParseError> =>
  Effect.try({
    try: run,
    catch: (cause) =>
      failure("LimitExceeded", "Document nests too deep for the stack; lower maxDepth", cause),
  });

const readPandoc = (content: Content, maxDepth: number) =>
  Effect.gen(function* () {
    const json = yield* Effect.fromResult(checkedJson(content, maxDepth));
    const decoded = yield* withinStack(() => decodeDocument(json));
    const pandoc = yield* Effect.fromResult(
      Result.mapError(decoded, (cause) =>
        failure(
          "MalformedText",
          `The JSON is not a valid Pandoc document: ${cause.message}`,
          cause,
        ),
      ),
    );
    const notes = makeNotes("read");
    const doc = yield* withinStack(() => {
      const { block, metaValue } = makeConverter(notes);
      const meta = Record.map(pandoc.meta, metaValue);
      const blocks = pandoc.blocks.flatMap((pandocBlock, index) => {
        notes.at(index);
        return block(pandocBlock);
      });
      return trustAs<PandocFeature>(document(blocks, meta));
    });
    yield* limitNestingDepth(FORMAT, doc, maxDepth);
    yield* notes.log;

    return doc;
  });

/** Create a Pandoc JSON Reader. */
export const makePandocReader = (given: PandocReaderOptions = {}): Reader<PandocFeature> => {
  const options = checked(PandocReaderOptions, given);
  const maxDepth = settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH);
  return makeReader({
    format: FORMAT,
    profile: Pandoc,
    readStream: Option.none(),
    read: (content): Effect.Effect<Doc<PandocFeature>, DocumentParseError> =>
      withText(FORMAT, content, (source) => readPandoc(textContent(source), maxDepth)),
  });
};

/** A Pandoc JSON reader, as a service: a program that depends on it can have one provided. */
export class PandocReader extends Context.Service<PandocReader, Reader<PandocFeature>>()(
  "@thomasfosterau/effect-document/PandocReader",
) {
  /** The Pandoc JSON reader with its default options. */
  static readonly layer = Layer.sync(PandocReader, () => makePandocReader());

  /** A Pandoc JSON reader with `options`. */
  static readonly layerWith = (options: PandocReaderOptions): Layer.Layer<PandocReader> =>
    Layer.sync(PandocReader, () => makePandocReader(options));
}
