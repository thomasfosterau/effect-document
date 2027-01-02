/** The Markdown writer: a document -> Markdown that reads back as it. */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type {
  Block,
  CodeBlock,
  Header,
  Inline,
  Note,
  OrderedList,
  Table,
  TableRow,
} from "../schema/index.ts";
import { type Doc, type Profile } from "../profile/index.ts";
import { DocumentWriteError, makeWriter, text, type Writer } from "../io/index.ts";
import { checked, setting, settingOr } from "../io/settings.ts";
import * as C from "./characters.ts";
import { endBefore, type InlineContext, longestRun, writeInlines } from "./inlineWriter.ts";
import { type Issues, logIssues, note } from "./notes.ts";
import { CommonMark, Gfm, type GfmFeature } from "./profile.ts";
import { TASK } from "./reader.ts";

/** Options for the Markdown writers. */
export const MarkdownWriterOptions = Schema.Struct({
  /** What marks an item of a bullet list, `-` by default. A list right after another takes a different one. */
  bullet: setting(Schema.Literals(["-", "*", "+"])),
});
export type MarkdownWriterOptions = typeof MarkdownWriterOptions.Type;

/** The list item that blocks are in. */
interface Item {
  /** Whether its list has no blank lines. */
  readonly isTight: boolean;
  readonly marker: string;
}

type Bullet = "-" | "*" | "+";

/** `markdown` without the white space at its end that Markdown drops, which leaves a no-break space. */
const trimEnd = (markdown: string): string =>
  markdown.slice(
    0,
    endBefore(markdown, (code) => C.isBlank(code) || code === C.Newline),
  );

/** `content` with `first` before its first line and `rest` before the others, which a blank line has without its spaces. */
const prefix = (content: string, first: string, rest: string): string =>
  content
    .split("\n")
    .map((line, index) => (index === 0 ? first : rest) + line)
    .map((line, index) => (line === rest || (index === 0 && line === first) ? trimEnd(line) : line))
    .join("\n");

const isOneOf = ({ _tag }: Block, tags: ReadonlyArray<Block["_tag"]>): boolean =>
  tags.includes(_tag);

/** A list's blocks that a paragraph of a tight list can come right before. */
const canFollowText = (block: Block): boolean =>
  isOneOf(block, ["BulletList", "CodeBlock", "BlockQuote", "Header", "HorizontalRule"]) ||
  (Predicate.isTagged(block, "OrderedList") && startOf(block) === 1);

/** The number a list starts at, which Markdown gives up to nine digits. */
const startOf = ({ start }: OrderedList): number =>
  Option.match(start, {
    onNone: () => 1,
    onSome: (value) =>
      Number.isFinite(value) ? Math.min(999_999_999, Math.max(0, Math.round(value))) : 1,
  });

/** Whether `next` needs no blank line after `block` inside a tight list. */
const canAbut = (block: Block, next: Block): boolean =>
  Predicate.isTagged(block, "Plain")
    ? canFollowText(next)
    : isOneOf(block, ["CodeBlock", "Header", "HorizontalRule"]);

const isTight = (items: ReadonlyArray<ReadonlyArray<Block>>): boolean =>
  items.every((blocks) =>
    blocks.every((block, index) => {
      const next = blocks[index + 1];
      return !Predicate.isTagged(block, "Para") && (next === undefined || canAbut(block, next));
    }),
  );

const codeBlock = ({ text: code, language }: CodeBlock): string => {
  const info = Option.match(language, {
    onNone: () => "",
    onSome: (name) => name.trim().replace(/\s+/g, "-").replace(/[\\&]/g, "\\$&"),
  });
  const character = info.includes("`") ? "~" : "`";
  const fence = character.repeat(Math.max(3, longestRun(code, character) + 1));
  return `${fence}${info}\n${code.replace(/\r\n?/g, "\n")}${code === "" ? "" : "\n"}${fence}`;
};

const DELIMITER_ROW = { left: ":--", center: ":-:", right: "--:", default: "---" } as const;

/** Whether Markdown's tables have a place for all that `table` has. */
const isPlainTable = ({ caption, colSpecs, head, body, foot }: Table): boolean =>
  Option.isNone(caption) &&
  head.length <= 1 &&
  Array.isReadonlyArrayEmpty(foot) &&
  colSpecs.every(({ width }) => Option.isNone(width)) &&
  [...head, ...body].every(({ cells }) =>
    cells.every(({ rowSpan, colSpan }) => Option.isNone(rowSpan) && Option.isNone(colSpan)),
  );

/** How blocks are written. */
export interface BlockWriterSettings {
  readonly isGfm: boolean;
  readonly bullet: Bullet;
  /** What could not be kept is counted here. */
  readonly issues: Issues;
  /** The address an image is written with. */
  readonly imageUrl: (url: string) => string;
}

/** Writes the blocks of one document, gathering its footnotes and what it can't keep. */
export class BlockWriter {
  private readonly notes: globalThis.Array<Note> = [];

  private readonly settings: BlockWriterSettings;

  constructor(settings: BlockWriterSettings) {
    this.settings = settings;
  }

  document(blocks: ReadonlyArray<Block>): string {
    const body = this.blocks(blocks);
    const notes: globalThis.Array<string> = [];
    // a footnote's content can add others to the end
    for (let index = 0; index < this.notes.length; index++) {
      const content = this.blocks(this.notes[index]?.content ?? []);
      notes.push(trimEnd(prefix(content, `[^${index + 1}]: `, "    ")));
    }
    const parts = [body, ...notes].filter((part) => part !== "");
    return Array.isReadonlyArrayEmpty(parts) ? "" : `${parts.join("\n\n")}\n`;
  }

  private inlines(content: ReadonlyArray<Inline>, place: InlineContext["place"]): string {
    return writeInlines(content, {
      isGfm: this.settings.isGfm,
      imageUrl: this.settings.imageUrl,
      place,
      numberOf: (written) => this.notes.push(written),
    });
  }

  private blocks(blocks: ReadonlyArray<Block>, item: Option.Option<Item> = Option.none()): string {
    const separator = Option.exists(item, ({ isTight: tight }) => tight) ? "\n" : "\n\n";
    const written: globalThis.Array<string> = [];
    let marker = "";
    let last = "";
    for (const block of blocks) {
      const taken = last === block._tag ? marker : "";
      if (Predicate.isTagged(block, "BulletList"))
        marker = this.bulletFor([
          taken,
          // `- - -` is a rule
          ...Option.toArray(item).map((parent) => (last === "" ? parent.marker : "")),
        ]);
      else if (Predicate.isTagged(block, "OrderedList")) marker = this.delimiterAfter(block, taken);
      const markdown = this.block(block, marker, Option.isSome(item));
      if (markdown === "") continue;
      written.push(markdown);
      last = block._tag;
    }
    return written.join(separator);
  }

  /** A bullet other than those `taken` by the list it is in or the one before it, which it would be part of. */
  private bulletFor(taken: ReadonlyArray<string>): Bullet {
    return (
      ([this.settings.bullet, "-", "*", "+"] as const).find((bullet) => !taken.includes(bullet)) ??
      this.settings.bullet
    );
  }

  private delimiterAfter({ numberDelim }: OrderedList, previous: string): string {
    const own = Option.exists(
      numberDelim,
      (delim) => delim === "one-paren" || delim === "two-parens",
    )
      ? ")"
      : ".";
    return previous !== own ? own : own === "." ? ")" : ".";
  }

  private block(block: Block, marker: string, isInItem: boolean): string {
    return Match.value(block).pipe(
      Match.withReturnType<string>(),
      Match.tags({
        Plain: ({ content }) => this.inlines(content, "block"),
        Para: ({ content }) => this.inlines(content, "block"),
        Header: (header) => this.heading(header),
        CodeBlock: codeBlock,
        RawBlock: (raw) => raw.text.trimEnd(),
        BlockQuote: ({ content }) => prefix(this.blocks(content), "> ", "> "),
        // `---` under text is a heading, and after a bullet a longer rule
        HorizontalRule: () => (isInItem ? "___" : "---"),
        BulletList: ({ items }) => this.list(items, () => marker),
        OrderedList: (list) => this.orderedList(list, marker),
        Table: (table) => this.table(table),
      }),
      // outside the profiles, so `narrow` has taken it away
      Match.orElse(() => ""),
    );
  }

  private heading({ level, content }: Header): string {
    const line = this.inlines(content, "heading").replace(/(^|[ \t])(#+)$/, "$1\\$2");
    return trimEnd(`${"#".repeat(level)} ${line}`);
  }

  private orderedList(list: OrderedList, delimiter: string): string {
    if (Option.exists(list.numberStyle, (style) => style !== "decimal" && style !== "default"))
      note(this.settings.issues, "listNumbering");
    const start = startOf(list);
    return this.list(list.items, (index) => `${start + index}${delimiter}`);
  }

  private list(
    items: ReadonlyArray<ReadonlyArray<Block>>,
    markerOf: (index: number) => string,
  ): string {
    const tight = isTight(items);
    return items
      .map((blocks, index) => {
        const marker = markerOf(index);
        const content = this.item(blocks, { isTight: tight, marker });
        return trimEnd(prefix(content, `${marker} `, " ".repeat(marker.length + 1)));
      })
      .join(tight ? "\n" : "\n\n");
  }

  private item(blocks: ReadonlyArray<Block>, item: Item): string {
    const content = this.blocks(blocks, Option.some(item));
    if (!this.settings.isGfm) return content;
    return content.startsWith(TASK.open)
      ? `[ ] ${content.slice(TASK.open.length)}`
      : content.startsWith(TASK.done)
        ? `[x] ${content.slice(TASK.done.length)}`
        : content;
  }

  private table(table: Table): string {
    if (!isPlainTable(table)) note(this.settings.issues, "tableStructure");
    const rows = [...table.head, ...table.body, ...table.foot];
    const columns = rows.reduce(
      (most, { cells }) => Math.max(most, cells.length),
      table.colSpecs.length,
    );
    if (columns === 0 || Array.isReadonlyArrayEmpty(rows)) return "";
    const line = (cells: ReadonlyArray<string>) =>
      `|${Array.makeBy(columns, (index) => ` ${cells[index] ?? ""} `).join("|")}|`;
    const delimiters = Array.makeBy(
      columns,
      (index) =>
        DELIMITER_ROW[
          Option.getOrElse(
            Option.flatMap(Array.get(table.colSpecs, index), ({ align }) => align),
            (): keyof typeof DELIMITER_ROW => "default",
          )
        ],
    );
    const lines = rows.map((row) => line(this.cells(row)));
    // the head can't be left out, only left empty
    const [head, ...rest] = Array.isReadonlyArrayEmpty(table.head) ? [line([]), ...lines] : lines;
    const caption = Option.match(table.caption, {
      onNone: () => "",
      onSome: (content) => this.inlines(content, "block"),
    });
    return [...(caption === "" ? [] : [`${caption}\n`]), head, line(delimiters), ...rest].join(
      "\n",
    );
  }

  private cells({ cells }: TableRow): ReadonlyArray<string> {
    return cells.map(({ content }) => {
      const paragraphs = content.flatMap((block) =>
        Predicate.isTagged(block, "Plain") || Predicate.isTagged(block, "Para")
          ? [this.inlines(block.content, "cell")]
          : [],
      );
      if (paragraphs.length > 1) note(this.settings.issues, "cellParagraphs");
      return paragraphs.join("<br>").replaceAll("|", "\\|");
    });
  }
}

/** A writer of the dialect whose documents are in `profile`. */
const writerOf =
  <F extends GfmFeature>(format: string, profile: Profile<F>, isGfm: boolean) =>
  (given: MarkdownWriterOptions = {}): Writer<F> => {
    const bullet = settingOr(checked(MarkdownWriterOptions, given).bullet, "-");
    return makeWriter(format, profile, (doc: Doc<F>) =>
      Effect.gen(function* () {
        const issues: Issues = new Map();
        const writer = new BlockWriter({ isGfm, bullet, issues, imageUrl: (url) => url });
        const markdown = yield* Effect.try({
          try: () => writer.document(doc.blocks),
          // the only throw is a stack overflow
          catch: (cause) =>
            new DocumentWriteError({ format, reason: "Document nests too deep to write", cause }),
        });
        yield* logIssues(format, "write", issues);

        return text(markdown);
      }),
    );
  };

/** Create a writer of Markdown as GitHub renders it: with tables, strikeout, task lists, footnotes and maths. */
export const makeMarkdownWriter = writerOf("markdown", Gfm, true);

/** Create a writer of CommonMark without extensions. */
export const makeCommonMarkWriter = writerOf("commonmark", CommonMark, false);

/** A writer of Markdown as GitHub renders it, as a service: a program that depends on it can have one provided. */
export class MarkdownWriter extends Context.Service<MarkdownWriter, Writer<GfmFeature>>()(
  "@thomasfosterau/effect-document/MarkdownWriter",
) {
  /** The Markdown writer with its default options. */
  static readonly layer = Layer.sync(MarkdownWriter, () => makeMarkdownWriter());

  /** A Markdown writer with `options`. */
  static readonly layerWith = (options: MarkdownWriterOptions): Layer.Layer<MarkdownWriter> =>
    Layer.sync(MarkdownWriter, () => makeMarkdownWriter(options));
}
