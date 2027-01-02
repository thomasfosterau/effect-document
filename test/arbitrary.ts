/**
 * Arbitrary documents restricted to a profile, and the normalisation that
 * compares a document with its round trip. Together they enforce the profile
 * policy: every feature in a format's write profile survives
 * `read(write(doc))`, for arbitrary documents in that profile
 * (`integration/profile-property.test.ts`).
 *
 * The generators draw only from the features a profile allows, so a feature
 * added to a write profile without writer and reader support makes the
 * property fail. Text is drawn from a plain alphabet: hostile strings (escapes,
 * control characters, astral and RTL text) are not generated yet.
 */

import * as DateTime from "effect/DateTime";
import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { type Family, PICTURE } from "./samples.ts";
import {
  Attributes,
  type Block,
  BlockQuote,
  CellBlank,
  CellBoolean,
  CellComment,
  CellDate,
  CellError,
  CellFormula,
  CellNumber,
  CellRichText,
  CellText,
  Code,
  CodeBlock,
  Comment,
  Div,
  Document,
  Emph,
  type Feature,
  Header,
  HorizontalRule,
  Image,
  type Inline,
  LineBlock,
  LineBreak,
  Note,
  Link,
  OrderedList,
  BulletList,
  Para,
  Placeholder,
  Plain,
  type SheetCell,
  sheetRow,
  Slide,
  SlideShow,
  SmallCaps,
  Span,
  SoftBreak,
  Space,
  Str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  TextBox,
  Underline,
  Worksheet,
  type Shape,
} from "@thomasfosterau/effect-document/Document";
import {
  type FieldMatch,
  type FieldValues,
  type NotWithin,
  type OnlyWithin,
  type Whole,
  type Profile,
} from "@thomasfosterau/effect-document/Profile";

/** The first date the generated date cells count from. */
const EPOCH_1990 = DateTime.makeUnsafe("1990-01-01T00:00:00.000Z");

// ============================================================================
// Primitive arbitraries
// ============================================================================

/** An integer in `[minimum, maximum]`. */
const int = (minimum: number, maximum: number): Arbitrary.Arbitrary<number> =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

/** One of `options`, chosen uniformly. */
const oneOf = <A>(options: ReadonlyArray<Arbitrary.Arbitrary<A>>): Arbitrary.Arbitrary<A> =>
  Arbitrary.flatMap(int(0, options.length - 1), (item) => Array.getUnsafe(options, item));

/** One of the constant `values`. */
const pick = <A>(values: ReadonlyArray<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(int(0, values.length - 1), (item) => Array.getUnsafe(values, item));

const LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A word: letters only, so it never reads as a number, a boolean or markup. */
const word: Arbitrary.Arbitrary<string> = Arbitrary.map(
  Arbitrary.array(pick(globalThis.Array.from(LETTERS)), { minLength: 1, maxLength: 7 }),
  (chars) => chars.join(""),
);

/** A word that reads as an ordered-list marker at the start of a line: `a.`, `iv)`. */
const MARKER_LIKE = /^([a-zA-Z]|[ivxlcdm]{1,5})[.)]$/;

/** A word with optional trailing punctuation, as prose has. */
const proseWord = (options: ShapeOptions): Arbitrary.Arbitrary<string> =>
  Arbitrary.map(
    Arbitrary.all([word, pick(["", "", "", ".", ",", "!", "?", ";", ":", "-"])]),
    ([writer, part]) =>
      // the punctuation moves off a word that would read as a list marker
      options.markerLikeWords === false && MARKER_LIKE.test(writer + part) ? writer : writer + part,
  );

/** Words joined by single spaces. */
const phrase = (maxWords: number): Arbitrary.Arbitrary<string> =>
  Arbitrary.map(Arbitrary.array(word, { minLength: 1, maxLength: maxWords }), (words) =>
    words.join(" "),
  );

// ============================================================================
// Prose
// ============================================================================

/** Mark features and the node each wraps its content in. */
const MARKS: ReadonlyArray<readonly [Feature, (content: ReadonlyArray<Inline>) => Inline]> = [
  ["inline.emph", (content) => new Emph({ content })],
  ["inline.strong", (content) => new Strong({ content })],
  ["inline.underline", (content) => new Underline({ content })],
  ["inline.strikeout", (content) => new Strikeout({ content })],
  ["inline.superscript", (content) => new Superscript({ content })],
  ["inline.subscript", (content) => new Subscript({ content })],
  ["inline.smallCaps", (content) => new SmallCaps({ content })],
];

/** The separators between inline segments the profile allows. */
const separators = (has: (f: Feature) => boolean): ReadonlyArray<Inline> => [
  ...(has("inline.space") ? [new Space()] : []),
  ...(has("inline.softBreak") ? [new SoftBreak()] : []),
  ...(has("inline.lineBreak") ? [new LineBreak()] : []),
];

/**
 * Inline content: segments (a word, a marked or linked run, inline code)
 * separated by spaces and breaks. It never starts or ends with whitespace, and
 * no container is empty, so equal documents have one normal form.
 */
const inlines = (
  ctx: Ctx,
  depth: number,
  inLink = false,
): Arbitrary.Arbitrary<ReadonlyArray<Inline>> => {
  const { has } = ctx;
  const str = Arbitrary.map(proseWord(ctx.options), (text): Inline => new Str({ text }));
  const nested = (): Arbitrary.Arbitrary<ReadonlyArray<Inline>> => inlines(ctx, depth - 1, inLink);
  const segments: Array<Arbitrary.Arbitrary<Inline>> = [str, str, str];
  if (depth > 0) {
    segments.push(
      ...MARKS.filter(([feature]) => has(feature)).map(([, make]) => Arbitrary.map(nested(), make)),
    );
    // a span with an id, where the profile allows one (a span without one says nothing)
    if (has("inline.span") && has("attr.id.span")) {
      segments.push(
        Arbitrary.map(
          Arbitrary.all([nested(), word, int(0, 999_999)]),
          ([content, id, node]): Inline =>
            new Span({
              attr: Option.some(Attributes.make({ id: Option.some(`s-${id}${node}`) })),
              content,
            }),
        ),
      );
    }
    if (has("inline.link") && !inLink) {
      segments.push(
        Arbitrary.map(
          Arbitrary.all([inlines(inside(ctx, "inline.link"), depth - 1, true), word]),
          ([content, path]): Inline =>
            new Link({ content, target: { url: `https://example.com/${path}` } }),
        ),
      );
    }
  }
  // a linked picture, or one with its file: the media bag is the document's, not the inline's
  if (has("inline.image")) {
    segments.push(
      Arbitrary.map(
        Arbitrary.all([phrase(2), word]),
        ([alt, path]): Inline =>
          new Image({
            alt: [new Str({ text: alt })],
            target: {
              url:
                ctx.options.embedsPictures === true ? PICTURE : `https://example.com/${path}.png`,
            },
          }),
      ),
    );
  }
  if (depth > 0 && has("inline.note")) {
    segments.push(
      // made only when one is drawn: every run of text may have a note, and a note many
      Arbitrary.map(
        Arbitrary.flatMap(Arbitrary.Constant(ctx), noteBlocks),
        (content): Inline => new Note({ content }),
      ),
    );
  }
  if (has("inline.code")) {
    segments.push(Arbitrary.map(phrase(3), (text): Inline => new Code({ text })));
  }
  const seps = separators(has);
  // Without any separator a profile can only hold one segment per run of text.
  const maxSegments = Array.isReadonlyArrayEmpty(seps) ? 1 : 4;
  return Arbitrary.flatMap(
    Arbitrary.array(oneOf(segments), { minLength: 1, maxLength: maxSegments }),
    (parts) =>
      Arbitrary.map(
        Arbitrary.array(pick(Array.isReadonlyArrayEmpty(seps) ? [new Space()] : seps), {
          minLength: parts.length,
          maxLength: parts.length,
        }),
        (gaps) =>
          parts.flatMap((part, index) =>
            index === 0 ? [part] : [Array.getUnsafe(gaps, index), part],
          ),
      ),
  );
};

/** A note's blocks. Headings are left out, as the formats' limits are for those outside notes. */
const noteBlocks = (ctx: Ctx): Arbitrary.Arbitrary<ReadonlyArray<Block>> => {
  // the rules for what the note is in don't reach into it
  const { has } = inside(
    { ...ctx, has: (feature) => ctx.has(feature) || ctx.outside(feature) },
    "inline.note",
  );
  return blocks(
    {
      ...ctx,
      has: (feature) => feature !== "inline.note" && feature !== "block.header" && has(feature),
    },
    1,
    2,
  );
};

/** What the prose generators draw from: the profile's features and the shape options. */
interface Ctx {
  readonly has: (f: Feature) => boolean;
  readonly options: ShapeOptions;
  /** The features the profile allows outside any node. */
  readonly outside: (f: Feature) => boolean;
  /** The profile's structural rules: features it keeps out of certain nodes. */
  readonly rules: ReadonlyArray<NotWithin>;
  /** Features the profile allows only inside certain nodes; `has` starts without them. */
  readonly onlyWithin: ReadonlyArray<OnlyWithin>;
  /** The values the profile allows in a node's fields. */
  readonly fieldValues: ReadonlyArray<FieldValues>;
  /** The profile's own features, to allow an `onlyWithin` feature again inside its node. */
  readonly profile: (f: Feature) => boolean;
  /** Features that must be the whole of a container's content. */
  readonly whole: ReadonlyArray<Whole>;
}

/**
 * The context for the contents of a `within` node, whose fields `holds`
 * checks a rule's `where` against: with the features an `onlyWithin` rule
 * allows only inside such a node.
 */
const admit = (ctx: Ctx, within: Feature, holds: (where: FieldMatch) => boolean): Ctx => {
  const admitted = ctx.onlyWithin
    .filter(
      (onlyWithin) =>
        onlyWithin.within === within &&
        ctx.profile(onlyWithin.feature) &&
        Option.match(onlyWithin.where ?? Option.none(), { onNone: () => true, onSome: holds }),
    )
    .map((onlyWithin) => onlyWithin.feature);
  return Array.isReadonlyArrayEmpty(admitted)
    ? ctx
    : { ...ctx, has: (feature) => ctx.has(feature) || admitted.includes(feature) };
};

/** The numbers a `fieldValues` rule allows a `feature` node's `field`, or `fallback` without one. */
const numberChoices = (
  ctx: Ctx,
  feature: Feature,
  field: string,
  fallback: Arbitrary.Arbitrary<number>,
): Arbitrary.Arbitrary<number> => {
  const rule = ctx.fieldValues.find(
    (fieldValue) => fieldValue.feature === feature && fieldValue.field === field,
  );
  return rule === undefined ? fallback : pick(rule.oneOf.filter(Predicate.isNumber));
};

/** The context for the contents of a `within` node: without the features a rule keeps out of it. */
const inside = (ctx: Ctx, within: Feature): Ctx => {
  const excluded = new Set(
    ctx.rules.filter((rule) => rule.within === within).map((rule) => rule.feature),
  );
  return { ...ctx, has: (feature) => ctx.has(feature) && !excluded.has(feature) };
};

/** The blocks a quote or div (or, by default, a list item) may hold at `depth`. */
const blocks = (
  ctx: Ctx,
  depth: number,
  maxLength: number,
): Arbitrary.Arbitrary<ReadonlyArray<Block>> =>
  Arbitrary.array(block(ctx, depth), { minLength: 1, maxLength });

/** A list item, of the shape `listItems` asks for. */
const listItem = (ctx: Ctx, depth: number): Arbitrary.Arbitrary<ReadonlyArray<Block>> => {
  const shape = ctx.options.listItems ?? "blocks";
  if (shape === "blocks") return blocks(ctx, depth, 2);
  const { has } = ctx;
  const text = inlines(ctx, 2);
  const leads: Array<Arbitrary.Arbitrary<Block>> = [];
  if (has("block.para")) leads.push(Arbitrary.map(text, (content) => new Para({ content })));
  if (has("block.plain")) leads.push(Arbitrary.map(text, (content) => new Plain({ content })));
  const lists = depth > 0 ? listBlocks(ctx, depth) : [];
  return Arbitrary.map(
    Arbitrary.all([
      oneOf(leads),
      Array.isReadonlyArrayNonEmpty(lists)
        ? Arbitrary.array(oneOf(lists), { minLength: 0, maxLength: 1 })
        : Arbitrary.Constant<ReadonlyArray<Block>>([]),
    ]),
    ([lead, nested]) => [lead, ...nested],
  );
};

/** The list blocks the profile allows, with items at `depth - 1`. */
const listBlocks = (ctx: Ctx, depth: number): ReadonlyArray<Arbitrary.Arbitrary<Block>> => {
  // each list's items without the features a rule keeps out of that list
  const items = (within: Feature) =>
    Arbitrary.array(listItem(inside(ctx, within), depth - 1), { minLength: 1, maxLength: 3 });
  return [
    ...(ctx.has("block.bulletList")
      ? [Arbitrary.map(items("block.bulletList"), (item): Block => new BulletList({ items: item }))]
      : []),
    ...(ctx.has("block.orderedList")
      ? [
          Arbitrary.map(
            items("block.orderedList"),
            (item): Block => new OrderedList({ items: item }),
          ),
        ]
      : []),
  ];
};

/** A table of one to three rows of up to three paragraph cells. */
const tableOf = (
  text: () => Arbitrary.Arbitrary<ReadonlyArray<Inline>>,
): Arbitrary.Arbitrary<Block> =>
  Arbitrary.flatMap(int(1, 3), (cols) =>
    Arbitrary.map(
      Arbitrary.array(
        Arbitrary.array(
          Arbitrary.map(text(), (content) => new TableCell({ content: [new Para({ content })] })),
          { minLength: cols, maxLength: cols },
        ),
        { minLength: 1, maxLength: 3 },
      ),
      (rows): Block =>
        new Table({
          colSpecs: [],
          head: [],
          body: rows.map((cells) => new TableRow({ cells })),
          foot: [],
        }),
    ),
  );

/** A prose block of a feature the profile allows. */
const block = (ctx: Ctx, depth: number): Arbitrary.Arbitrary<Block> => {
  const text = (): Arbitrary.Arbitrary<ReadonlyArray<Inline>> => inlines(ctx, 2);
  const nested = (): Arbitrary.Arbitrary<ReadonlyArray<Block>> => blocks(ctx, depth - 1, 2);
  // each block feature and its generator; the containers only above depth 0
  const leaves: ReadonlyArray<readonly [Feature, () => Arbitrary.Arbitrary<Block>]> = [
    ["block.para", () => Arbitrary.map(text(), (content): Block => new Para({ content }))],
    ["block.plain", () => Arbitrary.map(text(), (content): Block => new Plain({ content }))],
    [
      "block.header",
      () =>
        Arbitrary.map(
          Arbitrary.all([
            numberChoices(ctx, "block.header", "level", int(1, 6)),
            inlines(inside(ctx, "block.header"), 2),
            int(0, 999_999),
          ]),
          // an id on some headings, where the profile allows one
          ([level, content, node]): Block =>
            new Header({
              level,
              content,
              attr:
                ctx.has("attr.id.header") && node % 2 === 0
                  ? Option.some(Attributes.make({ id: Option.some(`h${node}`) }))
                  : Option.none(),
            }),
        ),
    ],
    [
      "block.codeBlock",
      () =>
        Arbitrary.map(
          Arbitrary.array(phrase(4), { minLength: 1, maxLength: 3 }),
          (lines): Block => new CodeBlock({ text: lines.join("\n") }),
        ),
    ],
    ["block.horizontalRule", () => Arbitrary.Constant<Block>(new HorizontalRule())],
    [
      "block.lineBlock",
      () =>
        Arbitrary.map(
          Arbitrary.array(text(), { minLength: 1, maxLength: 3 }),
          (lines): Block => new LineBlock({ lines }),
        ),
    ],
    ["block.table", () => tableOf(text)],
  ];
  const containers: ReadonlyArray<readonly [Feature, () => Arbitrary.Arbitrary<Block>]> = [
    [
      "block.blockQuote",
      () => Arbitrary.map(nested(), (content): Block => new BlockQuote({ content })),
    ],
    ["block.div", () => Arbitrary.map(nested(), (content): Block => new Div({ content }))],
  ];
  const allowed = (table: ReadonlyArray<readonly [Feature, () => Arbitrary.Arbitrary<Block>]>) =>
    table.filter(([feature]) => ctx.has(feature)).map(([, make]) => make());
  return oneOf([
    ...allowed(leaves),
    ...(depth > 0 ? [...listBlocks(ctx, depth), ...allowed(containers)] : []),
  ]);
};

// ============================================================================
// Spreadsheets
// ============================================================================

const ERRORS = ["#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!"];

/** A cell of a feature the profile allows (blank only when allowed). */
const cellOf = (feature: Feature): Option.Option<Arbitrary.Arbitrary<SheetCell>> =>
  Match.value(feature).pipe(
    Match.when("cell.text", () =>
      Option.some(Arbitrary.map(phrase(2), (value): SheetCell => new CellText({ value }))),
    ),
    Match.when("cell.number", () =>
      Option.some(
        Arbitrary.map(
          Arbitrary.all([int(-100_000, 100_000), pick([1, 1, 2, 4, 100])]),
          ([node, data]): SheetCell => new CellNumber({ value: node / data }),
        ),
      ),
    ),
    Match.when("cell.boolean", () =>
      Option.some(
        Arbitrary.map(pick([true, false]), (value): SheetCell => new CellBoolean({ value })),
      ),
    ),
    Match.when("cell.error", () =>
      Option.some(Arbitrary.map(pick(ERRORS), (value): SheetCell => new CellError({ value }))),
    ),
    Match.when("cell.blank", () => Option.some(Arbitrary.Constant<SheetCell>(new CellBlank({})))),
    Match.when("cell.formula", () =>
      Option.some(
        Arbitrary.map(
          Arbitrary.all([int(0, 99), int(0, 99)]),
          ([first, second]): SheetCell =>
            new CellFormula({
              formula: `${first}+${second}`,
              result: Array.get(
                [
                  first + second,
                  `${first + second}`,
                  first > second,
                  new CellError({ value: "#N/A" }),
                ],
                first % 5,
              ),
            }),
        ),
      ),
    ),
    Match.when("cell.date", () =>
      Option.some(
        Arbitrary.map(
          int(0, 20_000),
          (days): SheetCell => new CellDate({ value: DateTime.add(EPOCH_1990, { days }) }),
        ),
      ),
    ),
    Match.orElse(() => Option.none<Arbitrary.Arbitrary<SheetCell>>()),
  );

/** The cell features of a profile, in a fixed order. */
const CELL_FEATURES: ReadonlyArray<Feature> = [
  "cell.text",
  "cell.number",
  "cell.boolean",
  "cell.error",
  "cell.blank",
  "cell.formula",
  "cell.date",
  "cell.richText",
];

/**
 * Structural limits a format's documents keep to, beyond its feature set. A
 * profile is a set of features, so it can't say "a list item holds one
 * paragraph"; each limit a format needs is named where it is used, with the
 * issue that tracks lifting it.
 */
export interface ShapeOptions {
  /**
   * What a list item holds: any blocks (`"blocks"`, the default), or one
   * paragraph followed by any nested lists (`"paragraph"`).
   */
  readonly listItems?: "blocks" | "paragraph";
  /**
   * Put body paragraphs around the generated prose, for readers that infer
   * structure from layout relative to the body text (PDF headings).
   */
  readonly bodyContext?: boolean;
  /**
   * `false`: no word reads as an ordered-list marker (`a.`, `iv)`), which a
   * reader inferring lists from layout takes as one where it starts a line.
   */
  readonly markerLikeWords?: boolean;
  /**
   * Type each column with a single cell feature (plus blanks), for formats
   * that carry types per column rather than per cell (CSV infers each column's
   * type from all of its values).
   */
  readonly columnTyped?: boolean;
  /** `true`: pictures have their files in their addresses, for formats that have no linked ones. */
  readonly embedsPictures?: boolean;
}

/** `value` when `set`, else none. */
const when = <A>(set: boolean, value: A) => (set ? Option.some(value) : Option.none<A>());

/**
 * A comment of a profile with `review.comments`: its body is blocks the
 * profile allows inside a comment (an `onlyWithin` rule may admit them only
 * there), with sometimes an author. A profile with `review.threads` also gets
 * the rest of a thread: initials, a date, a resolved mark and replies (which
 * may have a reply of their own), and the body of a comment that is a thread
 * (its root or a reply) is drawn without the features the profile keeps out of
 * `review.threads`. Without threads only the author is generated, as a format
 * that keeps no threads keeps nothing else of a comment either.
 */
const commentOf = (ctx: Ctx) => {
  const note = inside(
    admit(ctx, "review.comments", () => true),
    "review.comments",
  );
  const threaded = inside(note, "review.threads");
  const threads = ctx.has("review.threads");
  // the fields of a comment: a word for the author and one for the initials, a
  // date (in seconds) and bits that decide which of them it has
  const meta = Arbitrary.all([word, word, int(0, 2_000_000_000), int(0, 31)]);
  const build = (
    [author, initials, seconds, bits]: readonly [string, string, number, number],
    content: ReadonlyArray<Block>,
    replies: ReadonlyArray<Comment>,
  ): Comment => {
    return new Comment({
      author: when(bits % 2 === 1, author),
      initials: when(threads && bits % 4 >= 2, initials),
      date: when(threads && bits % 8 >= 4, DateTime.toDateUtc(DateTime.makeUnsafe(seconds * 1000))),
      resolved: when(threads && bits % 16 >= 8, bits >= 16),
      content,
      replies,
    });
  };
  // a reply is a comment of a thread, with `depth` more levels of replies under it
  const reply = (depth: number): Arbitrary.Arbitrary<Comment> =>
    Arbitrary.flatMap(meta, (found) =>
      Arbitrary.map(
        Arbitrary.all([
          blocks(threaded, 1, 2),
          depth > 0
            ? Arbitrary.array(reply(depth - 1), { maxLength: 1 })
            : Arbitrary.Constant<ReadonlyArray<Comment>>([]),
        ]),
        ([content, replies]) => build(found, content, replies),
      ),
    );
  // (a profile without threads gets no replies: its arrays are never longer than none)
  return Arbitrary.flatMap(meta, (found) =>
    Arbitrary.flatMap(Arbitrary.array(reply(1), { maxLength: threads ? 2 : 0 }), (replies) => {
      const resolved = threads && found[3] % 16 >= 8;
      return Arbitrary.map(
        blocks(Array.isReadonlyArrayNonEmpty(replies) || resolved ? threaded : note, 1, 2),
        (content) => build(found, content, replies),
      );
    }),
  );
};

/**
 * Up to three comments on distinct cells of a `rows` × `columns` grid, in
 * row-major order (the order a format that keeps them reads them back in), for
 * a profile with `review.comments`; none otherwise.
 */
const commentsOf = (
  ctx: Ctx,
  rows: number,
  columns: number,
): Arbitrary.Arbitrary<ReadonlyArray<CellComment>> =>
  ctx.has("review.comments")
    ? Arbitrary.map(
        Arbitrary.array(Arbitrary.all([int(0, rows - 1), int(0, columns - 1), commentOf(ctx)]), {
          maxLength: 3,
        }),
        (found) =>
          Array.sort(
            Array.dedupeWith(found, ([r1, c1], [r2, c2]) => r1 === r2 && c1 === c2),
            Order.combine(
              Order.mapInput(Order.Number, ([row]: (typeof found)[number]) => row),
              Order.mapInput(Order.Number, ([, col]: (typeof found)[number]) => col),
            ),
          ).map(([row, col, comment]) => new CellComment({ row, col, comment })),
      )
    : Arbitrary.Constant<ReadonlyArray<CellComment>>([]);

/** A worksheet of a rectangular grid of cells the profile allows. */
const sheetOf = (name: string, ctx: Ctx): Arbitrary.Arbitrary<Worksheet> => {
  const kinds = CELL_FEATURES.filter(ctx.has);
  const valued = kinds.filter((kind) => kind !== "cell.blank");
  // a rich cell's runs are inline content the profile allows, as a paragraph's
  // are, a feature a `whole` rule keeps to a cell's whole content only so
  const whole = ctx.whole
    .filter((result) => result.within === "cell.richText")
    .map((result) => result.feature);
  const runs = inlines(
    { ...ctx, has: (feature) => ctx.has(feature) && !whole.includes(feature) },
    2,
  );
  const linked = Arbitrary.map(runs, (content): ReadonlyArray<Inline> => [
    new Link({ content, target: { url: "https://example.com/cell" } }),
  ]);
  const rich = Arbitrary.map(
    whole.includes("inline.link") && ctx.has("inline.link") ? oneOf([runs, linked]) : runs,
    (result): SheetCell => new CellRichText({ runs: result }),
  );
  const arbitraryOf = (feature: Feature): Option.Option<Arbitrary.Arbitrary<SheetCell>> =>
    feature === "cell.richText" ? Option.some(rich) : cellOf(feature);
  const cells = Array.getSomes(kinds.map(arbitraryOf));
  const anyCell = oneOf(cells);
  const columnCell = (feature: Feature): Arbitrary.Arbitrary<SheetCell> => {
    const own = Option.toArray(arbitraryOf(feature));
    const blank = ctx.has("cell.blank") ? Option.toArray(cellOf("cell.blank")) : [];
    return oneOf([...own, ...own, ...own, ...blank]);
  };
  return Arbitrary.flatMap(Arbitrary.all([int(1, 4), int(1, 5)]), ([cols, rowCount]) =>
    Arbitrary.flatMap(
      ctx.options.columnTyped === true
        ? Arbitrary.array(pick(valued), { minLength: cols, maxLength: cols })
        : Arbitrary.Constant<ReadonlyArray<Feature>>([]),
      (columnKinds) =>
        Arbitrary.flatMap(
          Arbitrary.array(
            Arbitrary.all(
              Array.makeBy(cols, (current) =>
                ctx.options.columnTyped === true
                  ? columnCell(Array.getUnsafe(columnKinds, current))
                  : anyCell,
              ),
            ),
            { minLength: rowCount, maxLength: rowCount },
          ),
          (rows) =>
            Arbitrary.map(
              commentsOf(ctx, rowCount, cols),
              (comments) =>
                new Worksheet({
                  name,
                  columns: [],
                  rows: rows.map((cellsOfRow, index) => sheetRow(index, cellsOfRow)),
                  merges: [],
                  comments: Option.liftPredicate(comments, Array.isReadonlyArrayNonEmpty),
                }),
            ),
        ),
    ),
  );
};

// ============================================================================
// Presentations
// ============================================================================

const PLACEHOLDER_TYPES = ["title", "body", "subTitle", "ctrTitle"];

/** A slide show of text boxes and placeholders holding prose the profile allows. */
const slideShowOf = (ctx: Ctx): Arbitrary.Arbitrary<Block> => {
  const { has } = ctx;
  const shapes: Array<Arbitrary.Arbitrary<Shape>> = [];
  if (has("shape.textBox"))
    shapes.push(
      Arbitrary.map(
        blocks(
          admit(ctx, "shape.textBox", () => false),
          1,
          3,
        ),
        (current) => new TextBox({ content: current }),
      ),
    );
  if (has("shape.placeholder")) {
    shapes.push(
      Arbitrary.flatMap(pick(PLACEHOLDER_TYPES), (placeholderType) =>
        Arbitrary.map(
          blocks(
            admit(
              ctx,
              "shape.placeholder",
              (where) => where.field === "placeholderType" && where.oneOf.includes(placeholderType),
            ),
            1,
            3,
          ),
          (current) => new Placeholder({ placeholderType, content: current }),
        ),
      ),
    );
  }
  return Arbitrary.map(
    Arbitrary.array(
      Arbitrary.map(
        Arbitrary.array(oneOf(shapes), { minLength: 1, maxLength: 3 }),
        (state) => new Slide({ shapes: state }),
      ),
      { minLength: 1, maxLength: 3 },
    ),
    (slides) => new SlideShow({ slides }),
  );
};

// ============================================================================
// Documents
// ============================================================================

/** A document of `blocks` with no metadata. */
const documentOf = (content: ReadonlyArray<Block>) => new Document({ meta: {}, blocks: content });

/**
 * Arbitrary documents of the given family that use only the profile's
 * features. `sheet.multiple` decides whether a workbook has more than one sheet.
 */
export const arbitraryDocument = (
  profile: Profile<any>,
  family: Family,
  options: ShapeOptions = {},
): Arbitrary.Arbitrary<Document> => {
  const confined = profile.onlyWithin.map((onlyWithin) => onlyWithin.feature);
  const has = (feature: Feature): boolean =>
    profile.features.has(feature) && !confined.includes(feature);
  const ctx: Ctx = {
    has,
    outside: has,
    options,
    rules: profile.notWithin,
    onlyWithin: profile.onlyWithin,
    fieldValues: profile.fieldValues,
    profile: (feature) => profile.features.has(feature),
    whole: profile.whole,
  };
  // enough body text to outweigh any generated run of headings or code
  const body = (text: string): ReadonlyArray<Block> =>
    options.bodyContext === true
      ? [
          new Para({
            content: [
              new Str({ text: globalThis.Array.from({ length: 60 }, () => text).join(" ") }),
            ],
          }),
        ]
      : [];
  return Match.value(family).pipe(
    Match.when("prose", () =>
      Arbitrary.map(blocks(ctx, 2, 5), (generated) =>
        documentOf([...body("Intro."), ...generated, ...body("Outro.")]),
      ),
    ),
    Match.when("deck", () => Arbitrary.map(slideShowOf(ctx), (show) => documentOf([show]))),
    Match.when("sheet", () =>
      Arbitrary.flatMap(int(1, has("sheet.multiple") ? 3 : 1), (count) =>
        Arbitrary.map(
          Arbitrary.all(Array.makeBy(count, (item) => sheetOf(`Sheet${item + 1}`, ctx))),
          documentOf,
        ),
      ),
    ),
    Match.exhaustive,
  );
};
