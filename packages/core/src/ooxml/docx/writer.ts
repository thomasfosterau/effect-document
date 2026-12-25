/**
 * The DOCX Writer: a DOCX-profile document -> .docx bytes.
 *
 * Emits a minimal-but-valid WordprocessingML package: paragraphs and runs with
 * bold/italic/underline/strike/super/sub/small-caps, headings via paragraph
 * styles, hyperlinks (with relationships), bullet/ordered lists (via a small
 * numbering part: one numbering instance per list, so each ordered list restarts at
 * its `start`; nested lists by `w:ilvl`), code blocks and tables. A styles
 * part defines the Heading1-6, Code, Caption, Hyperlink and TableGrid styles it refers to.
 */

import * as Predicate from "effect/Predicate";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import {
  type Attributes,
  type Block,
  type BlockOf,
  bytes,
  type Content,
  type Diagnostic,
  EMU_PER_INCH,
  type Figure,
  type Image,
  type Resources,
  type Doc,
  type Header,
  type Inline,
  type InlineOf,
  isNodeIn,
  logDiagnostics,
  type Link,
  type Para,
  type Plain,
  makeWriter,
  makeWriterTag,
  type Quoted,
  type Note,
  type PlacedCell,
  type Style,
  type Table,
  type TableCell,
  tableGrid,
  WriteError,
  type Writer,
} from "../../index.ts";
import {
  metadataDiagnostics,
  NS_CONTENT_TYPES,
  NS_PKG_REL,
  NS_REL_DOC,
  PROPS_CONTENT_TYPES,
  propsParts,
  propsRelationships,
  XML_DECL,
  escapeAttr,
  escapeXml,
  zipParts,
} from "../shared/index.ts";
import { Docx, type DocxFeature } from "./profile.ts";
import { DRAWING_NAMESPACES, drawingXml } from "./pictureParts.ts";
import { hasOtherAttributes, PictureFiles } from "../shared/media.ts";
import { cellStyleXml, hasUnwrittenStyle, styleOf } from "./cellStyle.ts";
import { TEXT_WIDTH } from "./tables.ts";
import { settingOr } from "../../io/settings.ts";

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const CT_DOCUMENT =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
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
const ABSTRACT_ORDERED = 1;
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
}

/** A relationship of the text or the notes: a link's address, or a picture's file or address. */
interface PartLink {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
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
  /** Each list's numbering instance, in numId order: a bullet list, or an ordered list's start. */
  private readonly lists: Array<number | "bullet"> = [];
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
   * A fresh numbering instance for one list: a bullet list, or an ordered
   * list starting at `start`. Every list gets its own, so adjacent lists of
   * the same kind stay separate lists and each ordered list restarts.
   */
  addList(start: number | "bullet"): number {
    this.lists.push(start);
    return this.lists.length;
  }
  /** The numbering instances as (numId, bullet or start). */
  get numberings(): ReadonlyArray<{ numId: number; start: number | "bullet" }> {
    return this.lists.map((start, n) => ({ numId: n + 1, start }));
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

const rPr = (f: Fmt): string => {
  const parts: string[] = [];
  // w:rStyle comes first in w:rPr (CT_RPr's sequence)
  if (f.link) parts.push('<w:rStyle w:val="Hyperlink"/>');
  if (f.b) parts.push("<w:b/>");
  if (f.i) parts.push("<w:i/>");
  if (f.u) parts.push('<w:u w:val="single"/>');
  if (f.strike) parts.push("<w:strike/>");
  if (f.caps) parts.push("<w:smallCaps/>");
  if (f.vert) parts.push(`<w:vertAlign w:val="${f.vert}"/>`);
  return Arr.isReadonlyArrayNonEmpty(parts) ? `<w:rPr>${parts.join("")}</w:rPr>` : "";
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

const run = (text: string, f: Fmt): string => `<w:r>${rPr(f)}${runContent(text)}</w:r>`;

const inlineRuns = (ns: ReadonlyArray<Inline>, f: Fmt, rel: RelCollector): string =>
  ns.map((n) => inlineToRuns(n, f, rel)).join("");

const quotedRuns = (n: Quoted, f: Fmt, rel: RelCollector): string => {
  const [open, close] = n.quoteType === "single" ? ["\u2018", "\u2019"] : ["\u201C", "\u201D"];
  return run(open, f) + inlineRuns(n.content, f, rel) + run(close, f);
};

const hyperlinkRuns = (n: Link, f: Fmt, rel: RelCollector): string => {
  // "#name" links to a bookmark in this document; anything else is external.
  const target = n.target.url.startsWith("#")
    ? `w:anchor="${escapeAttr(n.target.url.substring(1))}"`
    : `r:id="${rel.addLink(REL_HYPERLINK, n.target.url, true)}"`;
  // The look comes from the Hyperlink style rather than a direct underline,
  // so the reader doesn't mistake it for an `Underline`.
  return `<w:hyperlink ${target}>${inlineRuns(n.content, { ...f, link: true }, rel)}</w:hyperlink>`;
};

/** An image as a drawing, or its alternate text when the document lacks its file. */
const imageRuns = (n: Image, f: Fmt, rel: RelCollector): string => {
  if (hasOtherAttributes(n)) rel.attributed += 1;
  return Option.match(rel.pictures.source(n.target.url), {
    onNone: () => {
      rel.pictures.missing += 1;
      return inlineRuns(n.alt, f, rel);
    },
    onSome: (source) => {
      const link = Predicate.isTagged(source, "File")
        ? rel.addLink(REL_IMAGE, source.target, false)
        : rel.addLink(REL_IMAGE, source.url, true);
      return `<w:r>${drawingXml(n, source, link, rel.pictures.nextDrawing(), TEXT_WIDTH * EMU_PER_TWIP)}</w:r>`;
    },
  });
};

/**
 * An inline of the DOCX profile. The table is exhaustive over the profile's
 * inlines, so a feature added to the profile without a rendering here is a
 * compile error.
 */
const docxInline = (n: InlineOf<DocxFeature>, f: Fmt, rel: RelCollector): string =>
  Match.valueTags(n, {
    Str: (s) => run(s.text, f),
    Space: () => run(" ", f),
    SoftBreak: () => run(" ", f),
    LineBreak: () => `<w:r>${rPr(f)}<w:br/></w:r>`,
    Emph: (m) => inlineRuns(m.content, { ...f, i: true }, rel),
    Strong: (m) => inlineRuns(m.content, { ...f, b: true }, rel),
    Underline: (m) => inlineRuns(m.content, { ...f, u: true }, rel),
    Strikeout: (m) => inlineRuns(m.content, { ...f, strike: true }, rel),
    Superscript: (m) => inlineRuns(m.content, { ...f, vert: "superscript" }, rel),
    Subscript: (m) => inlineRuns(m.content, { ...f, vert: "subscript" }, rel),
    SmallCaps: (m) => inlineRuns(m.content, { ...f, caps: true }, rel),
    Link: (l) => hyperlinkRuns(l, f, rel),
    Image: (image) => imageRuns(image, f, rel),
    Note: (note) =>
      `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>` +
      `<w:footnoteReference w:id="${rel.addNote(() => noteXml(note, rel))}"/></w:r>`,
    // a span is its content; its id, a bookmark around it
    Span: (sp) => rel.bookmarked(idOf(sp), inlineRuns(sp.content, f, rel)),
  });

/**
 * An inline outside the DOCX profile, in a document handed over with
 * `trustAs`: inline code as a plain run and quotations in quotation marks
 * (neither reads back as such); anything else is dropped.
 */
const otherInline = (n: Inline, f: Fmt, rel: RelCollector): string =>
  Predicate.isTagged(n, "Code")
    ? run(n.text, f)
    : Predicate.isTagged(n, "Quoted")
      ? quotedRuns(n, f, rel)
      : "";

const inlineToRuns = (n: Inline, f: Fmt, rel: RelCollector): string =>
  isNodeIn(Docx, n) ? docxInline(n, f, rel) : otherInline(n, f, rel);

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
    Option.filter(lead, (b): b is Header => Predicate.isTagged(b, "Header")),
    {
      onNone: () => "",
      onSome: (h) => `<w:pStyle w:val="Heading${h.level}"/>`,
    },
  );
  const content = Option.match(lead, { onNone: () => [], onSome: (p) => p.content });
  const id = Option.flatMap(lead, (p) =>
    Predicate.isTagged(p, "Header") ? idOf(p) : Option.none(),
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
        (b): b is Para | Plain | Header =>
          Predicate.isTagged(b, "Para") ||
          Predicate.isTagged(b, "Plain") ||
          Predicate.isTagged(b, "Header"),
      );
      return (
        listParagraph(lead, numId, ilvl, rel, align) +
        (Option.isSome(lead) ? rest : item)
          .map((b) =>
            renderBlock(b, rel, Math.min(ilvl + 1, MAX_ILVL), { indent: levelIndent(ilvl), align }),
          )
          .join("")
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
    onSome: (a) => (a === "default" ? "" : a === "justify" ? "both" : a),
  });

/** The width of `columns` together; none unless each has one. */
const widthOf = (columns: ReadonlyArray<Column>): Option.Option<number> =>
  Option.map(Option.all(columns.map((c) => c.width)), (widths) =>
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
    onSome: (w) => `<w:tcW w:w="${w}" w:type="dxa"/>`,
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
    .toSorted(([a], [b]) => a.column - b.column)
    .map(([cell, content]) => {
      const gap = EMPTY_CELL.repeat(cell.column - next);
      next = cell.column + cell.colSpan;
      return gap + cellXml(cell, columns, content);
    })
    .join("");
  return xml === "" ? EMPTY_CELL : xml;
};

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
  const inner = cell.content.map((b) => renderBlock(b, rel, 0, place)).join("");
  return inner === "" || inner.endsWith("</w:tbl>")
    ? `${inner}<w:p>${pPrXml("", place)}</w:p>`
    : inner;
};

const renderTable = (t: Table, rel: RelCollector, indent: number): string => {
  const grid = tableGrid(t);
  if (Arr.isReadonlyArrayNonEmpty(t.foot)) rel.feet += 1;
  const count = grid.reduce(
    (m, row) => Math.max(m, ...row.slice(-1).map((c) => c.column + c.colSpan)),
    0,
  );
  const columns = Array.from({ length: count }, (_, c): Column => {
    const spec = Option.fromUndefinedOr(t.colSpecs[c]);
    return {
      align: Option.flatMap(spec, (s) => s.align),
      width: Option.flatMap(spec, (s) => s.width).pipe(
        Option.map((width) => Math.round(width * TEXT_WIDTH)),
        Option.filter((width) => width > 0),
      ),
    };
  });
  // by column, the merged cell that reaches the row being written
  const open = new Map<number, readonly [cell: PlacedCell, end: number]>();
  const rows = grid.map((row, r) => {
    const continued = Array.from(open.values())
      .filter(([, end]) => end > r)
      .map(([cell]) => [cell, Option.none<string>()] as const);
    const own = row.map((cell) => {
      open.set(cell.column, [cell, r + cell.rowSpan]);
      return [cell, Option.some(cellContent(cell, columns, rel))] as const;
    });
    const head = r < t.head.length ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
    return `<w:tr>${head}${rowXml([...continued, ...own], columns)}</w:tr>`;
  });
  const width = Option.match(widthOf(columns), {
    onNone: () => `<w:tblW w:w="0" w:type="auto"/>`,
    onSome: (w) => `<w:tblW w:w="${w}" w:type="${w > 0 ? "dxa" : "auto"}"/>`,
  });
  const caption = Option.match(
    Option.filter(t.caption, (content) => Arr.isReadonlyArrayNonEmpty(content)),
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
    `<w:tblLook w:val="${Arr.isReadonlyArrayEmpty(t.head) ? "0000" : "0020"}"/></w:tblPr>` +
    `<w:tblGrid>${columns.map((c) => `<w:gridCol w:w="${Option.getOrElse(c.width, () => FITTED)}"/>`).join("")}</w:tblGrid>` +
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
  const inner = content.map((b) => renderBlock(b, rel, 0, IN_NOTE)).join("");
  const leads =
    first !== undefined &&
    (Predicate.isTagged(first, "Para") || Predicate.isTagged(first, "Plain"));
  const own = leads ? inner : `<w:p>${pPrXml("FootnoteText", FLOW)}</w:p>${inner}`;
  const xml = own.replace("</w:pPr>", () => `</w:pPr>${NOTE_MARK}`);
  // a note must end with a paragraph, as a cell must
  return apart(xml.endsWith("</w:tbl>") ? `${xml}<w:p/>` : xml);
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
    Arr.isReadonlyArrayNonEmpty(picture.content) &&
    picture.content.every((n) => Predicate.isTagged(n, "Image"));
  if (!isPicture || Arr.isReadonlyArrayNonEmpty(rest) || caption.length !== 1) rel.flattened += 1;
  return (
    content.map((b) => renderBlock(b, rel, ilvl, place)).join("") +
    caption.map((b) => renderBlock(b, rel, ilvl, { ...place, style: "Caption" })).join("")
  );
};

/**
 * A block of the DOCX profile; `ilvl` is the list level a nested list here
 * would take (0 outside lists). Exhaustive over the profile's blocks.
 */
const docxBlock = (
  b: BlockOf<DocxFeature>,
  rel: RelCollector,
  ilvl: number,
  place: Place,
): string =>
  Match.valueTags(b, {
    Para: (p) => `<w:p>${pPrXml(place.style ?? "", place)}${inlineRuns(p.content, {}, rel)}</w:p>`,
    Plain: (p) => `<w:p>${pPrXml(place.style ?? "", place)}${inlineRuns(p.content, {}, rel)}</w:p>`,
    Header: (h) =>
      `<w:p>${pPrXml(`Heading${h.level}`, place)}${rel.bookmarked(idOf(h), inlineRuns(h.content, {}, rel))}</w:p>`,
    BulletList: (l) => renderList(l.items, rel.addList("bullet"), ilvl, rel, place.align),
    OrderedList: (l) =>
      renderList(l.items, rel.addList(Option.getOrElse(l.start, () => 1)), ilvl, rel, place.align),
    CodeBlock: (c) => `<w:p>${pPrXml("Code", place)}<w:r>${runContent(c.text)}</w:r></w:p>`,
    Table: (t) => renderTable(t, rel, place.indent),
    Figure: (figure) => renderFigure(figure, rel, ilvl, place),
  });

/**
 * A block outside the DOCX profile, in a document handed over with
 * `trustAs`: a rule as a bordered empty paragraph, block quotes and divs
 * flattened into their content, a line block as one paragraph per line
 * (none of which reads back as such); anything else is dropped.
 */
const otherBlock = (b: Block, rel: RelCollector, ilvl: number, place: Place): string => {
  if (Predicate.isTagged(b, "HorizontalRule")) {
    return `<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>${placeXml(place)}</w:pPr></w:p>`;
  } else if (Predicate.isTagged(b, "BlockQuote") || Predicate.isTagged(b, "Div")) {
    return b.content.map((x) => renderBlock(x, rel, ilvl, place)).join("");
  } else if (Predicate.isTagged(b, "LineBlock")) {
    return b.lines
      .map((line) => `<w:p>${pPrXml("", place)}${inlineRuns(line, {}, rel)}</w:p>`)
      .join("");
  }
  return "";
};

/** `ilvl`: the list level a nested list here would take (0 outside lists). */
const renderBlock = (b: Block, rel: RelCollector, ilvl: number, place = FLOW): string =>
  isNodeIn(Docx, b) ? docxBlock(b, rel, ilvl, place) : otherBlock(b, rel, ilvl, place);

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
  `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_REL_DOC}" ${DRAWING_NAMESPACES}>` +
  `<w:body>${apart(body)}<w:sectPr/></w:body>` +
  `</w:document>`;

const levels = (fmt: (ilvl: number) => string): string =>
  Array.from(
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
  `<w:footnotes xmlns:w="${NS_W}" xmlns:r="${NS_REL_DOC}" ${DRAWING_NAMESPACES}>` +
  noteLine(-1, "separator") +
  noteLine(0, "continuationSeparator") +
  rel.notes.map((xml, n) => `<w:footnote w:id="${n + 1}">${xml}</w:footnote>`).join("") +
  `</w:footnotes>`;

const numberingXml = (rel: RelCollector): string =>
  XML_DECL +
  `<w:numbering xmlns:w="${NS_W}">` +
  `<w:abstractNum w:abstractNumId="${ABSTRACT_BULLET}">` +
  levels(() => `<w:numFmt w:val="bullet"/><w:lvlText w:val="&#8226;"/>`) +
  `</w:abstractNum>` +
  `<w:abstractNum w:abstractNumId="${ABSTRACT_ORDERED}">` +
  levels((ilvl) => `<w:numFmt w:val="decimal"/><w:lvlText w:val="%${ilvl + 1}."/>`) +
  `</w:abstractNum>` +
  rel.numberings
    .map(({ numId, start }) =>
      start === "bullet"
        ? `<w:num w:numId="${numId}"><w:abstractNumId w:val="${ABSTRACT_BULLET}"/></w:num>`
        : `<w:num w:numId="${numId}"><w:abstractNumId w:val="${ABSTRACT_ORDERED}"/>` +
          `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`,
    )
    .join("") +
  `</w:numbering>`;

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

const contentTypesXml = (rel: RelCollector): string =>
  XML_DECL +
  `<Types xmlns="${NS_CONTENT_TYPES}">` +
  `<Default Extension="rels" ContentType="${CT_RELS}"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="${CT_DOCUMENT}"/>` +
  `<Override PartName="/word/numbering.xml" ContentType="${CT_NUMBERING}"/>` +
  `<Override PartName="/word/styles.xml" ContentType="${CT_STYLES}"/>` +
  rel.pictures.written
    .map(
      ({ target, resource }) =>
        `<Override PartName="/word/${target}" ContentType="${escapeAttr(resource.mediaType)}"/>`,
    )
    .join("") +
  (Arr.isReadonlyArrayNonEmpty(rel.notes)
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
  Arr.isReadonlyArrayEmpty(rel.notes)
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
  (Arr.isReadonlyArrayEmpty(rel.notes)
    ? ""
    : `<Relationship Id="rIdNotes" Type="${REL_FOOTNOTES}" Target="footnotes.xml"/>`) +
  linkRels(rel.links) +
  `</Relationships>`;

// ============================================================================
// Writer
// ============================================================================

/** Options for the DOCX writer. */
export interface DocxWriterOptions {
  readonly compressionLevel?: Option.Option<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9>;
}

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
export const makeDocxWriter = (options: DocxWriterOptions = {}): Writer<DocxFeature> => {
  const level = settingOr(options.compressionLevel, 6);
  const write = (doc: Doc<DocxFeature>): Effect.Effect<Content, WriteError> => {
    const rel = new RelCollector(Option.getOrElse(doc.resources, () => ({})));
    return Effect.try({
      try: () => {
        const body = doc.blocks.map((b) => renderBlock(b, rel, 0)).join("");
        const files = {
          "[Content_Types].xml": contentTypesXml(rel),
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
        return bytes(zipParts(files, level));
      },
      catch: (cause) =>
        new WriteError({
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

/** The Context tag for the DOCX writer, so a program can depend on a DOCX writer and have one provided. */
export const DocxWriterTag = makeWriterTag<DocxFeature>("docx");
/** A Layer providing the default DOCX writer for {@link DocxWriterTag}. */
export const DocxWriterLive = Layer.succeed(DocxWriterTag, makeDocxWriter());
