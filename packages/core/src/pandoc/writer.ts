/** The Pandoc JSON writer: a document -> the JSON `pandoc -f json` reads. */

import * as Context from "effect/Context";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type Attributes,
  type AttrValue,
  type Block,
  type ColSpec,
  type Inline,
  type ListNumberDelim,
  type ListNumberStyle,
  type Meta,
  type Table,
  type TableRow,
  type Target,
} from "../schema/index.ts";
import { type BlockOf, type Doc, type InlineOf, isNodeIn } from "../profile/index.ts";
import { makeWriter, text, type Writer } from "../io/index.ts";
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
const intOf = (option: Option.Option<number>): number =>
  Option.match(Option.filter(option, Number.isFinite), { onNone: () => 1, onSome: Math.round });
/** A span, which covers at least its own cell. */
const spanOf = (option: Option.Option<number>): number => Math.max(1, intOf(option));

const targetOf = (target: Target): PandocTarget => [
  target.url,
  Option.getOrElse(target.title, () => ""),
];

const colSpecOf = (spec: ColSpec): PandocColSpec => [
  alignOf(spec.align),
  Option.match(Option.filter(spec.width, Number.isFinite), {
    onNone: () => ({ t: "ColWidthDefault" }) as const,
    onSome: (code) => ({ t: "ColWidth", c: code }) as const,
  }),
];
const DEFAULT_COL_SPEC: PandocColSpec = [ALIGN.default, { t: "ColWidthDefault" }];

/** How many columns `rows` need: Pandoc drops the cells past the last column a table declares. */
const widthOf = (rows: ReadonlyArray<TableRow>): number => {
  // the rows each column is still covered for by a cell spanning down
  let covered: ReadonlyArray<number> = [];
  let width = 0;
  for (const { cells } of rows) {
    const next = covered.map((count) => Math.max(0, count - 1));
    let col = 0;
    for (const cell of cells) {
      while ((covered[col] ?? 0) > 0) col++;
      const end = col + spanOf(cell.colSpan);
      for (; col < end; col++) next[col] = spanOf(cell.rowSpan) - 1;
    }
    width = Math.max(width, col);
    covered = globalThis.Array.from(next, (index) => index ?? 0);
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
          onSome: (value) =>
            Record.toEntries(value).map(
              ([key, innerValue]) => [key, attrText(innerValue)] as const,
            ),
        }),
      ],
    });

  // a profile-conforming document only contains the profile's node types; any
  // other (in a document handed over with `trustAs`) is dropped
  const inlines = (content: ReadonlyArray<Inline>): PandocInlines =>
    content.filter((node) => isNodeIn(Pandoc, node)).map(inline);
  const blocks = (content: ReadonlyArray<Block>): PandocBlocks =>
    content.filter((node) => isNodeIn(Pandoc, node)).map(block);

  const inline: (node: InlineOf<PandocFeature>) => PandocInline = Match.type<
    InlineOf<PandocFeature>
  >().pipe(
    Match.withReturnType<PandocInline>(),
    Match.tagsExhaustive({
      Str: (str) => ({ t: "Str", c: str.text }),
      Space: () => ({ t: "Space" }),
      SoftBreak: () => ({ t: "SoftBreak" }),
      LineBreak: () => ({ t: "LineBreak" }),
      Emph: (emph) => ({ t: "Emph", c: inlines(emph.content) }),
      Strong: (strong) => ({ t: "Strong", c: inlines(strong.content) }),
      Underline: (underline) => ({ t: "Underline", c: inlines(underline.content) }),
      Strikeout: (strikeout) => ({ t: "Strikeout", c: inlines(strikeout.content) }),
      Superscript: (superscript) => ({ t: "Superscript", c: inlines(superscript.content) }),
      Subscript: (subscript) => ({ t: "Subscript", c: inlines(subscript.content) }),
      SmallCaps: (smallCaps) => ({ t: "SmallCaps", c: inlines(smallCaps.content) }),
      Quoted: (quoted) => ({
        t: "Quoted",
        c: [
          { t: quoted.quoteType === "single" ? "SingleQuote" : "DoubleQuote" },
          inlines(quoted.content),
        ],
      }),
      Cite: (cite) => ({
        t: "Cite",
        c: [
          cite.citations.map((citation) => ({
            citationId: citation.id,
            citationPrefix: inlines(citation.prefix),
            citationSuffix: inlines(citation.suffix),
            citationMode: { t: CITATION_MODE[citation.mode] },
            citationNoteNum: 0,
            citationHash: 0,
          })),
          inlines(cite.content),
        ],
      }),
      Code: (code) => ({ t: "Code", c: [attrOf(code.attr), code.text] }),
      Math: (math) => ({
        t: "Math",
        c: [{ t: math.mathType === "inline" ? "InlineMath" : "DisplayMath" }, math.text],
      }),
      RawInline: (rawInline) => ({ t: "RawInline", c: [rawInline.format, rawInline.text] }),
      Link: (link) => ({
        t: "Link",
        c: [attrOf(link.attr), inlines(link.content), targetOf(link.target)],
      }),
      Image: (image) => ({
        t: "Image",
        c: [attrOf(image.attr), inlines(image.alt), targetOf(image.target)],
      }),
      Note: (note) => ({ t: "Note", c: blocks(note.content) }),
      Span: (span) => ({ t: "Span", c: [attrOf(span.attr), inlines(span.content)] }),
    }),
  );

  /** `list`, in a `Div` with its attributes when it has any: a Pandoc list holds none. */
  const withAttr = (attr: Option.Option<Attributes>, list: PandocBlock): PandocBlock => {
    const [id, classes, pairs] = attrOf(attr);
    if (id === "" && Array.isReadonlyArrayEmpty(classes) && Array.isReadonlyArrayEmpty(pairs))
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

  const table = (node: Table): PandocBlock => {
    // a span ends with its section, so each is measured alone
    const width = Math.max(widthOf(node.head), widthOf(node.body), widthOf(node.foot));
    const missing = Math.max(0, width - node.colSpecs.length);
    return {
      t: "Table",
      c: [
        attrOf(node.attr),
        [
          null,
          Option.toArray(node.caption).map(
            (caption) => ({ t: "Plain", c: inlines(caption) }) as const,
          ),
        ],
        [
          ...node.colSpecs.map(colSpecOf),
          ...globalThis.Array.from({ length: missing }, () => DEFAULT_COL_SPEC),
        ],
        [NO_ATTR, node.head.map(row)],
        [[NO_ATTR, 0, [], node.body.map(row)]],
        [NO_ATTR, node.foot.map(row)],
      ],
    };
  };

  const block: (node: BlockOf<PandocFeature>) => PandocBlock = Match.type<
    BlockOf<PandocFeature>
  >().pipe(
    Match.withReturnType<PandocBlock>(),
    Match.tagsExhaustive({
      Plain: (plain) => ({ t: "Plain", c: inlines(plain.content) }),
      Para: (para) => ({ t: "Para", c: inlines(para.content) }),
      LineBlock: (lineBlock) => ({ t: "LineBlock", c: lineBlock.lines.map(inlines) }),
      CodeBlock: (codeBlock) => {
        const [id, classes, pairs] = attrOf(codeBlock.attr);
        return {
          t: "CodeBlock",
          c: [[id, [...Option.toArray(codeBlock.language), ...classes], pairs], codeBlock.text],
        };
      },
      RawBlock: (rawBlock) => ({ t: "RawBlock", c: [rawBlock.format, rawBlock.text] }),
      BlockQuote: (blockQuote) => ({ t: "BlockQuote", c: blocks(blockQuote.content) }),
      OrderedList: (orderedList) =>
        withAttr(orderedList.attr, {
          t: "OrderedList",
          c: [
            [
              intOf(orderedList.start),
              {
                t: NUMBER_STYLE[
                  Option.getOrElse(orderedList.numberStyle, () => "default" as const)
                ],
              },
              {
                t: NUMBER_DELIM[
                  Option.getOrElse(orderedList.numberDelim, () => "default" as const)
                ],
              },
            ],
            orderedList.items.map(blocks),
          ],
        }),
      BulletList: (bulletList) =>
        withAttr(bulletList.attr, { t: "BulletList", c: bulletList.items.map(blocks) }),
      DefinitionList: (definitionList) =>
        withAttr(definitionList.attr, {
          t: "DefinitionList",
          c: definitionList.items.map(
            (item) => [inlines(item.term), item.definitions.map(blocks)] as const,
          ),
        }),
      Header: (header) => ({
        t: "Header",
        c: [header.level, attrOf(header.attr), inlines(header.content)],
      }),
      HorizontalRule: () => ({ t: "HorizontalRule" }),
      Figure: (figure) => ({
        t: "Figure",
        c: [attrOf(figure.attr), [null, blocks(figure.caption)], blocks(figure.content)],
      }),
      Div: (div) => ({ t: "Div", c: [attrOf(div.attr), blocks(div.content)] }),
      Table: table,
    }),
  );

  /** A metadata value; none for one that says nothing. */
  const metaValue = (value: unknown): Option.Option<PandocMetaValue> => {
    if (Predicate.isNullish(value)) return Option.none();
    if (Predicate.isString(value)) return Option.some({ t: "MetaString", c: value });
    if (Predicate.isBoolean(value)) return Option.some({ t: "MetaBool", c: value });
    if (globalThis.Array.isArray(value))
      return Option.some({ t: "MetaList", c: Array.getSomes(value.map(metaValue)) });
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
    Record.getSomes(Record.map(meta, metaValue));

  return { block, metaOf };
};

/** `doc` as Pandoc's document model. */
const toPandoc = (doc: Doc<PandocFeature>, notes: Notes): PandocDocument => {
  const { block, metaOf } = makeConverter(notes);
  return {
    "pandoc-api-version": ApiVersion,
    meta: metaOf(doc.meta),
    blocks: doc.blocks.flatMap((other, index) => {
      notes.at(index);
      return isNodeIn(Pandoc, other) ? [block(other)] : [];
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

/** A Pandoc JSON writer, as a service: a program that depends on it can have one provided. */
export class PandocWriter extends Context.Service<PandocWriter, Writer<PandocFeature>>()(
  "@thomasfosterau/effect-document/PandocWriter",
) {
  /** The Pandoc JSON writer with its default options. */
  static readonly layer = Layer.sync(PandocWriter, () => makePandocWriter());
}
