/**
 * A small sample document for each feature, shared by the suites that write
 * every feature a format supports: the write-profile round trip
 * (`integration/profile-roundtrip.test.ts`) and the output validators
 * (`validate/`).
 */

import * as Option from "effect/Option";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import {
  Attributes,
  FontProps,
  Style,
  type Block,
  BlockQuote,
  CellComment,
  CellRichText,
  CellText,
  Comment,
  Code,
  CodeBlock,
  DefinitionItem,
  DefinitionList,
  Div,
  document,
  type Content,
  type Doc,
  type Document,
  type Feature,
  Figure,
  HorizontalRule,
  Image,
  type Inline,
  LineBlock,
  LineBreak,
  Link,
  Math,
  MergeRange,
  Note,
  Placeholder,
  Plain,
  Quoted,
  RawBlock,
  RawInline,
  SheetColumn,
  SheetRow,
  type SheetCell,
  SoftBreak,
  Space,
  Span,
  Str,
  Cite,
  Citation,
  bulletList,
  cell,
  emph,
  header,
  orderedList,
  para,
  Picture,
  ShapeGeometry,
  Slide,
  slide,
  slideShow,
  SmallCaps,
  Strikeout,
  strong,
  withSheetComments,
  Subscript,
  Superscript,
  table,
  TableShape,
  TextBox,
  textBox,
  trustAs,
  Underline,
  worksheet,
  Worksheet,
  type WriteError,
} from "@thomasfosterau/effect-document";

const s = (text: string) => new Str({ text });

/** An inline sample for each inline feature. */
const INLINE: Partial<Record<Feature, Inline>> = {
  "inline.str": s("x"),
  "inline.space": new Space(),
  "inline.softBreak": new SoftBreak(),
  "inline.lineBreak": new LineBreak(),
  "inline.emph": emph([s("x")]),
  "inline.strong": strong([s("x")]),
  "inline.underline": new Underline({ content: [s("x")] }),
  "inline.strikeout": new Strikeout({ content: [s("x")] }),
  "inline.superscript": new Superscript({ content: [s("x")] }),
  "inline.subscript": new Subscript({ content: [s("x")] }),
  "inline.smallCaps": new SmallCaps({ content: [s("x")] }),
  "inline.quoted": new Quoted({ quoteType: "double", content: [s("x")] }),
  "inline.cite": new Cite({
    citations: [new Citation({ id: "c", prefix: [], suffix: [], mode: "normal" })],
    content: [s("x")],
  }),
  "inline.code": new Code({ text: "x" }),
  "inline.math": new Math({ mathType: "inline", text: "x" }),
  "inline.rawInline": new RawInline({ format: "html", text: "x" }),
  "inline.link": new Link({ content: [s("x")], target: { url: "https://example.com/" } }),
  "inline.image": new Image({ alt: [s("x")], target: { url: "x.png" } }),
  "inline.note": new Note({ content: [para([s("x")])] }),
  // a span says something through its id
  "inline.span": new Span({
    attr: Option.some(Attributes.make({ id: Option.some("x") })),
    content: [s("x")],
  }),
};

/** A block sample for each block feature. */
const BLOCK: Partial<Record<Feature, Block>> = {
  "block.plain": new Plain({ content: [s("x")] }),
  "block.para": para([s("x")]),
  "block.lineBlock": new LineBlock({ lines: [[s("a")], [s("b")]] }),
  "block.codeBlock": new CodeBlock({ text: "x = 1" }),
  "block.rawBlock": new RawBlock({ format: "html", text: "<p>x</p>" }),
  "block.blockQuote": new BlockQuote({ content: [para([s("x")])] }),
  "block.orderedList": orderedList([[para([s("a")])], [para([s("b")])]]),
  "block.bulletList": bulletList([[para([s("a")])], [para([s("b")])]]),
  "block.definitionList": new DefinitionList({
    items: [new DefinitionItem({ term: [s("t")], definitions: [[para([s("d")])]] })],
  }),
  "block.header": header(1, [s("x")]),
  "block.horizontalRule": new HorizontalRule(),
  "block.figure": new Figure({
    caption: [para([s("c")])],
    content: [para([new Image({ alt: [s("x")], target: { url: "x.png" } })])],
  }),
  "block.div": new Div({ content: [para([s("x")])] }),
  "block.table": table({ rows: [[[para([s("a")])], [para([s("b")])]]] }),
};

/** A sheet-level sample for each spreadsheet feature. */
/**
 * A worksheet with a header row above `rows`, as real spreadsheets and CSV
 * files have: the CSV reader sniffs a text first row over typed columns as the
 * header, so a sample's typed cells sit in the data rows.
 */
const sheet = (name: string, rows: ReadonlyArray<ReadonlyArray<SheetCell>>) =>
  worksheet(name, [(rows[0] ?? []).map((_, c) => cell.text(`h${c + 1}`)), ...rows]);

const SHEET: Partial<Record<Feature, Block[]>> = {
  "sheet.worksheet": [sheet("S", [[cell.text("x")]])],
  "sheet.multiple": [sheet("A", [[cell.text("x")]]), sheet("B", [[cell.text("y")]])],
  "sheet.merges": [
    new Worksheet({
      name: "S",
      columns: [],
      rows: sheet("S", [[cell.text("x"), cell.blank()]]).rows,
      merges: [new MergeRange({ fromRow: 1, fromCol: 0, toRow: 1, toCol: 1 })],
    }),
  ],
  "sheet.columns": [
    new Worksheet({
      name: "S",
      columns: [new SheetColumn({ width: Option.some(20) })],
      rows: sheet("S", [[cell.text("x")]]).rows,
      merges: [],
    }),
  ],
  "sheet.hidden": [
    new Worksheet({
      name: "S",
      columns: [
        new SheetColumn({ width: Option.some(20) }),
        new SheetColumn({ hidden: Option.some(true) }),
      ],
      rows: [
        ...sheet("S", [[cell.text("x"), cell.text("y")]]).rows,
        new SheetRow({ index: 2, cells: [cell.text("z")], hidden: Option.some(true) }),
      ],
      merges: [],
    }),
    new Worksheet({
      name: "H",
      columns: [],
      rows: sheet("H", [[cell.text("x")]]).rows,
      merges: [],
      visibility: Option.some("hidden"),
    }),
  ],
  "cell.text": [sheet("S", [[cell.text("x")]])],
  "cell.number": [sheet("S", [[cell.number(1.5)]])],
  "cell.boolean": [sheet("S", [[cell.boolean(true)]])],
  "cell.date": [
    sheet("S", [[cell.date(DateTime.toDateUtc(DateTime.makeUnsafe("2024-01-02T00:00:00Z")))]]),
  ],
  "cell.error": [sheet("S", [[cell.error("#DIV/0!")]])],
  "cell.blank": [sheet("S", [[cell.text("x"), cell.blank(), cell.text("y")]])],
  "cell.formula": [sheet("S", [[cell.formula("1+1", "2")]])],
  "cell.richText": [sheet("S", [[new CellRichText({ runs: [strong([s("x")])] })]])],
  "cell.style": [
    sheet("S", [
      [
        new CellText({
          value: "x",
          style: Option.some(
            Style.make({ font: Option.some(FontProps.make({ bold: Option.some(true) })) }),
          ),
        }),
      ],
    ]),
  ],
  "review.comments": [
    withSheetComments(sheet("S", [[cell.text("x"), cell.text("y")]]), [
      new CellComment({
        row: 1,
        col: 0,
        comment: new Comment({
          author: Option.some("Ann"),
          content: [para([strong([s("Ann:")])]), para([s("first line")])],
          replies: [],
        }),
      }),
      new CellComment({
        row: 1,
        col: 1,
        comment: new Comment({ content: [para([s("no author")])], replies: [] }),
      }),
    ]),
  ],
  "review.threads": [
    withSheetComments(sheet("S", [[cell.text("x"), cell.text("y")]]), [
      new CellComment({
        row: 0,
        col: 1,
        comment: new Comment({
          author: Option.some("Ann"),
          date: Option.some(DateTime.toDateUtc(DateTime.makeUnsafe("2024-01-02T03:04:05.678Z"))),
          resolved: Option.some(true),
          content: [para([s("Is this right?")]), para([s("Check the total.")])],
          replies: [
            new Comment({
              author: Option.some("Bo"),
              date: Option.some(DateTime.toDateUtc(DateTime.makeUnsafe("2024-01-02T04:00:00Z"))),
              content: [para([s("Yes.")])],
              replies: [],
            }),
          ],
        }),
      }),
    ]),
  ],
  "inline.link": [
    sheet("S", [
      [
        new CellRichText({
          runs: [
            new Link({
              content: [s("site")],
              target: { url: "https://example.com/a?b=1&c=2", title: Option.some("tip") },
            }),
          ],
        }),
        new CellRichText({
          runs: [new Link({ content: [s("cell")], target: { url: "#S!A1" } })],
        }),
      ],
    ]),
  ],
};

/** A deck-level sample for each presentation feature. */
const DECK: Partial<Record<Feature, Block[]>> = {
  "deck.slideShow": [slideShow([slide([textBox([para([s("x")])])])])],
  "deck.notes": [slideShow([slide([textBox([para([s("x")])])], [para([s("n")])])])],
  "deck.layout": [
    slideShow([
      new Slide({ layout: Option.some("Title Slide"), shapes: [textBox([para([s("x")])])] }),
    ]),
  ],
  "deck.hidden": [
    slideShow([
      slide([textBox([para([s("x")])])]),
      new Slide({ hidden: Option.some(true), shapes: [textBox([para([s("x")])])] }),
    ]),
  ],
  "deck.section": [
    slideShow([new Slide({ section: Option.some("Part"), shapes: [textBox([para([s("x")])])] })]),
  ],
  "shape.textBox": [slideShow([slide([textBox([para([s("x")])])])])],
  "shape.picture": [slideShow([slide([new Picture({ src: "x.png", alt: Option.some("x") })])])],
  "shape.table": [
    slideShow([slide([new TableShape({ table: table({ rows: [[[para([s("x")])]]] }) })])]),
  ],
  "shape.placeholder": [
    slideShow([slide([new Placeholder({ placeholderType: "body", content: [para([s("x")])] })])]),
  ],
  "shape.geometry": [
    slideShow([
      slide([
        new TextBox({
          geometry: Option.some(new ShapeGeometry({ x: 72, y: 36, width: 288, height: 72 })),
          content: [para([s("x")])],
        }),
      ]),
    ]),
  ],
  // a deck's heading is a slide's title, in a title placeholder
  "block.header": [
    slideShow([
      slide([new Placeholder({ placeholderType: "title", content: [header(1, [s("x")])] })]),
    ]),
  ],
};

/** The kind of document a format holds, which decides how a feature's sample is wrapped. */
export type Family = "prose" | "sheet" | "deck";

/** The prose blocks sampling an inline or block feature, if it is one. */
const proseSample = (feature: Feature): Option.Option<Block[]> => {
  const inline = INLINE[feature];
  if (inline !== undefined) return Option.some([para([s("a "), inline, s(" b")])]);
  const block = BLOCK[feature];
  return Option.map(Option.fromUndefinedOr(block), (b) => [b]);
};

/**
 * Prose blocks as a document of the family, between body paragraphs that
 * give layout-inferring readers (PDF) context; a deck holds them in a text box.
 */
const wrapProse = (blocks: Block[], family: Family): Document => {
  const around = [para([s("Intro text.")]), ...blocks, para([s("Outro text.")])];
  return family === "deck" ? document([slideShow([slide([textBox(around)])])]) : document(around);
};

/**
 * The sample document for `feature` in a format of the given family, or
 * none when the feature has no sample there (an attribute facet, or a
 * prose feature in a spreadsheet format).
 */
export const sampleFor = (feature: Feature, family: Family): Option.Option<Document> => {
  const own = family === "sheet" ? SHEET[feature] : family === "deck" ? DECK[feature] : undefined;
  if (own !== undefined) return Option.some(document(own));
  if (family === "sheet") return Option.none();
  return Option.map(proseSample(feature), (prose) => wrapProse(prose, family));
};

/** What a suite needs of a writer, with its profile erased (writers are contravariant in it). */
export interface AnyWriter {
  readonly profile: { readonly features: ReadonlySet<Feature> };
  readonly write: (doc: Doc<never>) => Effect.Effect<Content, WriteError>;
}

/** A feature's sample document and the bytes a writer made of it. */
export interface WrittenSample {
  readonly feature: Feature;
  readonly doc: Document;
  readonly bytes: Uint8Array;
}

/** The writer's output, as bytes, for the sample of every feature it accepts, in feature order. */
export const writeSamples = (
  writer: AnyWriter,
  family: Family,
): Effect.Effect<ReadonlyArray<WrittenSample>, WriteError> =>
  Effect.map(
    Effect.forEach(
      [...writer.profile.features],
      (feature) => {
        const sample = sampleFor(feature, family);
        if (Option.isNone(sample)) return Effect.succeed([]);
        const doc = sample.value;
        return Effect.map(writer.write(trustAs(doc)), (content) => [
          {
            feature,
            doc,
            // text formats (RTF, CSV) are written as text; their files are its UTF-8
            bytes: Predicate.isTagged(content, "Bytes")
              ? content.bytes
              : new TextEncoder().encode(content.text),
          },
        ]);
      },
      { concurrency: 1 },
    ),
    (written) => written.flat(),
  );
