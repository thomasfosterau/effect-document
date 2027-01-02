/**
 * A text storage as blocks: its paragraphs with their styles, and what is
 * placed in the text.
 *
 * A storage keeps its text as one string and everything else in tables of
 * `(character index, value)` entries, each holding until the next. Indexes
 * count UTF-16 units, as strings here do.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  addResource,
  type Block,
  cellToText,
  DEFAULT_MAX_DENSE_CELLS,
  displayText,
  Emph,
  Header,
  Image,
  type Inline,
  LineBreak,
  Link,
  type MergeRange,
  Note,
  Para,
  Plain,
  type Resource,
  type Resources,
  resourceUrl,
  rowEntries,
  type SheetCell,
  SmallCaps,
  SoftBreak,
  Str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  Underline,
} from "../schema/index.ts";
import { ListStack } from "../io/lists.ts";
import { codecError } from "./errors.ts";
import { embedded, embeddedAll, type Objects, payloadOf, referenced } from "./objects.ts";
import {
  decodeUtf8,
  type Field,
  getAllBytes,
  getBigInt,
  getBytes,
  parseMessage,
} from "./protobuf.ts";
import { STORAGE_TEXT_FIELD, TSWP_SHAPE_INFO_ARCHIVE, TSWP_STORAGE_ARCHIVE } from "./registry.ts";
import { referenceAt } from "./resolver.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "./schema.generated.ts";
import { makeStyles, over, PLAIN, STYLE_TYPES, type TextStyle } from "./styles.ts";
import type { NumbersTable } from "./tables.ts";
import { PARAGRAPH_BREAK } from "./text.ts";
import { varintOr0 } from "./varint.ts";

const STORAGE = FIELDS["TSWP.StorageArchive"];
const OBJECT_ENTRY = FIELDS["TSWP.ObjectAttributeTable.ObjectAttribute"];
const PARA_ENTRY = FIELDS["TSWP.ParaDataAttributeTable.ParaDataAttribute"];
const SHAPE = FIELDS["TSWP.ShapeInfoArchive"];
const IMAGE = FIELDS["TSD.ImageArchive"];
const SCRIPT = ENUMS["TSWP.CharacterStylePropertiesArchive.SuperscriptType"];
const CAPS = ENUMS["TSWP.CharacterStylePropertiesArchive.CapitalizationType"];

const ATTACHMENT: ReadonlySet<number> = new Set(TYPE_IDS["TSWP.DrawableAttachmentArchive"]);
const FOOTNOTE: ReadonlySet<number> = new Set(TYPE_IDS["TSWP.FootnoteReferenceAttachmentArchive"]);
const HYPERLINK: ReadonlySet<number> = new Set(TYPE_IDS["TSWP.HyperlinkFieldArchive"]);
const IMAGE_TYPE: ReadonlySet<number> = new Set(TYPE_IDS["TSD.ImageArchive"]);
const SHAPE_TYPE: ReadonlySet<number> = new Set([TSWP_SHAPE_INFO_ARCHIVE]);

/** The message types {@link makeBodyReader} looks up, those of tables aside. */
export const BODY_TYPES: ReadonlySet<number> = new Set([
  ...STYLE_TYPES,
  ...TSWP_STORAGE_ARCHIVE,
  ...ATTACHMENT,
  ...FOOTNOTE,
  ...HYPERLINK,
  ...IMAGE_TYPE,
  ...SHAPE_TYPE,
]);

/** The data file an image shows. */
export const imageData = (image: ReadonlyArray<Field>): Option.Option<bigint> =>
  getBytes(image, IMAGE.data).pipe(
    Option.orElse(() => getBytes(image, IMAGE.originalData)),
    Option.flatMap((data) => getBigInt(parseMessage(data), FIELDS["TSP.DataReference"].identifier)),
  );

/** The data files of every image placed in a text, so that they can be read before the text is. */
export const placedImages = (objects: Objects): ReadonlySet<bigint> =>
  new Set(
    globalThis.Array.from(objects.values()).flatMap((iworkObject) =>
      Array.fromOption(
        payloadOf(objects, Option.some(iworkObject.identifier), ATTACHMENT).pipe(
          Option.flatMap((attachment) => imageData(drawableOf(objects, attachment, IMAGE_TYPE))),
        ),
      ),
    ),
  );

/** The storage of a shape's text. */
export const shapeStorage = (shape: ReadonlyArray<Field>): Option.Option<bigint> =>
  Option.orElse(referenceAt(shape, SHAPE.owned_storage), () =>
    referenceAt(shape, SHAPE.deprecated_storage),
  );

/** The fields of the drawable an attachment places, or none when it isn't one of `types`. */
const drawableOf = (
  objects: Objects,
  attachment: Uint8Array,
  types: ReadonlySet<number>,
): ReadonlyArray<Field> =>
  referenced(
    objects,
    parseMessage(attachment),
    FIELDS["TSWP.DrawableAttachmentArchive"].drawable,
    types,
  );

/** A table of a storage: what holds from each index until the next entry's. */
type Entries<A> = ReadonlyArray<readonly [index: number, value: A]>;

/** Walks a table's entries forward: asked about positions in ascending order. */
class Cursor<A> {
  private readonly entries: Entries<A>;
  private i = -1;
  constructor(entries: Entries<A>) {
    this.entries = entries;
  }
  /** What holds at `position`; none before the first entry. */
  at(position: number): Option.Option<A> {
    while ((this.entries[this.i + 1]?.[0] ?? Infinity) <= position) this.i++;
    return Option.map(Option.fromUndefinedOr(this.entries[this.i]), ([, value]) => value);
  }
  /** Where what {@link at} last found stops holding. */
  end(): number {
    return this.entries[this.i + 1]?.[0] ?? Infinity;
  }
}

/** The objects an `ObjectAttributeTable` names; none where an entry names nothing. */
const objectEntries = (
  storage: ReadonlyArray<Field>,
  count: number,
): Entries<Option.Option<bigint>> =>
  embeddedAll(embedded(storage, count), FIELDS["TSWP.ObjectAttributeTable"].entries).map(
    (entry) => [
      varintOr0(entry, OBJECT_ENTRY.character_index),
      referenceAt(entry, OBJECT_ENTRY.object),
    ],
  );

/** The entries of an `ObjectAttributeTable` that name an object. */
const namedEntries = (storage: ReadonlyArray<Field>, count: number): Entries<bigint> =>
  objectEntries(storage, count).flatMap(([index, id]) =>
    Array.fromOption(Option.map(id, (value) => [index, value] as const)),
  );

/** A cursor over the first number of a `ParaDataAttributeTable`'s entries. */
const paragraphData = (storage: ReadonlyArray<Field>, count: number): Cursor<number> =>
  new Cursor(
    embeddedAll(embedded(storage, count), FIELDS["TSWP.ParaDataAttributeTable"].entries).map(
      (entry) => [varintOr0(entry, PARA_ENTRY.character_index), varintOr0(entry, PARA_ENTRY.first)],
    ),
  );

const FOOTNOTE_MARK = "\u000E";

/** A storage's text and tables. */
interface Storage {
  readonly text: string;
  readonly styles: Cursor<bigint>;
  readonly listStyles: Cursor<bigint>;
  readonly listLevels: Cursor<number>;
  readonly listStarts: Cursor<number>;
  /** Whether it says where its lists start. */
  readonly numbered: boolean;
  readonly characters: Cursor<Option.Option<bigint>>;
  readonly fields: Cursor<Option.Option<bigint>>;
  readonly attachments: ReadonlyMap<number, bigint>;
  readonly footnotes: ReadonlyMap<number, bigint>;
}

const storageOf = (payload: Uint8Array): Storage => {
  const fields = parseMessage(payload);
  const footnotes = new Map(namedEntries(fields, STORAGE.table_footnote));
  const text = getAllBytes(fields, STORAGE_TEXT_FIELD).map(decodeUtf8).join("");
  return {
    // whatever character holds a footnote's place, it isn't text
    text: Array.fromIterable(footnotes.keys()).reduce(
      (marked, at) => marked.slice(0, at) + FOOTNOTE_MARK + marked.slice(at + 1),
      text,
    ),
    // a paragraph entry without a style keeps the last one
    styles: new Cursor(namedEntries(fields, STORAGE.table_para_style)),
    listStyles: new Cursor(namedEntries(fields, STORAGE.table_list_style)),
    listLevels: paragraphData(fields, STORAGE.table_para_data),
    listStarts: paragraphData(fields, STORAGE.table_para_starts),
    numbered: Option.isSome(getBytes(fields, STORAGE.table_para_starts)),
    characters: new Cursor(objectEntries(fields, STORAGE.table_char_style)),
    fields: new Cursor(objectEntries(fields, STORAGE.table_smartfield)),
    attachments: new Map(namedEntries(fields, STORAGE.table_attachment)),
    footnotes,
  };
};

/** A stretch of a paragraph with one look and one link. */
interface Run {
  readonly style: TextStyle;
  readonly link: Option.Option<bigint>;
  readonly content: Inline[];
}

/** A paragraph's inline content, and the blocks placed in it. */
interface Pieces {
  readonly runs: Run[];
  readonly blocks: Block[];
}

const isOn = (value: Option.Option<number>): boolean =>
  Option.exists(value, (count) => count !== 0);

/** What wraps a run's content, innermost first. */
const WRAPPERS: ReadonlyArray<
  readonly [when: (style: TextStyle) => boolean, wrap: (content: Inline[]) => Inline]
> = [
  [
    (textStyle) => Option.contains(textStyle.superscript, SCRIPT.kSuperscript),
    (content) => new Superscript({ content }),
  ],
  [
    (textStyle) => Option.contains(textStyle.superscript, SCRIPT.kSubscript),
    (content) => new Subscript({ content }),
  ],
  [
    (textStyle) => Option.contains(textStyle.capitalization, CAPS.kSmallCaps),
    (content) => new SmallCaps({ content }),
  ],
  [(textStyle) => isOn(textStyle.strikethru), (content) => new Strikeout({ content })],
  [(textStyle) => isOn(textStyle.underline), (content) => new Underline({ content })],
  [(textStyle) => isOn(textStyle.italic), (content) => new Emph({ content })],
  [(textStyle) => isOn(textStyle.bold), (content) => new Strong({ content })],
];

const styled = (run: Run): Inline[] =>
  WRAPPERS.reduce(
    (content, [when, wrap]) => (when(run.style) ? [wrap(content)] : content),
    run.content,
  );

const sameLook = (left: TextStyle, right: TextStyle): boolean =>
  WRAPPERS.every(([when]) => when(left) === when(right));

/** Add text to a run, joining it to text already at its end. */
const addString = (content: Inline[], text: string): void => {
  const last = content.at(-1);
  if (Predicate.isTagged(last, "Str"))
    content[content.length - 1] = new Str({ text: last.text + text });
  else content.push(new Str({ text }));
};

const sameLink = Option.makeEquivalence<bigint>((left, right) => left === right);

/** The run that text at the end of a paragraph so far belongs to. */
const runFor = (runs: Run[], style: TextStyle, link: Option.Option<bigint>): Run => {
  const last = runs.at(-1);
  if (last !== undefined && sameLook(last.style, style) && sameLink(last.link, link)) return last;
  const run: Run = { style, link, content: [] };
  runs.push(run);
  return run;
};

/** Whether a paragraph holds more than white space. */
const hasContent = (runs: ReadonlyArray<Run>): boolean =>
  runs.some((run) =>
    run.content.some((inline) =>
      Predicate.isTagged(inline, "Str")
        ? inline.text.trim() !== ""
        : !Predicate.isTagged(inline, "LineBreak"),
    ),
  );

/**
 * An inline object (U+FFFC), a footnote's mark (U+000E) or a line break that
 * doesn't end the paragraph (U+2028).
 */
// oxlint-disable-next-line no-control-regex -- a footnote's mark is a control character
const SPECIAL = /([\uFFFC\u000E\u2028])/;

/** What ends a line of a cell: a paragraph's end, or a line break inside one. */
// oxlint-disable-next-line no-control-regex -- the breaks are control characters
const CELL_LINE_BREAK = /[\n\u0004-\u0006\u2028]/;

/** The largest table, in cells, whose empty rows and columns are kept. */
const MAX_EMPTY_CELLS = 100_000;

const span = (from: number, to: number): Option.Option<number> =>
  to > from ? Option.some(to - from + 1) : Option.none();

/** A cell's text, on its own without a paragraph's spacing. */
const cellBlocks = (blocks: Block[]): Block[] => {
  const [first, ...rest] = blocks;
  return Predicate.isTagged(first, "Para") && Array.isReadonlyArrayEmpty(rest)
    ? [new Plain({ content: first.content })]
    : blocks;
};

/** A table's rows and columns: all of them, or up to the last ones used when it is mostly empty. */
const gridOf = (table: NumbersTable): NumbersTable["size"] => {
  if (table.size.rows * table.size.columns <= MAX_EMPTY_CELLS) return table.size;
  const rows = table.rows.reduce((total, row) => Math.max(total, row.index + 1), 0);
  const columns = table.rows.reduce((total, row) => Math.max(total, row.cells.length), 0);
  if (rows * columns > DEFAULT_MAX_DENSE_CELLS)
    throw codecError("LimitExceeded", `a table of ${rows} by ${columns} cells`);
  return { rows, columns };
};

/** The positions in `grid` that `merge` covers, its own first cell aside. */
const coveredBy = (merge: MergeRange, grid: NumbersTable["size"]): ReadonlyArray<string> => {
  const covered: string[] = [];
  for (let row = merge.fromRow; row <= Math.min(merge.toRow, grid.rows - 1); row++)
    for (let col = merge.fromCol; col <= Math.min(merge.toCol, grid.columns - 1); col++)
      if (row !== merge.fromRow || col !== merge.fromCol) covered.push(`${row}:${col}`);
  return covered;
};

/** What a cell shows: its value in its format, or as it is when it has none. */
const textOf = (cell: SheetCell): string =>
  Option.isSome(cell.style) ? displayText(cell) : cellToText(cell);

/** A table as a prose table: the blocks of each rich text cell, and any other as text. */
const tableBlock = (table: NumbersTable, richText: (storage: bigint) => Block[]): Table => {
  const cells = new Map(
    table.rows.map((row) => [
      row.index,
      new Map(rowEntries(row).map(([col, sheetCell]) => [col, textOf(sheetCell)])),
    ]),
  );
  const grid = gridOf(table);
  const anchors = new Map(
    table.merges.map((merge) => [`${merge.fromRow}:${merge.fromCol}`, merge]),
  );
  const covered = new Set(table.merges.flatMap((merge) => coveredBy(merge, grid)));
  const cellAt = (row: number, col: number): TableCell => {
    const merge = Option.fromUndefinedOr(anchors.get(`${row}:${col}`));
    const value = cells.get(row)?.get(col) ?? "";
    const storage = Option.fromUndefinedOr(table.richText.get(`${row}:${col}`));
    return new TableCell({
      rowSpan: Option.flatMap(merge, (mergeRange) => span(mergeRange.fromRow, mergeRange.toRow)),
      colSpan: Option.flatMap(merge, (mergeRange) => span(mergeRange.fromCol, mergeRange.toCol)),
      content: Option.match(storage, {
        onSome: (id) => cellBlocks(richText(id)),
        onNone: () => (value === "" ? [] : [new Plain({ content: [new Str({ text: value })] })]),
      }),
    });
  };
  const rows = globalThis.Array.from(
    { length: grid.rows },
    (_, row) =>
      new TableRow({
        cells: globalThis.Array.from({ length: grid.columns }, (_cell, col) => col).flatMap((col) =>
          covered.has(`${row}:${col}`) ? [] : [cellAt(row, col)],
        ),
      }),
  );
  const bodyEnd = Math.max(rows.length - table.footerRows, table.headerRows);
  return new Table({
    caption:
      table.named && table.name !== ""
        ? Option.some([new Str({ text: table.name })])
        : Option.none(),
    colSpecs: [],
    head: rows.slice(0, table.headerRows),
    body: rows.slice(table.headerRows, bodyEnd),
    foot: rows.slice(bodyEnd),
  });
};

/** How deeply text boxes and notes may be placed in each other. */
const MAX_DEPTH = 32;

/** What a body is read from. */
export interface BodySources {
  readonly objects: Objects;
  /** The table with this identifier, or none when the object isn't one. */
  readonly readTable: (id: bigint) => Option.Option<NumbersTable>;
  /** The data files read for {@link placedImages}; one that couldn't be is left out. */
  readonly images: ReadonlyMap<bigint, Resource>;
}

/** A cell's text: its lines joined by soft breaks, without the labels of those that are list items. */
export interface CellText {
  readonly runs: ReadonlyArray<Inline>;
  readonly labelled: boolean;
}

/** Reads a document's storages, each at most once. */
export interface BodyReader {
  /** The blocks of the storage with this identifier; none when it was already read. */
  readonly blocks: (id: bigint) => Block[];
  /** The blocks of the storage of a title: headings of level 1, whatever their style. */
  readonly title: (id: bigint) => Block[];
  /** The table with this identifier, or none when the object isn't one or has no cells. */
  readonly table: (id: bigint) => Option.Option<Table>;
  /** An image, from its fields; none when its file wasn't read. */
  readonly image: (image: ReadonlyArray<Field>) => Option.Option<Image>;
  /** The text of a spreadsheet cell's storage: its lines, and whether any had a list's label. */
  readonly cellText: (id: bigint) => CellText;
  /** The images the blocks read so far refer to. */
  readonly resources: () => Resources;
  /** How many objects placed in the text were left out. */
  readonly skipped: () => number;
}

/** A reader of the text storages in `sources`. Throws an `IworkError` when one is malformed. */
export const makeBodyReader = ({ objects, readTable, images }: BodySources): BodyReader => {
  const styles = makeStyles(objects);
  const read = new Set<bigint>();
  let resources: Resources = {};
  let skipped = 0;
  let depth = 0;

  const imageOf = (image: ReadonlyArray<Field>): Option.Option<Image> =>
    Option.map(
      Option.flatMap(imageData(image), (id) => Option.fromUndefinedOr(images.get(id))),
      (resource) => {
        const added = addResource(resources, resource);
        resources = added.resources;
        const alt = getBytes(
          embedded(image, IMAGE.super),
          FIELDS["TSD.DrawableArchive"].accessibility_description,
        );
        return new Image({
          alt: Array.fromOption(alt).map((bytes) => new Str({ text: decodeUtf8(bytes) })),
          target: { url: resourceUrl(added.id) },
        });
      },
    );

  const tableAt = (id: bigint): Option.Option<Table> =>
    readTable(id).pipe(
      Option.filter(({ size }) => size.rows > 0),
      Option.map((table) => tableBlock(table, blocks)),
    );

  /** A table's block, or the blocks of a text box; `None` for an object that is neither, or has no text. */
  const placedBlocks = (attachment: Uint8Array): Option.Option<Block[]> => {
    const table = Option.flatMap(
      referenceAt(parseMessage(attachment), FIELDS["TSWP.DrawableAttachmentArchive"].drawable),
      readTable,
    );
    if (Option.isSome(table))
      return Option.some(table.value.size.rows === 0 ? [] : [tableBlock(table.value, blocks)]);
    return shapeStorage(drawableOf(objects, attachment, SHAPE_TYPE)).pipe(
      Option.map(blocks),
      Option.filter((found) => !Array.isReadonlyArrayEmpty(found)),
    );
  };

  /** Add the object at `index` to a paragraph: an image or a note in its text, anything else after it. */
  const place = (storage: Storage, index: number, pieces: Pieces, run: Run): void => {
    const footnote = Option.flatMap(
      payloadOf(objects, Option.fromUndefinedOr(storage.footnotes.get(index)), FOOTNOTE),
      (payload) =>
        referenceAt(
          parseMessage(payload),
          FIELDS["TSWP.FootnoteReferenceAttachmentArchive"].contained_storage,
        ),
    );
    if (Option.isSome(footnote)) {
      run.content.push(new Note({ content: blocks(footnote.value) }));
      return;
    }
    const attachment = payloadOf(
      objects,
      Option.fromUndefinedOr(storage.attachments.get(index)),
      ATTACHMENT,
    );
    const image = Option.flatMap(attachment, (bytes) =>
      imageOf(drawableOf(objects, bytes, IMAGE_TYPE)),
    );
    if (Option.isSome(image)) {
      run.content.push(image.value);
      return;
    }
    const placed = Option.flatMap(attachment, placedBlocks);
    if (Option.isNone(placed)) skipped++;
    else pieces.blocks.push(...placed.value);
  };

  /** Add the text from `from` to `to`, all of one style, to a paragraph. */
  const addText = (storage: Storage, from: number, to: number, pieces: Pieces, run: Run): void => {
    let at = from;
    for (const part of storage.text.slice(from, to).split(SPECIAL)) {
      if (part === "\u2028") run.content.push(new LineBreak());
      else if (part === "\uFFFC" || storage.footnotes.has(at)) place(storage, at, pieces, run);
      else if (part !== "" && part !== FOOTNOTE_MARK) addString(run.content, part);
      at += part.length;
    }
  };

  /** The hyperlink a smart field is; other fields (dates, page counts) are read as their text. */
  const linkOf = (field: Option.Option<bigint>): Option.Option<bigint> =>
    Option.filter(field, () => Option.isSome(payloadOf(objects, field, HYPERLINK)));

  const piecesOf = (storage: Storage, from: number, to: number, base: TextStyle): Pieces => {
    const pieces: Pieces = { runs: [], blocks: [] };
    let at = from;
    while (at < to) {
      const character = Option.flatten(storage.characters.at(at));
      const link = linkOf(Option.flatten(storage.fields.at(at)));
      const end = Math.min(to, storage.characters.end(), storage.fields.end());
      const own = Option.match(character, { onNone: () => PLAIN, onSome: styles.text });
      addText(storage, at, end, pieces, runFor(pieces.runs, over(own, base), link));
      at = end;
    }
    return pieces;
  };

  /** Runs as inlines: those of one link inside it, without the underline links are shown with. */
  const inlinesOf = (runs: ReadonlyArray<Run>): Inline[] =>
    Array.isReadonlyArrayNonEmpty(runs)
      ? Array.groupWith(runs, (left, right) => sameLink(left.link, right.link)).flatMap((group) => {
          const link = payloadOf(objects, group[0].link, HYPERLINK);
          if (Option.isNone(link)) return group.flatMap(styled);
          const url = getBytes(
            parseMessage(link.value),
            FIELDS["TSWP.HyperlinkFieldArchive"].url_ref,
          );
          return [
            new Link({
              content: group.flatMap((run) =>
                styled({ ...run, style: { ...run.style, underline: Option.none() } }),
              ),
              target: { url: Option.match(url, { onNone: () => "", onSome: decodeUtf8 }) },
            }),
          ];
        })
      : [];

  const blocks = (id: bigint): Block[] => storageBlocks(id, styles.heading);

  /** A storage's blocks, `headingOf` giving the heading level of a paragraph style. */
  const storageBlocks = (id: bigint, headingOf: typeof styles.heading): Block[] => {
    const payload = payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE);
    if (read.has(id) || Option.isNone(payload) || depth === MAX_DEPTH) return [];
    read.add(id);
    depth++;
    const storage = storageOf(payload.value);
    const lists = new ListStack();
    /** The number the next item of each level continues with. */
    const numbers: number[] = [];

    const paragraph = (from: number, to: number): void => {
      const style = storage.styles.at(from);
      const level = Option.getOrElse(storage.listLevels.at(from), () => 0);
      const start = Option.getOrElse(storage.listStarts.at(from), () => 0);
      const heading = Option.flatMap(style, headingOf);
      // a heading's own look is its style's, so only what a run changes is kept
      const base = Option.isSome(heading)
        ? PLAIN
        : Option.match(style, { onNone: () => PLAIN, onSome: styles.text });
      const pieces = piecesOf(storage, from, to, base);
      const label = Option.flatMap(storage.listStyles.at(from), (list) =>
        styles.label(list, level),
      );
      if (!hasContent(pieces.runs)) {
        if (Array.isReadonlyArrayNonEmpty(pieces.blocks))
          lists.place(Option.none(), () => pieces.blocks);
        return;
      }
      const content = inlinesOf(pieces.runs);
      if (Option.isSome(heading) || Option.isNone(label)) {
        const lead = Option.match(heading, {
          onNone: () => new Para({ content }),
          onSome: (count) => new Header({ level: count, content }),
        });
        lists.place(Option.none(), () => [lead, ...pieces.blocks]);
        // without start numbers, every list starts again
        if (!storage.numbered) numbers.length = 0;
        return;
      }
      const number = start > 0 ? start : (numbers[level] ?? 1);
      numbers.length = Math.min(numbers.length, level);
      if (label.value.kind === "ordered") numbers[level] = number + 1;
      lists.item(
        {
          ...label.value,
          level,
          key: "",
          restart: label.value.kind === "ordered" && start > 0,
          start: number,
          indent: Option.some(level),
        },
        new Plain({ content }),
      );
      if (Array.isReadonlyArrayNonEmpty(pieces.blocks))
        lists.place(Option.some(level), () => pieces.blocks);
    };

    let from = 0;
    for (const line of storage.text.split(PARAGRAPH_BREAK)) {
      paragraph(from, from + line.length);
      from += line.length + 1;
    }
    depth--;
    return lists.closeAll();
  };

  const cellText = (id: bigint): CellText => {
    const payload = payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE);
    if (Option.isNone(payload)) return { runs: [], labelled: false };
    const storage = storageOf(payload.value);
    let labelled = false;
    let from = 0;
    const lines = storage.text.split(CELL_LINE_BREAK).map((line) => {
      const base = Option.match(storage.styles.at(from), {
        onNone: () => PLAIN,
        onSome: styles.text,
      });
      const level = Option.getOrElse(storage.listLevels.at(from), () => 0);
      const label = Option.flatMap(storage.listStyles.at(from), (list) =>
        styles.label(list, level),
      );
      const pieces = piecesOf(storage, from, from + line.length, base);
      // a cell has room for text alone
      skipped += pieces.blocks.length;
      labelled ||= Option.isSome(label) && hasContent(pieces.runs);
      from += line.length + 1;
      return inlinesOf(pieces.runs);
    });
    return {
      runs: Array.flatten(Array.intersperse(lines, [new SoftBreak()])),
      labelled,
    };
  };

  return {
    blocks,
    title: (id) => storageBlocks(id, () => Option.some(1)),
    table: tableAt,
    image: imageOf,
    cellText,
    resources: () => resources,
    skipped: () => skipped,
  };
};
