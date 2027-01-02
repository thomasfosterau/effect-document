/**
 * A normal form for comparing a document with its round trip through a
 * format. Two documents with the same normal form say the same thing;
 * the normalisations are the representational choices the schema leaves open
 * and no format can be expected to keep:
 *
 * - inline content becomes a run of words and spaces: `Space` and `SoftBreak`
 *   are one space, whitespace carries no marks, nested or reordered marks are
 *   a set (superscript inside subscript, or the reverse, is the innermost),
 *   adjacent words with the same marks merge, whitespace at the edge of
 *   inline code is a space beside it, code spans separated by a space are one
 *   span, and block edges are trimmed;
 * - an image is a word, and so is a note, its content in normal form; they have no marks but the
 *   links and spans it is in;
 * - a `Span` is a mark only through its id (one without an id says nothing);
 * - `Plain` reads as `Para` (no writer here distinguishes a tight paragraph);
 * - a table's head, body and foot are one list of rows;
 * - a worksheet is its dense grid, so a gap and a blank cell read alike, and
 *   it loses trailing blank cells and rows (a sparse grid has no extent
 *   beyond its last value);
 * - document metadata is ignored (the readers add their own).
 *
 * Anything else that differs is a loss: the format's write profile claims a
 * feature its writer and reader don't preserve. The traversals at the end
 * rewrite a normal form, for the per-format limits in
 * `integration/profile-property.test.ts`.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import {
  type Attributes,
  type Block,
  type Comment,
  type Document,
  type Inline,
  type SheetCell,
  type Shape,
  type Worksheet,
  denseRows,
  inlinesToText,
} from "@thomasfosterau/effect-document/Document";

// ============================================================================
// The normal form
// ============================================================================

/** A normalised inline token: a word with its marks, a space, a line break or inline code. */
export type Token =
  | { readonly _tag: "Word"; readonly text: string; readonly marks: string }
  | { readonly _tag: "Space" }
  | { readonly _tag: "Break" }
  | { readonly _tag: "Code"; readonly text: string; readonly marks: string };

/** A normalised spreadsheet cell: its kind and value as text. */
interface NormalCell {
  readonly _tag: string;
  readonly value: string;
}

/** A normalised slide shape. */
interface NormalShape {
  readonly _tag: string;
  readonly placeholder: string;
  readonly content: ReadonlyArray<NormalBlock>;
}

/**
 * A normalised comment: who wrote it, when, whether it is resolved and
 * its initials (`meta`, one string), its body in normal form, and its replies.
 */
export interface NormalComment {
  readonly meta: string;
  readonly content: ReadonlyArray<NormalBlock>;
  readonly replies: ReadonlyArray<NormalComment>;
}

/** A normalised block. */
export type NormalBlock =
  | { readonly _tag: "Para"; readonly text: ReadonlyArray<Token> }
  | {
      readonly _tag: "Header";
      readonly level: number;
      readonly text: ReadonlyArray<Token>;
      /** The heading's id, empty when it has none. */
      readonly id: string;
    }
  | { readonly _tag: "Code"; readonly text: string }
  | { readonly _tag: "Rule" }
  | { readonly _tag: "Lines"; readonly lines: ReadonlyArray<ReadonlyArray<Token>> }
  | { readonly _tag: "Quote" | "Div"; readonly content: ReadonlyArray<NormalBlock> }
  | {
      readonly _tag: "Bullets" | "Ordered";
      readonly items: ReadonlyArray<ReadonlyArray<NormalBlock>>;
    }
  | {
      readonly _tag: "Table";
      readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<NormalBlock>>>;
    }
  | {
      readonly _tag: "Sheet";
      readonly name: string;
      readonly rows: ReadonlyArray<ReadonlyArray<NormalCell>>;
      /** The sheet's comments with their cells; empty when it has none. */
      readonly comments: ReadonlyArray<{ readonly cell: string; readonly comment: NormalComment }>;
    }
  | { readonly _tag: "Slides"; readonly slides: ReadonlyArray<ReadonlyArray<NormalShape>> }
  | { readonly _tag: "Other"; readonly node: string };

/** A document's normal form. */
export type Normal = ReadonlyArray<NormalBlock>;

// ============================================================================
// Normalising
// ============================================================================

/** `xs` without its trailing items that satisfy `predicate`. */
const dropRightWhile = <A>(xs: ReadonlyArray<A>, predicate: (a: A) => boolean): Array<A> =>
  Array.reverse(Array.dropWhile(Array.reverse(xs), predicate));

const VERTICAL: ReadonlySet<string> = new Set(["Superscript", "Subscript"]);

/** The marks in effect inside `mark`, as a canonical string (sorted, deduplicated). */
const withMark = (marks: string, mark: string): string =>
  Array.sort(
    Array.dedupe([
      // a run is raised or lowered, not both: the innermost wins
      ...marks
        .split("|")
        .filter((part) => part !== "" && !(VERTICAL.has(part) && VERTICAL.has(mark))),
      mark,
    ]),
    Order.String,
  ).join("|");

const SPACE: Token = { _tag: "Space" };

const wordsOf = (text: string, marks: string): ReadonlyArray<Token> =>
  text
    .split(/(\s+)/)
    .flatMap((part): ReadonlyArray<Token> =>
      String.isEmpty(part)
        ? []
        : /^\s+$/.test(part)
          ? [SPACE]
          : [{ _tag: "Word", text: part, marks }],
    );

/** Inline code as a token; whitespace at its edges is a space beside it. */
const codeOf = (text: string, marks: string): ReadonlyArray<Token> => [
  ...(/^\s/.test(text) ? [SPACE] : []),
  ...(String.isEmpty(text.trim()) ? [] : [{ _tag: "Code", text: text.trim(), marks } as const]),
  ...(/\s$/.test(text) ? [SPACE] : []),
];

/** The links and spans among `marks`. */
const linkMarks = (marks: string): string =>
  marks
    .split("|")
    .filter((mark) => mark.startsWith("link:") || mark.startsWith("span:"))
    .join("|");

/** A paragraph without text: a note of one alone says nothing, as one without blocks. */
const isEmptyPara = (block: NormalBlock): boolean =>
  Predicate.isTagged(block, "Para") && Array.isReadonlyArrayEmpty(block.text);

const tokensOf = (inlines: ReadonlyArray<Inline>, marks: string): ReadonlyArray<Token> =>
  inlines.flatMap((inline): ReadonlyArray<Token> =>
    Match.value(inline).pipe(
      Match.tag("Str", ({ text }) => wordsOf(text, marks)),
      Match.tag("Space", "SoftBreak", (): ReadonlyArray<Token> => [SPACE]),
      Match.tag("LineBreak", (): ReadonlyArray<Token> => [{ _tag: "Break" }]),
      Match.tag("Code", ({ text }) => codeOf(text, marks)),
      Match.tag("Link", ({ content, target }) =>
        tokensOf(content, withMark(marks, `link:${target.url}`)),
      ),
      Match.tag("Quoted", ({ content, quoteType }) =>
        tokensOf(content, withMark(marks, `quoted:${quoteType}`)),
      ),
      Match.tag(
        "Emph",
        "Strong",
        "Underline",
        "Strikeout",
        "Superscript",
        "Subscript",
        "SmallCaps",
        (node) => tokensOf(node.content, withMark(marks, node._tag)),
      ),
      // a span says something only through its id
      Match.tag("Span", ({ content, attr }) =>
        tokensOf(
          content,
          Option.match(idOf(attr), {
            onNone: () => marks,
            onSome: (id) => withMark(marks, `span:${id}`),
          }),
        ),
      ),
      Match.tag("Image", ({ alt, target }): ReadonlyArray<Token> => [
        {
          _tag: "Word",
          text: `<Image ${target.url} ${inlinesToText(alt)}>`,
          marks: linkMarks(marks),
        },
      ]),
      Match.tag("Note", ({ content }): ReadonlyArray<Token> => [
        {
          _tag: "Word",
          text: `<Note ${encodeJson(normalizeBlocks(content).filter((block) => !isEmptyPara(block)))}>`,
          marks: linkMarks(marks),
        },
      ]),
      Match.orElse((node): ReadonlyArray<Token> => [
        { _tag: "Word", text: `<${node._tag}>`, marks },
      ]),
    ),
  );

const isSpace = Predicate.isTagged("Space");
const isBreak = Predicate.isTagged("Break");
const isWord = Predicate.isTagged("Word");
const isCode = Predicate.isTagged("Code");

/** Append `token` to `out`, merging it into the last token with `join` where that gives one. */
const pushJoined =
  (join: (out: ReadonlyArray<Token>, token: Token) => Option.Option<Token | "drop">) =>
  (out: Array<Token>, token: Token): Array<Token> => {
    const joined = join(out, token);
    if (Option.isNone(joined)) out.push(token);
    else if (joined.value !== "drop") out[out.length - 1] = joined.value;
    return out;
  };

/** Whether `token` is a space or line break: whitespace that ends a run of text. */
const isGap = (token?: Token): boolean => token === undefined || isSpace(token) || isBreak(token);

type WordToken = Extract<Token, { readonly _tag: "Word" }>;
type CodeToken = Extract<Token, { readonly _tag: "Code" }>;

/** `prev` and `word` as one word, when `prev` is a word with the same marks. */
const joinWord = (prev: Option.Option<Token>, word: WordToken): Option.Option<Token> =>
  prev.pipe(
    Option.filter((item): item is WordToken => isWord(item) && item.marks === word.marks),
    Option.map((item) => ({ ...item, text: item.text + word.text })),
  );

/**
 * Spaces collapse: one at the start, after a space or before a line break is
 * layout. Same-marked words merge.
 */
const joinToken = (out: ReadonlyArray<Token>, token: Token): Option.Option<Token | "drop"> =>
  Match.valueTags(token, {
    Space: () => (isGap(out.at(-1)) ? Option.some("drop" as const) : Option.none()),
    Break: (br) => (isSpace(out.at(-1)) ? Option.some(br) : Option.none()),
    Word: (word) => joinWord(Array.last(out), word),
    Code: () => Option.none(),
  });

/** `a` and `token` as one code span, when both are code with the same marks. */
const joinCode = (prev: Option.Option<Token>, token: Token): Option.Option<Token> =>
  isCode(token)
    ? prev.pipe(
        Option.filter((value): value is CodeToken => isCode(value) && value.marks === token.marks),
        Option.map((value) => ({ ...value, text: `${value.text} ${token.text}` })),
      )
    : Option.none();

/** Inline code, a space and inline code with the same marks: one code span. */
const pushCode = (merged: Array<Token>, token: Token): Array<Token> => {
  const other = merged.at(-1);
  const joined =
    other !== undefined && isSpace(other)
      ? joinCode(Array.get(merged, merged.length - 2), token)
      : Option.none();
  if (Option.isSome(joined)) merged.splice(-2, 2, joined.value);
  else merged.push(token);
  return merged;
};

/** Tokens in normal form: spaces collapsed, words merged, trimmed, code spans merged. */
export const normalizeTokens = (tokens: ReadonlyArray<Token>): ReadonlyArray<Token> =>
  dropRightWhile(tokens.reduce<Array<Token>>(pushJoined(joinToken), []), isSpace).reduce<
    Array<Token>
  >(pushCode, []);

/** Inline content in normal form. */
const normalizeInlines = (inlines: ReadonlyArray<Inline>): ReadonlyArray<Token> =>
  normalizeTokens(tokensOf(inlines, ""));

/** A block in normal form. */
const normalizeBlock = (block: Block): NormalBlock =>
  Match.value(block).pipe(
    Match.tag("Para", "Plain", ({ content }): NormalBlock => ({
      _tag: "Para",
      text: normalizeInlines(content),
    })),
    Match.tag("Header", ({ level, content, attr }): NormalBlock => ({
      _tag: "Header",
      level,
      text: normalizeInlines(content),
      id: Option.getOrElse(idOf(attr), () => ""),
    })),
    Match.tag("CodeBlock", ({ text }): NormalBlock => ({
      _tag: "Code",
      text: text.replace(/\n+$/, ""),
    })),
    Match.tag("HorizontalRule", (): NormalBlock => ({ _tag: "Rule" })),
    Match.tag("LineBlock", ({ lines }): NormalBlock => ({
      _tag: "Lines",
      lines: lines.map(normalizeInlines),
    })),
    Match.tag("BlockQuote", ({ content }): NormalBlock => ({
      _tag: "Quote",
      content: normalizeBlocks(content),
    })),
    Match.tag("Div", ({ content }): NormalBlock => ({
      _tag: "Div",
      content: normalizeBlocks(content),
    })),
    Match.tag("BulletList", ({ items }): NormalBlock => ({
      _tag: "Bullets",
      items: items.map(normalizeBlocks),
    })),
    Match.tag("OrderedList", ({ items }): NormalBlock => ({
      _tag: "Ordered",
      items: items.map(normalizeBlocks),
    })),
    Match.tag("Table", ({ head, body, foot }): NormalBlock => ({
      _tag: "Table",
      rows: [...head, ...body, ...foot].map((row) =>
        row.cells.map((cell) => normalizeBlocks(cell.content)),
      ),
    })),
    Match.tag("Worksheet", (sheet): NormalBlock => ({
      _tag: "Sheet",
      name: sheet.name,
      rows: normalizeGrid(sheet),
      comments: Option.getOrElse(sheet.comments, () => []).map(({ row, col, comment }) => ({
        cell: `${row},${col}`,
        comment: normalizeComment(comment),
      })),
    })),
    Match.tag("SlideShow", ({ slides }): NormalBlock => ({
      _tag: "Slides",
      slides: slides.map((slide) => slide.shapes.map(normalizeShape)),
    })),
    Match.orElse((node): NormalBlock => ({ _tag: "Other", node: node._tag })),
  );

/** A node's id, if its attributes have one. */
const idOf = (attr: Option.Option<Attributes>): Option.Option<string> =>
  Option.flatMap(attr, (value) => value.id);

/** A comment in normal form: its body normalised as any blocks are. */
const normalizeComment = (comment: Comment): NormalComment => ({
  meta: [
    Option.getOrElse(comment.author, () => ""),
    Option.getOrElse(comment.initials, () => ""),
    Option.match(comment.date, { onNone: () => "", onSome: (data) => data.toISOString() }),
    globalThis.String(Option.getOrElse(comment.resolved, () => "")),
  ].join("|"),
  content: normalizeBlocks(comment.content),
  replies: comment.replies.map(normalizeComment),
});

/** Blocks in normal form. */
const normalizeBlocks = (blocks: ReadonlyArray<Block>): Normal => blocks.map(normalizeBlock);

const normalizeShape = (shape: Shape): NormalShape =>
  Match.value(shape).pipe(
    Match.tag("TextBox", ({ content }) => ({
      _tag: "TextBox",
      placeholder: "",
      content: normalizeBlocks(content),
    })),
    Match.tag("Placeholder", ({ placeholderType, content }) => ({
      _tag: "Placeholder",
      placeholder: placeholderType,
      content: normalizeBlocks(content),
    })),
    Match.orElse((node) => ({ _tag: node._tag, placeholder: "", content: [] })),
  );

/** Inline content as the text a cell holds: words as they are, a space as one, a break as a line break. */
const cellText = (inlines: ReadonlyArray<Inline>): string =>
  inlines
    .map((inline) =>
      Predicate.isTagged(inline, "Str")
        ? inline.text
        : Predicate.isTagged(inline, "Space")
          ? " "
          : Predicate.isTagged(inline, "SoftBreak") || Predicate.isTagged(inline, "LineBreak")
            ? "\n"
            : Predicate.hasProperty(inline, "content") && globalThis.Array.isArray(inline.content)
              ? cellText(inline.content)
              : "",
    )
    .join("");

const normalizeCell = (cell: SheetCell): NormalCell =>
  Match.value(cell).pipe(
    Match.tag("CellText", "CellError", ({ _tag, value }) => ({ _tag, value })),
    Match.tag("CellNumber", ({ value }) => ({
      _tag: "CellNumber",
      value: globalThis.String(value),
    })),
    Match.tag("CellBoolean", ({ value }) => ({
      _tag: "CellBoolean",
      value: globalThis.String(value),
    })),
    Match.tag("CellBlank", () => ({ _tag: "CellBlank", value: "" })),
    Match.tag("CellFormula", ({ formula, result }) => ({
      _tag: "CellFormula",
      // an error in brackets, so that it isn't its literal as text
      value: `${formula} = ${encodeJson(
        Option.getOrNull(
          Option.map(result, (value) => (Predicate.isObject(value) ? [value.value] : value)),
        ),
      )}`,
    })),
    Match.tag("CellDate", ({ value }) => ({ _tag: "CellDate", value: DateTime.formatIso(value) })),
    // a rich cell is its runs in normal form; one with no mark says what a text cell does
    Match.tag("CellRichText", ({ runs }): NormalCell => {
      const tokens = normalizeInlines(runs);
      return tokens.some((token) => "marks" in token && token.marks !== "")
        ? { _tag: "CellRichText", value: encodeJson(tokens) }
        : { _tag: "CellText", value: cellText(runs) };
    }),
    Match.exhaustive,
  );

/**
 * A worksheet's dense grid, each row up to its own last cell. The arbitrary
 * sheets are a few cells wide and tall, far inside the dense-view budget.
 */
const denseGrid = (sheet: Worksheet): ReadonlyArray<ReadonlyArray<SheetCell>> =>
  Result.getOrElse(denseRows(sheet, { rectangular: Option.some(false) }), () => []);

const normalizeGrid = (sheet: Worksheet): ReadonlyArray<ReadonlyArray<NormalCell>> =>
  dropRightWhile(
    denseGrid(sheet).map((cells) =>
      dropRightWhile(cells, Predicate.isTagged("CellBlank")).map(normalizeCell),
    ),
    Array.isReadonlyArrayEmpty,
  );

/** A document in normal form (its blocks; metadata is ignored). */
export const normalize = (doc: Document): Normal => normalizeBlocks(doc.blocks);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** A normal form as JSON, to compare and to print. */
export const normalJson = (normal: Normal): string => encodeJson(normal);

// ============================================================================
// Rewriting a normal form
// ============================================================================

/** Rewrite every list of blocks in a normal form, innermost first. */
export const mapBlockLists = (normal: Normal, transform: (blocks: Normal) => Normal): Normal => {
  const list = (blocks: Normal): Normal => transform(blocks.map(block));
  const block = (normalBlock: NormalBlock): NormalBlock =>
    Match.value(normalBlock).pipe(
      Match.tag("Quote", "Div", (query): NormalBlock => ({
        ...query,
        content: list(query.content),
      })),
      Match.tag("Bullets", "Ordered", (item): NormalBlock => ({
        ...item,
        items: item.items.map(list),
      })),
      Match.tag("Table", (target): NormalBlock => ({
        ...target,
        rows: target.rows.map((row) => row.map(list)),
      })),
      Match.tag("Slides", (state): NormalBlock => ({
        ...state,
        slides: state.slides.map((shapes) =>
          shapes.map((shape) => ({ ...shape, content: list(shape.content) })),
        ),
      })),
      Match.orElse((other) => other),
    );
  return list(normal);
};

/** Rewrite every block in a normal form. */
export const mapBlocks = (normal: Normal, transform: (block: NormalBlock) => NormalBlock): Normal =>
  mapBlockLists(normal, (blocks) => blocks.map(transform));
