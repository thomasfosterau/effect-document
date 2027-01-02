/**
 * The RTF Writer: an RTF-profile document -> RTF text.
 *
 * The header declares the code page (`\ansicpg1252`), the `\u` fallback length
 * (`\uc1`), a minimal font table, colour table and stylesheet. Paragraphs
 * become `\pard ... \par`; headings use the `heading N` styles (`\sN` with
 * `\outlinelevel`), and repeat the style's bold, larger look inline for
 * readers that ignore styles. A table's caption is a paragraph above it in the
 * `caption` style. A list's items have its number in the list tables (`\lsN`)
 * and its level; the other blocks of an item are indented to it. Character formatting is emitted with localized
 * groups (`{\b ...}`), which keeps the on/off bookkeeping trivial.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Match from "effect/Match";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type {
  Block,
  BulletList,
  Header,
  Inline,
  Link,
  OrderedList,
  Para,
  Plain,
  Table,
} from "../schema/index.ts";
import {
  type BlockOf,
  type Diagnostic,
  type Doc,
  type InlineOf,
  isNodeIn,
} from "../profile/index.ts";
import {
  type Content,
  logDiagnostics,
  makeWriter,
  text,
  type DocumentWriteError,
  type Writer,
} from "../io/index.ts";
import { Rtf, type RtfFeature } from "./profile.ts";
import { ListTablesWriter } from "./listWriter.ts";
import { renderTable } from "./tableWriter.ts";
import {
  checked,
  limitSetting,
  optionOf,
  sizeSetting,
  setting,
  settingOr,
} from "../io/settings.ts";

/** The colour table, and the colour of links in it. */
const COLORS = "{\\colortbl;\\red5\\green99\\blue193;}";
const LINK_COLOR = 1;

/** Options for the RTF writer. Lengths are in twips (1/1440 inch). */
export const RtfWriterOptions = Schema.Struct({
  /** The line ending written after the header and each paragraph. Default `"\n"`. */
  lineEnding: setting(Schema.Literals(["\n", "\r\n"])),
  /** The default (body) font's name. Default `"Helvetica"`. */
  font: setting(Schema.String),
  /** The default font size, in points. Default 12. */
  fontSize: sizeSetting,
  /** Paper size (`\paperw`, `\paperh`); omitted, the reader's default applies. */
  paperWidth: sizeSetting,
  paperHeight: sizeSetting,
  /** Page margins (`\margl`, `\margr`, `\margt`, `\margb`). */
  marginLeft: limitSetting,
  marginRight: limitSetting,
  marginTop: limitSetting,
  marginBottom: limitSetting,
});
export type RtfWriterOptions = typeof RtfWriterOptions.Type;

// The node types the profile allows. Branches over these use the exhaustive
// `Match.valueTags`, so a feature added to the profile but not to the writer
// is a compile error.
type RtfInline = InlineOf<RtfFeature>;
type RtfBlock = BlockOf<RtfFeature>;

/** `\uN` takes a signed 16-bit UTF-16 code unit. */
const unicodeEscape = (unit: number): string => `\\u${unit > 32767 ? unit - 65536 : unit}?`;

/** Escape a string for RTF: backslash/braces, and control and non-ASCII characters via \uN. */
const escapeRtf = (state: string): string => {
  let out = "";
  for (let index = 0; index < state.length; index++) {
    const ch = state[index]!;
    const code = state.charCodeAt(index);
    if (ch === "\\" || ch === "{" || ch === "}") out += "\\" + ch;
    else if (code === 0x0a) out += "\\line ";
    else if (code === 0x09) out += "\\tab ";
    // other control characters are dropped by readers as raw text, so keep them as \uN;
    // astral characters are written as their two surrogates, one \uN each
    else if (code < 0x20 || code >= 0x7f) out += unicodeEscape(code);
    else out += ch;
  }
  return out;
};

/** An argument of a field's instruction, in quotes. */
const quotedArgument = (value: string): string => escapeRtf(`"${value.replace(/["\\]/g, "\\$&")}"`);

/** A link: a `HYPERLINK` field whose result has the look of a link. `#name` goes to a bookmark in the document. */
const renderLink = ({ target, content }: Link): string => {
  const { url } = target;
  const address = url.startsWith("#")
    ? `\\\\l ${quotedArgument(url.slice(1))}`
    : quotedArgument(url);
  const tip = Option.match(target.title, {
    onNone: () => "",
    onSome: (title) => ` \\\\o ${quotedArgument(title)}`,
  });
  return `{\\field{\\*\\fldinst HYPERLINK ${address}${tip}}{\\fldrslt {\\ul\\cf${LINK_COLOR} ${renderInlines(content)}}}}`;
};

/** `inner` in a bookmark with a node's id: how a heading's or span's id is kept, and what a `#name` link goes to. */
const bookmarked = (attr: Header["attr"], inner: string): string =>
  Option.match(
    Option.filter(
      Option.flatMap(attr, ({ id }) => id),
      (id) => id !== "",
    ),
    {
      onNone: () => inner,
      onSome: (id) => `{\\*\\bkmkstart ${escapeRtf(id)}}${inner}{\\*\\bkmkend ${escapeRtf(id)}}`,
    },
  );

const renderInline = (rtfInline: RtfInline): string =>
  Match.valueTags(rtfInline, {
    Str: (str) => escapeRtf(str.text),
    Space: () => " ",
    SoftBreak: () => " ",
    LineBreak: () => "\\line ",
    Emph: (emph) => `{\\i ${renderInlines(emph.content)}}`,
    Strong: (strong) => `{\\b ${renderInlines(strong.content)}}`,
    Underline: (underline) => `{\\ul ${renderInlines(underline.content)}}`,
    Link: renderLink,
    Span: ({ attr, content }) => bookmarked(attr, renderInlines(content)),
    Strikeout: (strikeout) => `{\\strike ${renderInlines(strikeout.content)}}`,
  });

// a profile-conforming document only contains the profile's node types; any
// other (in a document handed over with `trustAs`) is dropped
const renderInlines = (ns: ReadonlyArray<Inline>): string =>
  ns.map((inline) => (isNodeIn(Rtf, inline) ? renderInline(inline) : "")).join("");

/** A heading's size, in half-points (`\fsN`). */
const headingSize = (level: number): number => Math.max(20, 36 - (level - 1) * 4);

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;

/** A heading's paragraph style: `\sN` for `heading N`, outline level N - 1, bold and larger. */
const headingStyle = (level: number): string =>
  `\\s${level}\\outlinelevel${level - 1}\\b\\fs${headingSize(level)}`;

/** The caption's paragraph style. */
const CAPTION = 7;

/** How the document is written, wherever a block is. */
interface Layout {
  readonly bodySize: number;
  readonly eol: string;
  readonly textWidth: number;
  /** The lists written so far, whose tables go in the header. */
  readonly lists: ListTablesWriter;
}

/** Where a paragraph is: the tables and lists it is in, its alignment word, and what ends it. */
interface Place {
  readonly depth: number;
  /** The level of a list here, and the indent of the list item this is in. */
  readonly level: number;
  readonly indent: number;
  readonly align: string;
  readonly end: string;
}

/** The start of a paragraph: `\pard`, the tables it is in, its alignment, and its indent or what `item` says. */
const paragraphStart = (
  { depth, align, indent }: Omit<Place, "end">,
  item = indent > 0 ? `\\li${indent}` : "",
): string =>
  `\\pard${depth > 0 ? "\\intbl" : ""}${depth > 1 ? `\\itap${depth}` : ""}${align}${item}`;

const captionOf = (block: Table): ReadonlyArray<Inline> =>
  Option.getOrElse(block.caption, () => []);

/** A heading's paragraph, begun by `start`. */
const headingParagraph = (start: string, header: Header, end: string, layout: Layout): string =>
  `${start}${headingStyle(header.level)} ${bookmarked(header.attr, renderInlines(header.content))}\\b0\\fs${layout.bodySize}${end}${layout.eol}`;

const renderTableBlock = (table: Table, place: Place, layout: Layout): string => {
  const caption = captionOf(table);
  const depth = place.depth + 1;
  return (
    (Array.isReadonlyArrayEmpty(caption)
      ? ""
      : `${paragraphStart(place)}\\s${CAPTION}\\keepn ${renderInlines(caption)}\\par${layout.eol}`) +
    renderTable(table, {
      depth,
      left: place.indent,
      textWidth: layout.textWidth,
      eol: layout.eol,
      content: (blocks, align, mark) =>
        renderBlocks(blocks, { depth, level: 0, indent: 0, align, end: mark }, layout),
    })
  );
};

/**
 * One item of a list: its first paragraph, empty when it starts with another
 * block, is the numbered one, and its other blocks are indented to it.
 */
const renderItem = (
  item: ReadonlyArray<Block>,
  start: string,
  place: Place,
  layout: Layout,
): string => {
  const known = item.filter((block) => isNodeIn(Rtf, block));
  const lead = Option.filter(
    Option.fromUndefinedOr(known[0]),
    (block): block is Para | Plain | Header =>
      Predicate.isTagged(block, "Para") ||
      Predicate.isTagged(block, "Plain") ||
      Predicate.isTagged(block, "Header"),
  );
  const rest = Option.isSome(lead) ? known.slice(1) : known;
  const end = Array.isReadonlyArrayEmpty(rest) ? place.end : "\\par";
  const first = Option.match(lead, {
    onNone: () => `${start}${end}${layout.eol}`,
    onSome: (block) =>
      Predicate.isTagged(block, "Header")
        ? headingParagraph(start, block, end, layout)
        : `${start} ${renderInlines(block.content)}${end}${layout.eol}`,
  });
  return first + (Array.isReadonlyArrayEmpty(rest) ? "" : renderBlocks(rest, place, layout));
};

const renderList = (list: BulletList | OrderedList, place: Place, layout: Layout): string => {
  const { indent, label, words } = layout.lists.add(list, place.level);
  const start = paragraphStart(place, words);
  return list.items
    .map((item, index) =>
      renderItem(
        item,
        `{\\listtext\\pard\\plain ${label(index)}\\tab}${start}`,
        {
          ...place,
          level: place.level + 1,
          indent,
          end: index === list.items.length - 1 ? place.end : "\\par",
        },
        layout,
      ),
    )
    .join("");
};

const renderBlock = (rtfBlock: RtfBlock, place: Place, layout: Layout): string => {
  const para = (part: { readonly content: ReadonlyArray<Inline> }) =>
    `${paragraphStart(place)} ${renderInlines(part.content)}${place.end}${layout.eol}`;
  const list = (part: BulletList | OrderedList) => renderList(part, place, layout);
  return Match.valueTags(rtfBlock, {
    Para: para,
    Plain: para,
    Header: (header) => headingParagraph(paragraphStart(place), header, place.end, layout),
    BulletList: list,
    OrderedList: list,
    Table: (table) => renderTableBlock(table, place, layout),
  });
};

/** Whether the last thing in `block` is a table, which one right after it would join. */
const endsWithTable = (block: Block): boolean => {
  if (!Predicate.isTagged(block, "BulletList") && !Predicate.isTagged(block, "OrderedList"))
    return Predicate.isTagged(block, "Table");
  const last = block.items.at(-1)?.at(-1);
  return last !== undefined && endsWithTable(last);
};

/**
 * Blocks in order, the last ended by `place.end` and the others by `\par`. An
 * empty paragraph keeps two tables apart, and ends a cell that has no other.
 */
const renderBlocks = (blocks: ReadonlyArray<Block>, place: Place, layout: Layout): string => {
  const known = blocks.filter((block) => isNodeIn(Rtf, block));
  const empty = (end: string) => `${paragraphStart(place)}${end}${layout.eol}`;
  const out = known.map((block, index) => {
    const before = known[index - 1];
    const joins =
      Predicate.isTagged(block, "Table") &&
      before !== undefined &&
      endsWithTable(before) &&
      Array.isReadonlyArrayEmpty(captionOf(block));
    const end = index === known.length - 1 ? place.end : "\\par";
    return `${joins ? empty("\\par") : ""}${renderBlock(block, { ...place, end }, layout)}`;
  });
  const last = known.at(-1);
  const ended = place.depth === 0 || (last !== undefined && !Predicate.isTagged(last, "Table"));
  return `${out.join("")}${ended ? "" : empty(place.end)}`;
};

/** A font name for the font table, where `;` ends the name. */
const fontName = (name: string): string => escapeRtf(name.replaceAll(";", ""));

/** The RTF header: code page, fonts, colours, styles and page setup. */
const renderHeader = (options: RtfWriterOptions, { bodySize, eol, lists }: Layout): string => {
  const fonts =
    `{\\fonttbl{\\f0\\fswiss\\fcharset0 ${fontName(settingOr(options.font, "Helvetica"))};}` +
    `{\\f1\\fmodern\\fcharset0 Courier New;}}`;
  const styles =
    `{\\stylesheet{\\s0\\fs${bodySize} Normal;}` +
    HEADING_LEVELS.map(
      (level) => `{${headingStyle(level)}\\sbasedon0\\snext0 heading ${level};}`,
    ).join("") +
    `{\\s${CAPTION}\\sbasedon0\\snext0 caption;}}`;
  const page = (
    [
      ["paperw", optionOf(options.paperWidth)],
      ["paperh", optionOf(options.paperHeight)],
      ["margl", optionOf(options.marginLeft)],
      ["margr", optionOf(options.marginRight)],
      ["margt", optionOf(options.marginTop)],
      ["margb", optionOf(options.marginBottom)],
    ] as const
  )
    .map(([word, value]) =>
      Option.match(value, { onNone: () => "", onSome: (twips) => `\\${word}${Math.round(twips)}` }),
    )
    .join("");
  return (
    `{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1${eol}${fonts}${eol}${COLORS}${eol}${styles}${eol}${lists.render(eol)}` +
    `${page}\\f0\\fs${bodySize}${eol}`
  );
};

/** The width between the margins, those not set having RTF's defaults. */
const textWidthOf = (options: RtfWriterOptions): number => {
  const width =
    settingOr(options.paperWidth, 12240) -
    settingOr(options.marginLeft, 1800) -
    settingOr(options.marginRight, 1800);
  return width > 0 ? width : 8640;
};

/** The blocks in a list's items or a table's cells. */
const innerBlocks = (block: Block): ReadonlyArray<Block> => {
  if (Predicate.isTagged(block, "BulletList") || Predicate.isTagged(block, "OrderedList"))
    return block.items.flat();
  return Predicate.isTagged(block, "Table")
    ? [...block.head, ...block.body, ...block.foot].flatMap((row) =>
        row.cells.flatMap((cell) => cell.content),
      )
    : [];
};

/** The tables, however deep, whose foot is written as body rows. */
const footDiagnostics = (blocks: ReadonlyArray<Block>): ReadonlyArray<Diagnostic> => {
  const pending = [...blocks];
  let feet = 0;
  for (let block = pending.pop(); block !== undefined; block = pending.pop()) {
    if (Predicate.isTagged(block, "Table") && Array.isReadonlyArrayNonEmpty(block.foot)) feet += 1;
    for (const inner of innerBlocks(block)) pending.push(inner);
  }
  return feet === 0
    ? []
    : [
        {
          format: "rtf",
          stage: "write",
          code: "rtf.tableFoot",
          severity: "converted",
          path: [],
          detail: `the foot of ${feet} table(s) written as body rows: RTF's tables have none`,
        },
      ];
};

/** Create an RTF Writer. */
export const makeRtfWriter = (given: RtfWriterOptions = {}): Writer<RtfFeature> => {
  const options = checked(RtfWriterOptions, given);
  const eol = settingOr(options.lineEnding, "\n");
  const bodySize = Math.round(settingOr(options.fontSize, 12) * 2);
  const textWidth = textWidthOf(options);
  const write = (doc: Doc<RtfFeature>): Effect.Effect<Content, DocumentWriteError> =>
    Effect.sync(() => {
      const layout: Layout = { bodySize, eol, textWidth, lists: new ListTablesWriter() };
      const place = { depth: 0, level: 0, indent: 0, align: "", end: "\\par" };
      const body = renderBlocks(doc.blocks, place, layout);
      return text(`${renderHeader(options, layout)}${body}}`);
    }).pipe(Effect.tap(() => logDiagnostics(footDiagnostics(doc.blocks))));
  return makeWriter("rtf", Rtf, write);
};

/** An RTF writer, as a service: a program that depends on it can have one provided. */
export class RtfWriter extends Context.Service<RtfWriter, Writer<RtfFeature>>()(
  "@thomasfosterau/effect-document/RtfWriter",
) {
  /** The RTF writer with its default options. */
  static readonly layer = Layer.sync(RtfWriter, () => makeRtfWriter());

  /** An RTF writer with `options`. */
  static readonly layerWith = (options: RtfWriterOptions): Layer.Layer<RtfWriter> =>
    Layer.sync(RtfWriter, () => makeRtfWriter(options));
}
