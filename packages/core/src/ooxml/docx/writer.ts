/**
 * The DOCX Writer: a DOCX-profile document -> .docx bytes.
 *
 * Emits a minimal-but-valid WordprocessingML package: paragraphs and runs with
 * bold/italic/underline/strike/super/sub/small-caps, headings via paragraph
 * styles, hyperlinks (with relationships), bullet/ordered lists (via a small
 * numbering part: one numbering instance per list, so each ordered list restarts at
 * its `start`; nested lists by `w:ilvl`), quotes, rules, code and tables. A styles
 * part defines the Heading1-6, Code, VerbatimChar, Quote, Caption, Hyperlink and TableGrid styles it refers to.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import {
  type Attributes,
  type Block,
  type BlockQuote,
  EMU_PER_INCH,
  type Figure,
  type Image,
  type Resources,
  type Header,
  type Inline,
  type Link,
  type Para,
  type Plain,
  type Quoted,
  type Note,
  type OrderedList,
  type PlacedCell,
  type Style,
  type Table,
  type TableCell,
  tableGrid,
} from "../../schema/index.ts";
import {
  type BlockOf,
  type Diagnostic,
  type Doc,
  type InlineOf,
  isNodeIn,
} from "../../profile/index.ts";
import {
  bytes,
  type Content,
  logDiagnostics,
  makeWriter,
  DocumentWriteError,
  text as textContent,
  type Writer,
} from "../../io/index.ts";
import { metadataDiagnostics } from "../../io/metaDates.ts";
import {
  NS_CONTENT_TYPES,
  NS_PKG_REL,
  NS_REL_DOC,
  PROPS_CONTENT_TYPES,
  propsParts,
  propsRelationships,
  XML_DECL,
  escapeAttr,
  escapeXml,
  flatPackage,
} from "../shared/index.ts";
import { zipOf } from "../../zip/archive.ts";
import { MAIN_TYPES } from "./mainPart.ts";
import { Docx, type DocxFeature } from "./profile.ts";
import { DRAWING_NAMESPACES, drawingXml } from "./pictureParts.ts";
import { hasOtherAttributes } from "../../io/pictures.ts";
import { PictureFiles } from "../shared/media.ts";
import { equationXml, NS_MATH } from "../shared/mathXml.ts";
import { controlXml } from "./controls.ts";
import { cellStyleXml, hasUnwrittenStyle, styleOf } from "./cellStyle.ts";
import { TEXT_WIDTH } from "./tables.ts";
import { checked, setting, settingOr } from "../../io/settings.ts";

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const CT_NUMBERING = "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml";
const CT_STYLES = "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml";
const CT_FOOTNOTES = "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml";
const CT_RELS = "application/vnd.openxmlformats-package.relationships+xml";
const REL_OFFICE_DOCUMENT = NS_REL_DOC + "/officeDocument";
const REL_HYPERLINK = NS_REL_DOC + "/hyperlink";
/** English Metric Units in a twentieth of a point. */
const EMU_PER_TWIP = EMU_PER_INCH / 1440;
const REL_IMAGE = NS_REL_DOC + "/image";
const REL_NUMBERING = NS_REL_DOC + "/numbering";
const REL_FOOTNOTES = NS_REL_DOC + "/footnotes";
const REL_STYLES = NS_REL_DOC + "/styles";

const ABSTRACT_BULLET = 0;
/** WordprocessingML list levels run 0-8. */
const MAX_ILVL = 8;

/**
 * The left indent, in twentieths of a point, of list level `ilvl`: the
 * numbering part indents each level by it, and an item's blocks after its
 * first paragraph are indented to it, as Word indents a list's continuation
 * paragraphs, so the reader can put them back in the item.
 */
const levelIndent = (ilvl: number): number => 720 * (ilvl + 1);

/** Where a block's paragraphs stand: in a list item, and in a table's cell. */
interface Place {
  /** The left indent of a list item's continuation block, 0 outside lists. */
  readonly indent: number;
  /** The alignment of the cell they are in (`w:jc`), empty for none. */
  readonly align: string;
  /** The style of a paragraph that has none of its own: a note's, or a caption's. */
  readonly style?: string;
}
/** The style of a quote's paragraphs. */
const QUOTE = "Quote";
const FLOW: Place = { indent: 0, align: "" };
const IN_NOTE: Place = { ...FLOW, style: "FootnoteText" };

/** A paragraph's `w:ind` and `w:jc`, nothing for either it has none of. */
const placeXml = ({ indent, align }: Pick<Place, "indent" | "align">): string =>
  (indent > 0 ? `<w:ind w:left="${indent}"/>` : "") +
  (align === "" ? "" : `<w:jc w:val="${align}"/>`);

/** A paragraph's `w:pPr` from its style and place, or nothing if it has neither. */
const pPrXml = (style: string, place: Place): string => {
  const pPr = (style === "" ? "" : `<w:pStyle w:val="${style}"/>`) + placeXml(place);
  return pPr === "" ? "" : `<w:pPr>${pPr}</w:pPr>`;
};

// ============================================================================
// Run rendering
// ============================================================================

interface Fmt {
  /** Inside a hyperlink: the `Hyperlink` character style gives it its look. */
  link?: boolean;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  vert?: "superscript" | "subscript";
  caps?: boolean;
  /** Code, whose character style takes the place of a link's: a run has one. */
  code?: boolean;
}

/** A relationship of the text or the notes: a link's address, or a picture's file or address. */
interface PartLink {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

/** A list to write, none for a bullet list, and the level its items are at. */
interface ListInstance {
  readonly list: Option.Option<OrderedList>;
  readonly ilvl: number;
}

/** Collects hyperlink relationships and list numbering while rendering. */
class RelCollector {
  /** How many tables have a foot, and how many cells a font or number format. */
  feet = 0;
  unstyled = 0;
  private entries: Array<PartLink> = [];
  /** The links of the notes, whose part has relationships of its own. */
  private noteEntries: Array<PartLink> = [];
  /** The notes' content, in the order of their ids. */
  readonly notes: Array<string> = [];
  get noteLinks(): ReadonlyArray<PartLink> {
    return this.noteEntries;
  }
  /** A new footnote's id: `render` writes its content, the links in it going with it. */
  addNote(render: () => string): number {
    const swap = () => {
      [this.entries, this.noteEntries] = [this.noteEntries, this.entries];
    };
    swap();
    this.notes.push(render());
    swap();
    return this.notes.length;
  }
  /** Each list's numbering instance, in numId order. */
  readonly lists: Array<ListInstance> = [];
  addLink(type: string, target: string, external: boolean): string {
    const id = `rIdH${this.entries.length + 1}`;
    this.entries.push({ id, type, target, external });
    return id;
  }
  readonly pictures: PictureFiles;
  /** How many images have attributes that are not written, and figures are more than a captioned picture. */
  attributed = 0;
  flattened = 0;
  constructor(resources: Resources) {
    this.pictures = new PictureFiles(resources);
  }
  get links(): ReadonlyArray<PartLink> {
    return this.entries;
  }
  /**
   * A fresh numbering instance for one list, whose items are at level `ilvl`.
   * Every list gets its own, so adjacent lists of the same kind stay separate
   * lists and each ordered list restarts.
   */
  addList(list: ListInstance["list"], ilvl: number): number {
    this.lists.push({ list, ilvl });
    return this.lists.length;
  }
  private bookmarks = 0;
  /**
   * `inner` (a paragraph's runs) inside a bookmark named `name`, if there is
   * one: how a heading's id is kept, and what a `#name` link goes to.
   * Each bookmark gets a fresh `w:id`.
   */
  bookmarked(name: Option.Option<string>, inner: string): string {
    if (Option.isNone(name) || name.value === "") return inner;
    const id = this.bookmarks++;
    return `<w:bookmarkStart w:id="${id}" w:name="${escapeAttr(name.value)}"/>${inner}<w:bookmarkEnd w:id="${id}"/>`;
  }
}

/** A node's id, which is written as a bookmark around it. */
const idOf = (node: { readonly attr: Option.Option<Attributes> }): Option.Option<string> =>
  Option.flatMap(node.attr, (attr) => attr.id);

const rPr = (fmt: Fmt): string => {
  const parts: string[] = [];
  // w:rStyle comes first in w:rPr (CT_RPr's sequence)
  if (fmt.code) parts.push('<w:rStyle w:val="VerbatimChar"/>');
  else if (fmt.link) parts.push('<w:rStyle w:val="Hyperlink"/>');
  if (fmt.b) parts.push("<w:b/>");
  if (fmt.i) parts.push("<w:i/>");
  if (fmt.u) parts.push('<w:u w:val="single"/>');
  if (fmt.strike) parts.push("<w:strike/>");
  if (fmt.caps) parts.push("<w:smallCaps/>");
  if (fmt.vert) parts.push(`<w:vertAlign w:val="${fmt.vert}"/>`);
  return Array.isReadonlyArrayNonEmpty(parts) ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
};

/** Run content for text: `\n` becomes `w:br` and `\t` becomes `w:tab`. */
const runContent = (text: string): string =>
  text
    .split(/(\r\n|\n|\r|\t)/)
    .map((part) =>
      part === "\t"
        ? "<w:tab/>"
        : part === "\n" || part === "\r\n" || part === "\r"
          ? "<w:br/>"
          : part === ""
            ? ""
            : `<w:t xml:space="preserve">${escapeXml(part)}</w:t>`,
    )
    .join("");

const run = (text: string, fmt: Fmt): string => `<w:r>${rPr(fmt)}${runContent(text)}</w:r>`;

const inlineRuns = (ns: ReadonlyArray<Inline>, fmt: Fmt, rel: RelCollector): string =>
  ns.map((inline) => inlineToRuns(inline, fmt, rel)).join("");

const quotedRuns = (quoted: Quoted, fmt: Fmt, rel: RelCollector): string => {
  const [open, close] = quoted.quoteType === "single" ? ["\u2018", "\u2019"] : ["\u201C", "\u201D"];
  return run(open, fmt) + inlineRuns(quoted.content, fmt, rel) + run(close, fmt);
};

const hyperlinkRuns = (link: Link, fmt: Fmt, rel: RelCollector): string => {
  // "#name" links to a bookmark in this document; anything else is external.
  const target = link.target.url.startsWith("#")
    ? `w:anchor="${escapeAttr(link.target.url.substring(1))}"`
    : `r:id="${rel.addLink(REL_HYPERLINK, link.target.url, true)}"`;
  // The look comes from the Hyperlink style rather than a direct underline,
  // so the reader doesn't mistake it for an `Underline`.
  const tip = Option.match(link.target.title, {
    onNone: () => "",
    onSome: (title) => ` w:tooltip="${escapeAttr(title)}"`,
  });
  return `<w:hyperlink ${target}${tip}>${inlineRuns(link.content, { ...fmt, link: true }, rel)}</w:hyperlink>`;
};

/** An image as a drawing, or its alternate text when the document lacks its file. */
const imageRuns = (image: Image, fmt: Fmt, rel: RelCollector): string => {
  if (hasOtherAttributes(image)) rel.attributed += 1;
  return Option.match(rel.pictures.source(image.target.url), {
    onNone: () => {
      rel.pictures.missing += 1;
      return inlineRuns(image.alt, fmt, rel);
    },
    onSome: (source) => {
      const link = Predicate.isTagged(source, "File")
        ? rel.addLink(REL_IMAGE, source.target, false)
        : rel.addLink(REL_IMAGE, source.url, true);
      return `<w:r>${drawingXml(image, source, link, rel.pictures.nextDrawing(), TEXT_WIDTH * EMU_PER_TWIP)}</w:r>`;
    },
  });
};

/** The font of an equation's runs, which Word needs to be told. */
const MATH_RUN = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';

/**
 * An inline of the DOCX profile. The table is exhaustive over the profile's
 * inlines, so a feature added to the profile without a rendering here is a
 * compile error.
 */
const docxInline = (inlineOf: InlineOf<DocxFeature>, fmt: Fmt, rel: RelCollector): string =>
  Match.valueTags(inlineOf, {
    Str: (str) => run(str.text, fmt),
    Space: () => run(" ", fmt),
    SoftBreak: () => run(" ", fmt),
    LineBreak: () => `<w:r>${rPr(fmt)}<w:br/></w:r>`,
    Emph: (emph) => inlineRuns(emph.content, { ...fmt, i: true }, rel),
    Strong: (strong) => inlineRuns(strong.content, { ...fmt, b: true }, rel),
    Underline: (underline) => inlineRuns(underline.content, { ...fmt, u: true }, rel),
    Strikeout: (strikeout) => inlineRuns(strikeout.content, { ...fmt, strike: true }, rel),
    Superscript: (superscript) =>
      inlineRuns(superscript.content, { ...fmt, vert: "superscript" }, rel),
    Subscript: (subscript) => inlineRuns(subscript.content, { ...fmt, vert: "subscript" }, rel),
    SmallCaps: (smallCaps) => inlineRuns(smallCaps.content, { ...fmt, caps: true }, rel),
    Code: (code) => run(code.text, { ...fmt, code: true }),
    Link: (link) => hyperlinkRuns(link, fmt, rel),
    Image: (image) => imageRuns(image, fmt, rel),
    Math: (equation) => equationXml(equation, MATH_RUN),
    Note: (note) =>
      `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>` +
      `<w:footnoteReference w:id="${rel.addNote(() => noteXml(note, rel))}"/></w:r>`,
    // a span is its content; its id, a bookmark around it
    Span: (sp) => rel.bookmarked(idOf(sp), inlineRuns(sp.content, fmt, rel)),
  });

/**
 * An inline outside the DOCX profile, in a document handed over with
 * `trustAs`: quotations in quotation marks (which don't read back as such);
 * anything else is dropped.
 */
const otherInline = (inline: Inline, fmt: Fmt, rel: RelCollector): string =>
  Predicate.isTagged(inline, "Quoted") ? quotedRuns(inline, fmt, rel) : "";

const inlineToRuns = (inline: Inline, fmt: Fmt, rel: RelCollector): string =>
  isNodeIn(Docx, inline) ? docxInline(inline, fmt, rel) : otherInline(inline, fmt, rel);

// ============================================================================
// Block rendering
// ============================================================================

/** A numbered list paragraph: an item's lead paragraph, or a heading in its `HeadingN` style. */
const listParagraph = (
  lead: Option.Option<Para | Plain | Header>,
  numId: number,
  ilvl: number,
  rel: RelCollector,
  align: string,
): string => {
  const style = Option.match(
    Option.filter(lead, (other): other is Header => Predicate.isTagged(other, "Header")),
    {
      onNone: () => "",
      onSome: (h) => `<w:pStyle w:val="Heading${h.level}"/>`,
    },
  );
  const content = Option.match(lead, { onNone: () => [], onSome: (part) => part.content });
  const id = Option.flatMap(lead, (part) =>
    Predicate.isTagged(part, "Header") ? idOf(part) : Option.none(),
  );
  return `<w:p><w:pPr>${style}<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>${placeXml({ indent: 0, align })}</w:pPr>${rel.bookmarked(id, inlineRuns(content, {}, rel))}</w:p>`;
};

/**
 * Render a list. Each item's first paragraph carries the numbering (an empty
 * one when the item starts with another block); nested lists go one `w:ilvl`
 * deeper, and the item's other blocks follow indented to its level, as
 * Word's continuation paragraphs are, so they read back into the item.
 */
const renderList = (
  items: ReadonlyArray<ReadonlyArray<Block>>,
  numId: number,
  ilvl: number,
  rel: RelCollector,
  align: string,
): string =>
  items
    .map((item) => {
      const [first, ...rest] = item;
      const lead = Option.filter(
        Option.fromUndefinedOr(first),
        (block): block is Para | Plain | Header =>
          Predicate.isTagged(block, "Para") ||
          Predicate.isTagged(block, "Plain") ||
          Predicate.isTagged(block, "Header"),
      );
      return (
        listParagraph(lead, numId, ilvl, rel, align) +
        renderBlocks(Option.isSome(lead) ? rest : item, rel, Math.min(ilvl + 1, MAX_ILVL), {
          indent: levelIndent(ilvl),
          align,
        })
      );
    })
    .join("");

/** The width of a column that sets none, a starting point for Word to fit to its content. */
const FITTED = 2400;

/** A table's columns as they are written: each one's width in twentieths of a point, and its alignment. */
interface Column {
  readonly width: Option.Option<number>;
  readonly align: TableCell["align"];
}

/** An alignment as `w:jc` has it, empty for none. */
const jcOf = (align: Style["align"]): string =>
  Option.match(align, {
    onNone: () => "",
    onSome: (left) => (left === "default" ? "" : left === "justify" ? "both" : left),
  });

/** The width of `columns` together; none unless each has one. */
const widthOf = (columns: ReadonlyArray<Column>): Option.Option<number> =>
  Option.map(Option.all(columns.map((column) => column.width)), (widths) =>
    widths.reduce((sum, width) => sum + width, 0),
  );

/** A cell's element: its first row's holds its `content`, and those below it only continue it. */
const cellXml = (
  { cell, column, colSpan, rowSpan }: PlacedCell,
  columns: ReadonlyArray<Column>,
  content: Option.Option<string>,
): string => {
  const width = Option.match(widthOf(columns.slice(column, column + colSpan)), {
    onNone: () => "",
    onSome: (weight) => `<w:tcW w:w="${weight}" w:type="dxa"/>`,
  });
  const merge = Option.isNone(content)
    ? "<w:vMerge/>"
    : rowSpan > 1
      ? `<w:vMerge w:val="restart"/>`
      : "";
  return (
    `<w:tc><w:tcPr>${width}${colSpan > 1 ? `<w:gridSpan w:val="${colSpan}"/>` : ""}${merge}${cellStyleXml(cell)}</w:tcPr>` +
    `${Option.getOrElse(content, () => "<w:p/>")}</w:tc>`
  );
};

const EMPTY_CELL = "<w:tc><w:tcPr/><w:p/></w:tc>";

/**
 * A row's cells in order. Word places a cell right after the one before it,
 * and refuses a row without one, so columns no cell takes get an empty cell.
 */
const rowXml = (
  cells: ReadonlyArray<readonly [cell: PlacedCell, content: Option.Option<string>]>,
  columns: ReadonlyArray<Column>,
): string => {
  let next = 0;
  const xml = cells
    .toSorted(
      ([firstPlacedCell], [secondPlacedCell]) => firstPlacedCell.column - secondPlacedCell.column,
    )
    .map(([cell, content]) => {
      const gap = EMPTY_CELL.repeat(cell.column - next);
      next = cell.column + cell.colSpan;
      return gap + cellXml(cell, columns, content);
    })
    .join("");
  return xml === "" ? EMPTY_CELL : xml;
};

/** Whether a cell or a note needs a paragraph after these blocks: Word wants one at its end, outside any control. */
const needsParagraph = (xml: string): boolean => xml === "" || /<\/w:(?:tbl|sdt)>$/.test(xml);

/** A cell's blocks, aligned as it or its column is. A cell must end with a paragraph. */
const cellContent = (
  { cell, column }: PlacedCell,
  columns: ReadonlyArray<Column>,
  rel: RelCollector,
): string => {
  const place = {
    indent: 0,
    align:
      jcOf(cell.align) ||
      jcOf(Option.flatMap(styleOf(cell), (style) => style.align)) ||
      jcOf(columns[column]?.align ?? Option.none()),
  };
  if (hasUnwrittenStyle(cell)) rel.unstyled += 1;
  const inner = renderBlocks(cell.content, rel, 0, place);
  return needsParagraph(inner) ? `${inner}<w:p>${pPrXml("", place)}</w:p>` : inner;
};

const renderTable = (table: Table, rel: RelCollector, indent: number): string => {
  const grid = tableGrid(table);
  if (Array.isReadonlyArrayNonEmpty(table.foot)) rel.feet += 1;
  const count = grid.reduce(
    (total, row) =>
      Math.max(total, ...row.slice(-1).map((placedCell) => placedCell.column + placedCell.colSpan)),
    0,
  );
  const columns = globalThis.Array.from({ length: count }, (_, index): Column => {
    const spec = Option.fromUndefinedOr(table.colSpecs[index]);
    return {
      align: Option.flatMap(spec, (colSpec) => colSpec.align),
      width: Option.flatMap(spec, (colSpec) => colSpec.width).pipe(
        Option.map((width) => Math.round(width * TEXT_WIDTH)),
        Option.filter((width) => width > 0),
      ),
    };
  });
  // by column, the merged cell that reaches the row being written
  const open = new Map<number, readonly [cell: PlacedCell, end: number]>();
  const rows = grid.map((row, index) => {
    const continued = globalThis.Array.from(open.values())
      .filter(([, end]) => end > index)
      .map(([cell]) => [cell, Option.none<string>()] as const);
    const own = row.map((cell) => {
      open.set(cell.column, [cell, index + cell.rowSpan]);
      return [cell, Option.some(cellContent(cell, columns, rel))] as const;
    });
    const head = index < table.head.length ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
    return `<w:tr>${head}${rowXml([...continued, ...own], columns)}</w:tr>`;
  });
  const width = Option.match(widthOf(columns), {
    onNone: () => `<w:tblW w:w="0" w:type="auto"/>`,
    onSome: (weight) => `<w:tblW w:w="${weight}" w:type="${weight > 0 ? "dxa" : "auto"}"/>`,
  });
  const caption = Option.match(
    Option.filter(table.caption, (content) => Array.isReadonlyArrayNonEmpty(content)),
    {
      onNone: () => "",
      // kept on the page of the table under it
      onSome: (content) =>
        `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:keepNext/>${placeXml({ indent, align: "" })}</w:pPr>` +
        `${inlineRuns(content, {}, rel)}</w:p>`,
    },
  );
  return (
    `${caption}<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/>${width}` +
    (indent > 0 ? `<w:tblInd w:w="${indent}" w:type="dxa"/>` : "") +
    // whether the table's style gives its first row the look of a head
    `<w:tblLook w:val="${Array.isReadonlyArrayEmpty(table.head) ? "0000" : "0020"}"/></w:tblPr>` +
    `<w:tblGrid>${columns.map((column) => `<w:gridCol w:w="${Option.getOrElse(column.width, () => FITTED)}"/>`).join("")}</w:tblGrid>` +
    `${rows.join("")}</w:tbl>`
  );
};

/** A note's number, and a space, at the start of its text. */
const NOTE_MARK =
  `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>` +
  `<w:r><w:t xml:space="preserve"> </w:t></w:r>`;

/** A note's blocks, its number in the first if that is a paragraph, or else in one of its own. */
const noteXml = ({ content }: Note, rel: RelCollector): string => {
  const [first] = content;
  const inner = renderBlocks(content, rel, 0, IN_NOTE);
  const leads =
    first !== undefined &&
    (Predicate.isTagged(first, "Para") || Predicate.isTagged(first, "Plain"));
  const own = leads ? inner : `<w:p>${pPrXml("FootnoteText", FLOW)}</w:p>${inner}`;
  const xml = own.replace("</w:pPr>", () => `</w:pPr>${NOTE_MARK}`);
  // a note must end with a paragraph, as a cell must
  return apart(needsParagraph(xml) ? `${xml}<w:p/>` : xml);
};

/** A figure is its content with its caption's paragraphs under it, in the `Caption` style. */
const renderFigure = (
  { content, caption }: Figure,
  rel: RelCollector,
  ilvl: number,
  place: Place,
): string => {
  const [picture, ...rest] = content;
  const isPicture =
    picture !== undefined &&
    (Predicate.isTagged(picture, "Para") || Predicate.isTagged(picture, "Plain")) &&
    Array.isReadonlyArrayNonEmpty(picture.content) &&
    picture.content.every((inline) => Predicate.isTagged(inline, "Image"));
  if (!isPicture || Array.isReadonlyArrayNonEmpty(rest) || caption.length !== 1) rel.flattened += 1;
  return (
    renderBlocks(content, rel, ilvl, place) +
    caption.map((block) => renderBlock(block, rel, ilvl, { ...place, style: "Caption" })).join("")
  );
};

/** Whether a quote is paragraphs alone, which their style is enough to tell. */
const isPlainQuote = ({ content }: BlockQuote): boolean =>
  Array.isReadonlyArrayNonEmpty(content) &&
  content.every((block) => Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain"));

/** A quote's paragraphs in their style, or whatever it holds in a control. */
const renderQuote = (quote: BlockQuote, rel: RelCollector, ilvl: number, place: Place): string =>
  isPlainQuote(quote) && place.style !== QUOTE
    ? renderBlocks(quote.content, rel, ilvl, { ...place, style: QUOTE })
    : controlXml(
        "quote",
        place.indent,
        renderBlocks(quote.content, rel, 0, { indent: 0, align: place.align, style: QUOTE }) ||
          "<w:p/>",
      );

/** A rule: an empty paragraph with a line under it. */
const ruleXml = (place: Place): string =>
  `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>${placeXml(place)}</w:pPr></w:p>`;

/**
 * A block of the DOCX profile; `ilvl` is the list level a nested list here
 * would take (0 outside lists). Exhaustive over the profile's blocks.
 */
const docxBlock = (
  blockOf: BlockOf<DocxFeature>,
  rel: RelCollector,
  ilvl: number,
  place: Place,
): string =>
  Match.valueTags(blockOf, {
    Para: (para) =>
      `<w:p>${pPrXml(place.style ?? "", place)}${inlineRuns(para.content, {}, rel)}</w:p>`,
    Plain: (plain) =>
      `<w:p>${pPrXml(place.style ?? "", place)}${inlineRuns(plain.content, {}, rel)}</w:p>`,
    Header: (h) =>
      `<w:p>${pPrXml(`Heading${h.level}`, place)}${rel.bookmarked(idOf(h), inlineRuns(h.content, {}, rel))}</w:p>`,
    BulletList: (bulletList) =>
      renderList(bulletList.items, rel.addList(Option.none(), ilvl), ilvl, rel, place.align),
    OrderedList: (orderedList) =>
      renderList(
        orderedList.items,
        rel.addList(Option.some(orderedList), ilvl),
        ilvl,
        rel,
        place.align,
      ),
    CodeBlock: (codeBlock) =>
      `<w:p>${pPrXml("Code", place)}<w:r>${runContent(codeBlock.text)}</w:r></w:p>`,
    BlockQuote: (quote) => renderQuote(quote, rel, ilvl, place),
    HorizontalRule: () => ruleXml(place),
    Table: (table) => renderTable(table, rel, place.indent),
    Figure: (figure) => renderFigure(figure, rel, ilvl, place),
  });

/**
 * A block outside the DOCX profile, in a document handed over with
 * `trustAs`: divs flattened into their content, a line block as one paragraph
 * per line (neither of which reads back as such); anything else is dropped.
 */
const otherBlock = (block: Block, rel: RelCollector, ilvl: number, place: Place): string => {
  if (Predicate.isTagged(block, "Div")) {
    return renderBlocks(block.content, rel, ilvl, place);
  } else if (Predicate.isTagged(block, "LineBlock")) {
    return block.lines
      .map((line) => `<w:p>${pPrXml("", place)}${inlineRuns(line, {}, rel)}</w:p>`)
      .join("");
  }
  return "";
};

/** `ilvl`: the list level a nested list here would take (0 outside lists). */
const renderBlock = (block: Block, rel: RelCollector, ilvl: number, place = FLOW): string =>
  isNodeIn(Docx, block) ? docxBlock(block, rel, ilvl, place) : otherBlock(block, rel, ilvl, place);

/** The kind of control that keeps a block apart from one of its own kind before it. */
const CONTROLS = { BlockQuote: "quote", CodeBlock: "code" } as const;

/** Blocks one after another: a quote or a code block after one of its kind is in a control, or they would read as one. */
const renderBlocks = (
  blocks: ReadonlyArray<Block>,
  rel: RelCollector,
  ilvl: number,
  place = FLOW,
): string =>
  blocks
    .map((block, index) => {
      const tag = block._tag;
      if ((tag !== "BlockQuote" && tag !== "CodeBlock") || blocks[index - 1]?._tag !== tag)
        return renderBlock(block, rel, ilvl, place);
      const xml = renderBlock(block, rel, 0, { ...place, indent: 0 });
      return xml.startsWith("<w:sdt>")
        ? renderBlock(block, rel, ilvl, place)
        : controlXml(CONTROLS[tag], place.indent, xml);
    })
    .join("");

// ============================================================================
// Package parts
// ============================================================================

/** Two tables with nothing, or only blank paragraphs, between them. */
const TABLES_TOGETHER =
  /<\/w:tbl>(?=(?:<w:p\/>|<w:p>(?:<w:pPr>(?:<w:(?:ind|jc) [^>]*>)*<\/w:pPr>)?<\/w:p>)*<w:tbl>)/g;

/** Tables that follow each other with a blank paragraph more between them, as Word joins those without one. */
const apart = (xml: string): string => xml.replace(TABLES_TOGETHER, "</w:tbl><w:p/>");

const documentXml = (body: string): string =>
  XML_DECL +
  `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_REL_DOC}" xmlns:m="${NS_MATH}" ${DRAWING_NAMESPACES}>` +
  `<w:body>${apart(body)}<w:sectPr/></w:body>` +
  `</w:document>`;

const levels = (fmt: (ilvl: number) => string): string =>
  globalThis.Array.from(
    { length: MAX_ILVL + 1 },
    (_, ilvl) =>
      `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/>${fmt(ilvl)}` +
      `<w:pPr><w:ind w:left="${levelIndent(ilvl)}" w:hanging="360"/></w:pPr></w:lvl>`,
  ).join("");

/** One of the lines Word draws around the notes. */
const noteLine = (id: number, type: string): string =>
  `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:r><w:${type}/></w:r></w:p></w:footnote>`;

/** The notes, after the two lines Word draws between them and the text, which are notes too. */
const footnotesXml = (rel: RelCollector): string =>
  XML_DECL +
  `<w:footnotes xmlns:w="${NS_W}" xmlns:r="${NS_REL_DOC}" xmlns:m="${NS_MATH}" ${DRAWING_NAMESPACES}>` +
  noteLine(-1, "separator") +
  noteLine(0, "continuationSeparator") +
  rel.notes.map((xml, index) => `<w:footnote w:id="${index + 1}">${xml}</w:footnote>`).join("") +
  `</w:footnotes>`;

/** The number format (`w:numFmt`) and text of each level of an ordered list. */
interface OrderedFormat {
  readonly numFmt: string;
  readonly text: (number: string) => string;
}

const orderedFormat = (list: OrderedList): OrderedFormat => ({
  numFmt: Match.value(Option.getOrElse(list.numberStyle, () => "default" as const)).pipe(
    Match.when("lower-roman", () => "lowerRoman"),
    Match.when("upper-roman", () => "upperRoman"),
    Match.when("lower-alpha", () => "lowerLetter"),
    Match.when("upper-alpha", () => "upperLetter"),
    Match.orElse(() => "decimal"),
  ),
  text: Match.value(Option.getOrElse(list.numberDelim, () => "default" as const)).pipe(
    Match.when("one-paren", () => (number: string) => `${number})`),
    Match.when("two-parens", () => (number: string) => `(${number})`),
    Match.orElse(() => (number: string) => `${number}.`),
  ),
});

/** A definition for bullet lists and one for each format of the ordered lists, then the lists. */
const numberingXml = (rel: RelCollector): string => {
  const ids = new Map<string, number>();
  const definitions = [levels(() => `<w:numFmt w:val="bullet"/><w:lvlText w:val="&#8226;"/>`)];
  const idOfFormat = ({ numFmt, text }: OrderedFormat): number => {
    const key = text(numFmt);
    const known = ids.get(key);
    if (known !== undefined) return known;
    ids.set(key, definitions.length);
    definitions.push(
      levels((ilvl) => `<w:numFmt w:val="${numFmt}"/><w:lvlText w:val="${text(`%${ilvl + 1}`)}"/>`),
    );
    return definitions.length - 1;
  };
  const instances = rel.lists.map(({ list, ilvl }, index) =>
    Option.match(list, {
      onNone: () =>
        `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${ABSTRACT_BULLET}"/></w:num>`,
      onSome: (ordered) =>
        `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${idOfFormat(orderedFormat(ordered))}"/>` +
        `<w:lvlOverride w:ilvl="${ilvl}"><w:startOverride w:val="${Option.getOrElse(ordered.start, () => 1)}"/></w:lvlOverride></w:num>`,
    }),
  );
  return (
    XML_DECL +
    `<w:numbering xmlns:w="${NS_W}">` +
    definitions
      .map((xml, id) => `<w:abstractNum w:abstractNumId="${id}">${xml}</w:abstractNum>`)
      .join("") +
    instances.join("") +
    `</w:numbering>`
  );
};

const headingStyle = (level: number): string =>
  `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/>` +
  `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>` +
  `<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>` +
  `<w:rPr><w:b/><w:sz w:val="${[32, 28, 26, 24, 22, 22][level - 1]}"/></w:rPr></w:style>`;

const stylesXml = (): string =>
  XML_DECL +
  `<w:styles xmlns:w="${NS_W}">` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
  [1, 2, 3, 4, 5, 6].map(headingStyle).join("") +
  `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/>` +
  `<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="20"/></w:rPr></w:style>` +
  // as in Word: set in from both sides, and in italics, which are its look and no emphasis
  `<w:style w:type="paragraph" w:styleId="${QUOTE}"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/>` +
  `<w:pPr><w:ind w:left="720" w:right="720"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>` +
  `<w:style w:type="character" w:styleId="VerbatimChar"><w:name w:val="Verbatim Char"/>` +
  `<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/></w:rPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/>` +
  `<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="120" w:after="120"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/>` +
  `<w:rPr><w:sz w:val="20"/></w:rPr></w:style>` +
  `<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/>` +
  `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>` +
  `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>` +
  `<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>` +
  `<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/></w:style>` +
  `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/>` +
  `<w:tblPr><w:tblBorders>` +
  ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
    .join("") +
  `</w:tblBorders></w:tblPr></w:style>` +
  `</w:styles>`;

const contentTypesXml = (rel: RelCollector, variant: DocxVariant): string =>
  XML_DECL +
  `<Types xmlns="${NS_CONTENT_TYPES}">` +
  `<Default Extension="rels" ContentType="${CT_RELS}"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="${MAIN_TYPES[variant]}"/>` +
  `<Override PartName="/word/numbering.xml" ContentType="${CT_NUMBERING}"/>` +
  `<Override PartName="/word/styles.xml" ContentType="${CT_STYLES}"/>` +
  rel.pictures.written
    .map(
      ({ target, resource }) =>
        `<Override PartName="/word/${target}" ContentType="${escapeAttr(resource.mediaType)}"/>`,
    )
    .join("") +
  (Array.isReadonlyArrayNonEmpty(rel.notes)
    ? `<Override PartName="/word/footnotes.xml" ContentType="${CT_FOOTNOTES}"/>`
    : "") +
  PROPS_CONTENT_TYPES +
  `</Types>`;

const rootRelsXml = (): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="word/document.xml"/>` +
  propsRelationships("rId2", "rId3") +
  `</Relationships>`;

const linkRels = (links: ReadonlyArray<PartLink>): string =>
  links
    .map(
      ({ id, type, target, external }) =>
        `<Relationship Id="${id}" Type="${type}" Target="${escapeAttr(target)}"${external ? ` TargetMode="External"` : ""}/>`,
    )
    .join("");

/** The parts a document's notes are in, none without any. */
const noteParts = (rel: RelCollector): Record<string, string> =>
  Array.isReadonlyArrayEmpty(rel.notes)
    ? {}
    : {
        "word/footnotes.xml": footnotesXml(rel),
        "word/_rels/footnotes.xml.rels":
          XML_DECL +
          `<Relationships xmlns="${NS_PKG_REL}">${linkRels(rel.noteLinks)}</Relationships>`,
      };

const documentRelsXml = (rel: RelCollector): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rIdNum" Type="${REL_NUMBERING}" Target="numbering.xml"/>` +
  `<Relationship Id="rIdStyles" Type="${REL_STYLES}" Target="styles.xml"/>` +
  (Array.isReadonlyArrayEmpty(rel.notes)
    ? ""
    : `<Relationship Id="rIdNotes" Type="${REL_FOOTNOTES}" Target="footnotes.xml"/>`) +
  linkRels(rel.links) +
  `</Relationships>`;

// ============================================================================
// Writer
// ============================================================================

const DocxVariant = Schema.Literals(["docx", "dotx"]);
type DocxVariant = typeof DocxVariant.Type;

/** Options for the DOCX writer. */
export const DocxWriterOptions = Schema.Struct({
  /** Zip compression level 0-9 (defaults to 6). */
  compressionLevel: setting(Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])),
  /** A document (`"docx"`, the default), or a template that new documents start from (`"dotx"`). */
  variant: setting(DocxVariant),
  /**
   * Write one XML file, which Word calls an "XML Document", in place of a zip
   * (no by default). The output is text.
   */
  flat: setting(Schema.Boolean),
});
export type DocxWriterOptions = typeof DocxWriterOptions.Type;

/** One thing the writer reports for the whole document, with how many times it met it. */
const counted = (
  count: number,
  code: string,
  severity: Diagnostic["severity"],
  detail: string,
): ReadonlyArray<Diagnostic> =>
  count === 0 ? [] : [{ format: "docx", stage: "write", code, severity, path: [], detail }];

/** What a document holds that Word doesn't, or that it lacks itself. */
const contentDiagnostics = ({
  feet,
  unstyled,
  pictures,
  attributed,
  flattened,
}: RelCollector): ReadonlyArray<Diagnostic> => [
  ...counted(
    feet,
    "docx.tableFoot",
    "converted",
    `the foot of ${feet} table(s) written as body rows: Word's tables have none`,
  ),
  ...counted(
    unstyled,
    "docx.cellStyleSkipped",
    "dropped-formatting",
    `the font or number format of ${unstyled} table cell(s) not written`,
  ),
  ...counted(
    pictures.missing,
    "docx.imageMissing",
    "dropped-content",
    `${pictures.missing} image(s) written as their alternate text: the document has no file for them`,
  ),
  ...counted(
    attributed,
    "docx.imageAttributesSkipped",
    "dropped-formatting",
    `attributes other than the width and height of ${attributed} image(s) not written`,
  ),
  ...counted(
    flattened,
    "docx.figureFlattened",
    "converted",
    `${flattened} figure(s) that are not a paragraph of pictures with one caption written as their paragraphs`,
  ),
];

/** Create a DOCX Writer. */
export const makeDocxWriter = (given: DocxWriterOptions = {}): Writer<DocxFeature> => {
  const options = checked(DocxWriterOptions, given);
  const level = settingOr(options.compressionLevel, 6);
  const variant = settingOr(options.variant, "docx");
  const isFlat = settingOr(options.flat, false);
  const write = (doc: Doc<DocxFeature>): Effect.Effect<Content, DocumentWriteError> => {
    const rel = new RelCollector(Option.getOrElse(doc.resources, () => ({})));
    return Effect.try({
      try: () => {
        const body = renderBlocks(doc.blocks, rel, 0);
        const files = {
          "[Content_Types].xml": contentTypesXml(rel, variant),
          "_rels/.rels": rootRelsXml(),
          "word/document.xml": documentXml(body),
          "word/numbering.xml": numberingXml(rel),
          "word/styles.xml": stylesXml(),
          "word/_rels/document.xml.rels": documentRelsXml(rel),
          ...noteParts(rel),
          ...Object.fromEntries(
            rel.pictures.written.map(
              ({ target, resource }) => [`word/${target}`, resource.bytes] as const,
            ),
          ),
          ...propsParts(doc.meta),
        };
        return isFlat
          ? textContent(flatPackage(files, "Word.Document"))
          : bytes(zipOf(files, level));
      },
      catch: (cause) =>
        new DocumentWriteError({
          format: "docx",
          reason: `Failed to generate docx: ${String(cause)}`,
          cause,
        }),
    }).pipe(
      Effect.tap(() =>
        logDiagnostics([...contentDiagnostics(rel), ...metadataDiagnostics("docx", doc.meta)]),
      ),
    );
  };
  return makeWriter("docx", Docx, write);
};

/** A DOCX writer, as a service: a program that depends on it can have one provided. */
export class DocxWriter extends Context.Service<DocxWriter, Writer<DocxFeature>>()(
  "@thomasfosterau/effect-document/DocxWriter",
) {
  /** The DOCX writer with its default options. */
  static readonly layer = Layer.sync(DocxWriter, () => makeDocxWriter());

  /** A DOCX writer with `options`. */
  static readonly layerWith = (options: DocxWriterOptions): Layer.Layer<DocxWriter> =>
    Layer.sync(DocxWriter, () => makeDocxWriter(options));
}
