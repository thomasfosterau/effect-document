/** The Pandoc JSON writer: a document -> the JSON `pandoc -f json` reads. */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type Attributes,
  type AttrValue,
  type Block,
  type BlockOf,
  type ColSpec,
  type Doc,
  type Inline,
  type InlineOf,
  isNodeIn,
  type ListNumberDelim,
  type ListNumberStyle,
  makeWriter,
  makeWriterTag,
  type Meta,
  type Table,
  type TableRow,
  type Target,
  text,
  type Writer,
} from "../index.ts";
import {
  ApiVersion,
  type PandocAttr,
  type PandocBlock,
  type PandocBlocks,
  type PandocColSpec,
  type PandocDocument,
  type PandocInline,
  type PandocInlines,
  type PandocListAttributes,
  type PandocMetaValue,
  type PandocRow,
  type PandocTarget,
} from "./ast.ts";
import { FORMAT, makeNotes, type Notes } from "./notes.ts";
import { Pandoc, type PandocFeature } from "./profile.ts";

const NO_ATTR: PandocAttr = ["", [], []];

const ALIGN = {
  left: { t: "AlignLeft" },
  right: { t: "AlignRight" },
  center: { t: "AlignCenter" },
  default: { t: "AlignDefault" },
} as const;
const alignOf = (align: Option.Option<keyof typeof ALIGN>) =>
  ALIGN[Option.getOrElse(align, () => "default" as const)];

const NUMBER_STYLE = {
  default: "DefaultStyle",
  example: "Example",
  decimal: "Decimal",
  "lower-roman": "LowerRoman",
  "upper-roman": "UpperRoman",
  "lower-alpha": "LowerAlpha",
  "upper-alpha": "UpperAlpha",
} as const satisfies Record<ListNumberStyle, PandocListAttributes[1]["t"]>;

const NUMBER_DELIM = {
  default: "DefaultDelim",
  period: "Period",
  "one-paren": "OneParen",
  "two-parens": "TwoParens",
} as const satisfies Record<ListNumberDelim, PandocListAttributes[2]["t"]>;

const CITATION_MODE = {
  "author-in-text": "AuthorInText",
  "suppress-author": "SuppressAuthor",
  normal: "NormalCitation",
} as const;

/** A count as the integer JSON needs, 1 when unset or not a number. */
const intOf = (n: Option.Option<number>): number =>
  Option.match(Option.filter(n, Number.isFinite), { onNone: () => 1, onSome: Math.round });
/** A span, which covers at least its own cell. */
const spanOf = (n: Option.Option<number>): number => Math.max(1, intOf(n));

const targetOf = (target: Target): PandocTarget => [
  target.url,
  Option.getOrElse(target.title, () => ""),
];

const colSpecOf = (spec: ColSpec): PandocColSpec => [
  alignOf(spec.align),
  Option.match(Option.filter(spec.width, Number.isFinite), {
    onNone: () => ({ t: "ColWidthDefault" }) as const,
    onSome: (c) => ({ t: "ColWidth", c }) as const,
  }),
];
const DEFAULT_COL_SPEC: PandocColSpec = [ALIGN.default, { t: "ColWidthDefault" }];

/** How many columns `rows` need: Pandoc drops the cells past the last column a table declares. */
const widthOf = (rows: ReadonlyArray<TableRow>): number => {
  // the rows each column is still covered for by a cell spanning down
  let covered: ReadonlyArray<number> = [];
  let width = 0;
  for (const { cells } of rows) {
    const next = covered.map((n) => Math.max(0, n - 1));
    let col = 0;
    for (const cell of cells) {
      while ((covered[col] ?? 0) > 0) col++;
      const end = col + spanOf(cell.colSpan);
      for (; col < end; col++) next[col] = spanOf(cell.rowSpan) - 1;
    }
    width = Math.max(width, col);
    covered = Array.from(next, (n) => n ?? 0);
  }
  return width;
};

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** The functions that map each kind of node, reporting to `notes`. */
const makeConverter = (notes: Notes) => {
  /** An attribute's value as text; one that isn't text is its JSON. */
  const attrText = (value: AttrValue): string => {
    if (Predicate.isString(value)) return value;
    notes.add("valueText");
    return encodeJson(value);
  };

  const attrOf = (attr: Option.Option<Attributes>): PandocAttr =>
    Option.match(attr, {
      onNone: () => NO_ATTR,
      onSome: ({ id, classes, data }) => [
        Option.getOrElse(id, () => ""),
        Option.getOrElse(classes, () => []),
        Option.match(data, {
          onNone: () => [],
          onSome: (d) => Rec.toEntries(d).map(([k, v]) => [k, attrText(v)] as const),
        }),
      ],
    });

  // a profile-conforming document only contains the profile's node types; any
  // other (in a document handed over with `trustAs`) is dropped
  const inlines = (content: ReadonlyArray<Inline>): PandocInlines =>
    content.filter((n) => isNodeIn(Pandoc, n)).map(inline);
  const blocks = (content: ReadonlyArray<Block>): PandocBlocks =>
    content.filter((n) => isNodeIn(Pandoc, n)).map(block);

  const inline: (node: InlineOf<PandocFeature>) => PandocInline = Match.type<
    InlineOf<PandocFeature>
  >().pipe(
    Match.withReturnType<PandocInline>(),
    Match.tagsExhaustive({
      Str: (n) => ({ t: "Str", c: n.text }),
      Space: () => ({ t: "Space" }),
      SoftBreak: () => ({ t: "SoftBreak" }),
      LineBreak: () => ({ t: "LineBreak" }),
      Emph: (n) => ({ t: "Emph", c: inlines(n.content) }),
      Strong: (n) => ({ t: "Strong", c: inlines(n.content) }),
      Underline: (n) => ({ t: "Underline", c: inlines(n.content) }),
      Strikeout: (n) => ({ t: "Strikeout", c: inlines(n.content) }),
      Superscript: (n) => ({ t: "Superscript", c: inlines(n.content) }),
      Subscript: (n) => ({ t: "Subscript", c: inlines(n.content) }),
      SmallCaps: (n) => ({ t: "SmallCaps", c: inlines(n.content) }),
      Quoted: (n) => ({
        t: "Quoted",
        c: [{ t: n.quoteType === "single" ? "SingleQuote" : "DoubleQuote" }, inlines(n.content)],
      }),
      Cite: (n) => ({
        t: "Cite",
        c: [
          n.citations.map((c) => ({
            citationId: c.id,
            citationPrefix: inlines(c.prefix),
            citationSuffix: inlines(c.suffix),
            citationMode: { t: CITATION_MODE[c.mode] },
            citationNoteNum: 0,
            citationHash: 0,
          })),
          inlines(n.content),
        ],
      }),
      Code: (n) => ({ t: "Code", c: [attrOf(n.attr), n.text] }),
      Math: (n) => ({
        t: "Math",
        c: [{ t: n.mathType === "inline" ? "InlineMath" : "DisplayMath" }, n.text],
      }),
      RawInline: (n) => ({ t: "RawInline", c: [n.format, n.text] }),
      Link: (n) => ({ t: "Link", c: [attrOf(n.attr), inlines(n.content), targetOf(n.target)] }),
      Image: (n) => ({ t: "Image", c: [attrOf(n.attr), inlines(n.alt), targetOf(n.target)] }),
      Note: (n) => ({ t: "Note", c: blocks(n.content) }),
      Span: (n) => ({ t: "Span", c: [attrOf(n.attr), inlines(n.content)] }),
    }),
  );

  /** `list`, in a `Div` with its attributes when it has any: a Pandoc list holds none. */
  const withAttr = (attr: Option.Option<Attributes>, list: PandocBlock): PandocBlock => {
    const [id, classes, pairs] = attrOf(attr);
    if (id === "" && Arr.isReadonlyArrayEmpty(classes) && Arr.isReadonlyArrayEmpty(pairs))
      return list;
    notes.add("listAttributes");
    return { t: "Div", c: [[id, classes, pairs], [list]] };
  };

  const row = ({ cells }: TableRow): PandocRow => [
    NO_ATTR,
    cells.map((cell) => [
      attrOf(cell.attr),
      alignOf(cell.align),
      spanOf(cell.rowSpan),
      spanOf(cell.colSpan),
      blocks(cell.content),
    ]),
  ];

  const table = (n: Table): PandocBlock => {
    // a span ends with its section, so each is measured alone
    const width = Math.max(widthOf(n.head), widthOf(n.body), widthOf(n.foot));
    const missing = Math.max(0, width - n.colSpecs.length);
    return {
      t: "Table",
      c: [
        attrOf(n.attr),
        [
          null,
          Option.toArray(n.caption).map(
            (caption) => ({ t: "Plain", c: inlines(caption) }) as const,
          ),
        ],
        [...n.colSpecs.map(colSpecOf), ...Array.from({ length: missing }, () => DEFAULT_COL_SPEC)],
        [NO_ATTR, n.head.map(row)],
        [[NO_ATTR, 0, [], n.body.map(row)]],
        [NO_ATTR, n.foot.map(row)],
      ],
    };
  };

  const block: (node: BlockOf<PandocFeature>) => PandocBlock = Match.type<
    BlockOf<PandocFeature>
  >().pipe(
    Match.withReturnType<PandocBlock>(),
    Match.tagsExhaustive({
      Plain: (n) => ({ t: "Plain", c: inlines(n.content) }),
      Para: (n) => ({ t: "Para", c: inlines(n.content) }),
      LineBlock: (n) => ({ t: "LineBlock", c: n.lines.map(inlines) }),
      CodeBlock: (n) => {
        const [id, classes, pairs] = attrOf(n.attr);
        return {
          t: "CodeBlock",
          c: [[id, [...Option.toArray(n.language), ...classes], pairs], n.text],
        };
      },
      RawBlock: (n) => ({ t: "RawBlock", c: [n.format, n.text] }),
      BlockQuote: (n) => ({ t: "BlockQuote", c: blocks(n.content) }),
      OrderedList: (n) =>
        withAttr(n.attr, {
          t: "OrderedList",
          c: [
            [
              intOf(n.start),
              { t: NUMBER_STYLE[Option.getOrElse(n.numberStyle, () => "default" as const)] },
              { t: NUMBER_DELIM[Option.getOrElse(n.numberDelim, () => "default" as const)] },
            ],
            n.items.map(blocks),
          ],
        }),
      BulletList: (n) => withAttr(n.attr, { t: "BulletList", c: n.items.map(blocks) }),
      DefinitionList: (n) =>
        withAttr(n.attr, {
          t: "DefinitionList",
          c: n.items.map((item) => [inlines(item.term), item.definitions.map(blocks)] as const),
        }),
      Header: (n) => ({ t: "Header", c: [n.level, attrOf(n.attr), inlines(n.content)] }),
      HorizontalRule: () => ({ t: "HorizontalRule" }),
      Figure: (n) => ({
        t: "Figure",
        c: [attrOf(n.attr), [null, blocks(n.caption)], blocks(n.content)],
      }),
      Div: (n) => ({ t: "Div", c: [attrOf(n.attr), blocks(n.content)] }),
      Table: table,
    }),
  );

  /** A metadata value; none for one that says nothing. */
  const metaValue = (value: unknown): Option.Option<PandocMetaValue> => {
    if (Predicate.isNullish(value)) return Option.none();
    if (Predicate.isString(value)) return Option.some({ t: "MetaString", c: value });
    if (Predicate.isBoolean(value)) return Option.some({ t: "MetaBool", c: value });
    if (Array.isArray(value))
      return Option.some({ t: "MetaList", c: Arr.getSomes(value.map(metaValue)) });
    const written =
      Predicate.isDate(value) && Number.isFinite(value.getTime())
        ? value.toISOString()
        : Predicate.isNumber(value) || Predicate.isBigInt(value)
          ? String(value)
          : value;
    if (Predicate.isString(written)) {
      notes.add("valueText");
      return Option.some({ t: "MetaString", c: written });
    }
    if (!Predicate.isObject(value) || Predicate.isDate(value)) {
      notes.add("metadataDropped");
      return Option.none();
    }
    return Option.some({ t: "MetaMap", c: metaOf(value) });
  };
  const metaOf = (meta: Meta): { readonly [key: string]: PandocMetaValue } =>
    Rec.getSomes(Rec.map(meta, metaValue));

  return { block, metaOf };
};

/** `doc` as Pandoc's document model. */
const toPandoc = (doc: Doc<PandocFeature>, notes: Notes): PandocDocument => {
  const { block, metaOf } = makeConverter(notes);
  return {
    "pandoc-api-version": ApiVersion,
    meta: metaOf(doc.meta),
    blocks: doc.blocks.flatMap((b, i) => {
      notes.at(i);
      return isNodeIn(Pandoc, b) ? [block(b)] : [];
    }),
  };
};

/** Create a Pandoc JSON Writer. */
export const makePandocWriter = (): Writer<PandocFeature> =>
  makeWriter(FORMAT, Pandoc, (doc) =>
    Effect.suspend(() => {
      const notes = makeNotes("write");
      const content = text(encodeJson(toPandoc(doc, notes)));
      return Effect.as(notes.log, content);
    }),
  );

/** The Context tag for the Pandoc JSON writer, so a program can depend on one and have it provided. */
export const PandocWriterTag = makeWriterTag<PandocFeature>(FORMAT);
/** A Layer providing the default Pandoc JSON writer for {@link PandocWriterTag}. */
export const PandocWriterLive = Layer.succeed(PandocWriterTag, makePandocWriter());
