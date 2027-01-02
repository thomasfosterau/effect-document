/**
 * The DOCX Reader: .docx bytes -> a prose document in the DOCX profile.
 *
 * Parses `word/document.xml`: paragraphs (headings by outline level or
 * style, list items via `w:numPr` or a style, their kind, numbers and nesting
 * from `word/numbering.xml` and `w:ilvl`, with a paragraph or table indented to an open list's level read
 * as a continuation of its last item), runs (bold/italic/underline/strike/super/sub/small-caps, with
 * OOXML's explicit "off" toggle values), hyperlinks (external through the
 * document relationships, internal `w:anchor`s as `#anchor`; a bookmark
 * around a whole heading as its id, and other bookmarked text as a `Span`
 * with the bookmark as its id), simple and
 * complex fields (a HYPERLINK field becomes a link), tables, and the content
 * of tracked insertions, content controls and text boxes. Tracked deletions are dropped,
 * and a page break ends the paragraph.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { sniffOpc } from "../shared/sniff.ts";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  Attributes,
  type Block,
  BlockQuote,
  Code,
  CodeBlock,
  HorizontalRule,
  DEFAULT_MAX_NESTING_DEPTH,
  document,
  Emph,
  Figure,
  Header,
  type Inline,
  inlinesToText,
  LineBreak,
  Link,
  Math as Equation,
  Note,
  Para,
  Plain,
  SmallCaps,
  Span,
  str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  Underline,
} from "../../schema/index.ts";
import { type Doc, trustAs, type Diagnostic } from "../../profile/index.ts";
import {
  type Content,
  contentToBytes,
  limitNestingDepth,
  logDiagnostics,
  DocumentParseError,
  makeReader,
  type Reader,
  type Sniffer,
} from "../../io/index.ts";
import { hyperlinkField } from "../../io/fields.ts";
import { isCharacter, officeText, symbolCharacter, symbolFont } from "../../io/symbolFonts.ts";
import {
  requiredXml,
  OpcLimits,
  OpcReader,
  readPackageMeta,
  type XmlElement,
  findChild,
  findChildren,
  getAttr,
  ListStack,
  ooxmlParseError,
} from "../shared/index.ts";
import { Docx, type DocxFeature } from "./profile.ts";
import { CellStyles } from "./cellStyle.ts";
import { tableLooks, TableStyles } from "./tableStyle.ts";
import { DocumentNotes, isNoteMark, NOTE_REFERENCES, type NoteKind, targetsOf } from "./notes.ts";
import { ownAlign } from "../shared/aligns.ts";
import { DocumentDrawings, figureCaptions, DRAWING_ELEMENTS } from "./pictures.ts";
import {
  alignOf,
  columnsOf,
  gridRows,
  headRows,
  propAttr,
  tableCaptions,
  TEXT_WIDTH,
  textWidthOf,
} from "./tables.ts";
import { type BlockControl, blockControl } from "./controls.ts";
import { childInt, childVal, leftIndent, Numbering } from "./numbering.ts";
import { outlineLevel, ParagraphStyles } from "./paragraphStyles.ts";
import { isOn, type TextMarks, TextStyles } from "./textMarks.ts";
import { writeTex } from "../../math/writeTex.ts";
import { readMath } from "../shared/readMath.ts";
import { diagramsRead } from "../shared/diagrams.ts";
import { checked, limitSetting, optionOf, setting, settingOr } from "../../io/settings.ts";
import { skippedContent } from "../../io/skipped.ts";

/** Options for the DOCX reader: zip resource limits and the nesting-depth limit. */
export const DocxReaderOptions = Schema.Struct({
  /** Zip-bomb limits (entry count, entry size, total size); see `OpcLimits`. */
  limits: setting(OpcLimits),
  /** The password of a protected file. */
  password: setting(Schema.RedactedFromValue(Schema.String)),
  /**
   * The deepest nesting (e.g. tables and text boxes inside one another) the reader accepts before
   * failing with a `"LimitExceeded"` DocumentParseError. Defaults to
   * `DEFAULT_MAX_NESTING_DEPTH` (128).
   */
  maxDepth: limitSetting,
});
export type DocxReaderOptions = typeof DocxReaderOptions.Type;

/** Main-part content types this reader accepts. */
const MAIN_CONTENT_TYPES = [
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  "application/vnd.ms-word.document.macroEnabled.main+xml",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
  "application/vnd.ms-word.template.macroEnabledTemplate.main+xml",
];

const wrap = (node: Inline, marks: TextMarks): Inline => {
  let currentNode = node;
  if (marks.smallCaps) currentNode = new SmallCaps({ content: [currentNode] });
  if (marks.vertical === "superscript") currentNode = new Superscript({ content: [currentNode] });
  if (marks.vertical === "subscript") currentNode = new Subscript({ content: [currentNode] });
  if (marks.italic) currentNode = new Emph({ content: [currentNode] });
  if (marks.bold) currentNode = new Strong({ content: [currentNode] });
  if (marks.underline) currentNode = new Underline({ content: [currentNode] });
  if (marks.strike || marks.doubleStrike) currentNode = new Strikeout({ content: [currentNode] });
  return currentNode;
};

// ============================================================================
// Inline content
// ============================================================================

/** Marks a page break inside a paragraph's inlines; the paragraph splits there. */
const PAGE_BREAK: unique symbol = Symbol("pageBreak");
type Piece = Inline | typeof PAGE_BREAK;

interface Field {
  instr: string;
  phase: "instr" | "result";
  readonly result: Piece[];
}

/** Which bookmarks (by name) become spans carrying their name as an id. */
type BookmarkFilter = (name: string) => boolean;

/** No bookmark becomes a span (code, whose text has no inlines to wrap). */
const NO_BOOKMARKS: BookmarkFilter = () => false;

/** Run children that stand for a fixed character. */
const RUN_TEXT = HashMap.make(["tab", "\t"], ["noBreakHyphen", "\u2011"], ["softHyphen", "\u00ad"]);

/** The fonts of a run's own properties. */
const runFonts = (run: XmlElement): ReadonlyArray<string> => {
  const properties = findChild(run, "rPr");
  const fonts = properties === undefined ? undefined : findChild(properties, "rFonts");
  return fonts === undefined ? [] : [getAttr(fonts, "ascii") ?? "", getAttr(fonts, "hAnsi") ?? ""];
};

/** The character of a `w:sym`: none if its code is the font's own, and the font is not a known one. */
const symbolOf = (el: XmlElement): Option.Option<string> => {
  const code = Number.parseInt(getAttr(el, "char") ?? "", 16);
  return Option.orElse(
    Option.flatMap(symbolFont(getAttr(el, "font") ?? ""), (font) => symbolCharacter(font, code)),
    () => (isCharacter(code) ? Option.some(String.fromCharCode(code)) : Option.none()),
  );
};

/** The parts of a field that are no text. */
const FIELD_PARTS: ReadonlyArray<string> = ["fldChar", "instrText"];

/** Wrappers whose runs are visible text: tracked insertions and moves, smart tags, custom XML, text directions. */
const TRANSPARENT_WRAPPERS = HashSet.make("ins", "moveTo", "smartTag", "customXml", "dir", "bdo");

/** What a paragraph's inlines refer to outside it. */
interface References {
  /** Relationship targets by id. */
  readonly rels: ReadonlyMap<string, string>;
  /** The note a reference is to; none, and reported, when it is not there. */
  readonly note: (kind: NoteKind, id: string) => Option.Option<Note>;
  /** The document's pictures, text boxes and diagrams. */
  readonly drawings: DocumentDrawings;
  /** Where the content of text boxes, and diagrams, met on the way are put, to go after the paragraph. */
  readonly anchored: Set<XmlElement>;
  readonly textStyles: TextStyles;
  /** Where the runs whose text is hidden are put, to be reported. */
  readonly hidden: Set<XmlElement>;
}

/**
 * Collects a paragraph's inlines, threading complex-field state
 * (`w:fldChar` begin/separate/end, `w:instrText`) across runs: a field's
 * instruction text is dropped and its result kept, as a link for HYPERLINK.
 */
class InlineCollector {
  readonly out: Piece[] = [];
  private readonly fields: Field[] = [];
  /** The bookmarks open in the paragraph: their `w:id`, name, and where their content starts in `out`. */
  private readonly bookmarks: Array<{
    readonly wid: string;
    readonly name: string;
    readonly at: number;
  }> = [];

  /** Whether a note's own number was just read: the space after it is no part of the note's text. */
  private afterMark = false;

  private readonly refs: References;
  private readonly keep: BookmarkFilter;
  /** Whether the paragraph's style hides its text. */
  private readonly hides: boolean;

  constructor(refs: References, keep: BookmarkFilter, hides: boolean) {
    this.refs = refs;
    this.keep = keep;
    this.hides = hides;
  }

  push(piece: Piece): void {
    const field = this.fields[this.fields.length - 1];
    if (field === undefined) this.out.push(piece);
    else if (field.phase === "result") field.result.push(piece);
  }

  private emitField(field: Field): void {
    const target = hyperlinkField(field.instr);
    const inlines = field.result.filter((piece): piece is Inline => piece !== PAGE_BREAK);
    if (Option.isSome(target)) this.push(new Link({ content: inlines, target: target.value }));
    else for (const piece of field.result) this.push(piece);
  }

  /** Close any field left open at the end of the paragraph, and any bookmark (it ends in a later one). */
  finish(): Piece[] {
    while (Array.isReadonlyArrayNonEmpty(this.fields)) this.emitField(this.fields.pop()!);
    this.bookmarks.toReversed().forEach((bookmark) => this.closeBookmark(bookmark.wid));
    return this.out;
  }

  /** A kept bookmark opens a span (outside fields, whose pieces go elsewhere). */
  private bookmarkStart(el: XmlElement): void {
    const name = getAttr(el, "name") ?? "";
    const wid = getAttr(el, "id");
    if (wid === undefined || !this.keep(name) || Array.isReadonlyArrayNonEmpty(this.fields)) return;
    this.bookmarks.push({ wid, name, at: this.out.length });
  }

  /**
   * Close bookmark `wid`: its content becomes a `Span` with the bookmark's name
   * as its id. A bookmark that started inside it and is still open
   * overlaps it, so it is dropped; content with a page break isn't wrapped.
   */
  private closeBookmark(wid?: string): void {
    const lastIndex = this.bookmarks.findLastIndex((other) => other.wid === wid);
    const bookmark = this.bookmarks[lastIndex];
    if (bookmark === undefined) return;
    this.bookmarks.splice(lastIndex);
    const content = this.out.slice(bookmark.at);
    if (content.some((piece) => piece === PAGE_BREAK)) return;
    this.out.splice(
      bookmark.at,
      content.length,
      new Span({
        attr: Option.some(Attributes.make({ id: Option.some(bookmark.name) })),
        content: content.filter((piece): piece is Inline => piece !== PAGE_BREAK),
      }),
    );
  }

  run(xmlElement: XmlElement): void {
    const marks = this.refs.textStyles.ofRun(xmlElement, this.hides);
    for (const child of xmlElement.children) {
      // the marks of a field are often hidden though its result is not
      if (marks.hidden && !FIELD_PARTS.includes(child.name)) {
        if (child.name === "t") this.refs.hidden.add(xmlElement);
        continue;
      }
      this.runChild(xmlElement, child, marks);
      // the rest of the run is the reference's own mark, in place of a number
      if (NOTE_REFERENCES.has(child.name) && isOn(getAttr(child, "customMarkFollows"))) return;
    }
  }

  /** A run's text, without the space between a note's number and its text. */
  private text(text: string, marks: TextMarks): void {
    const own = this.afterMark ? text.replace(/^[ \t]/, "") : text;
    this.afterMark = false;
    if (own === "" && text !== "") return;
    if (marks.code) this.code(own, marks);
    else this.push(wrap(str(own), marks));
  }

  /** Code, which goes on from the run before it: Word splits a word at each edit of it. */
  private code(text: string, marks: TextMarks): void {
    const field = this.fields.at(-1);
    const target = field?.phase === "result" ? field.result : this.out;
    const last = target.at(-1);
    const isOpen = field === undefined || field.phase === "result";
    const goesOn =
      isOpen && last instanceof Code && !this.bookmarks.some(({ at }) => at === this.out.length);
    const node = wrap(new Code({ text: goesOn ? last.text + text : text }), marks);
    // in one look only
    if (goesOn && node instanceof Code) target.splice(-1, 1, node);
    else this.push(wrap(new Code({ text }), marks));
  }

  private noteReference(el: XmlElement, kind: NoteKind): void {
    const note = this.refs.note(kind, getAttr(el, "id") ?? "");
    if (Option.isSome(note)) this.push(note.value);
  }

  private runChild(run: XmlElement, child: XmlElement, marks: TextMarks): void {
    const text =
      child.name === "t"
        ? Option.some(officeText(child.text, () => runFonts(run)))
        : child.name === "sym"
          ? symbolOf(child)
          : HashMap.get(RUN_TEXT, child.name);
    const note = NOTE_REFERENCES.get(child.name);
    if (Option.isSome(text)) this.text(text.value, marks);
    else if (note !== undefined) this.noteReference(child, note);
    else if (isNoteMark(child)) this.afterMark = true;
    else if (DRAWING_ELEMENTS.includes(child.name)) this.drawing(child);
    else if (child.name === "br" && marks.code && getAttr(child, "type") === undefined)
      this.code("\n", marks);
    else if (child.name === "br")
      this.push(getAttr(child, "type") === "page" ? PAGE_BREAK : new LineBreak());
    else if (child.name === "cr") this.push(new LineBreak());
    else if (child.name === "instrText") this.instrText(child.text);
    else if (child.name === "fldChar") this.fldChar(getAttr(child, "fldCharType"));
  }

  private drawing(el: XmlElement): void {
    const { images, anchored } = this.refs.drawings.drawing(el, this.refs.rels);
    images.forEach((image) => this.push(image));
    anchored.forEach((content) => this.refs.anchored.add(content));
  }

  private instrText(text: string): void {
    const field = this.fields[this.fields.length - 1];
    if (field !== undefined && field.phase === "instr") field.instr += text;
  }

  private fldChar(type?: string): void {
    if (type === "begin") this.fields.push({ instr: "", phase: "instr", result: [] });
    else if (type === "separate") {
      const field = this.fields[this.fields.length - 1];
      if (field !== undefined) field.phase = "result";
    } else if (type === "end") {
      const field = this.fields.pop();
      if (field !== undefined) this.emitField(field);
    }
  }

  /** Paragraph-level content: runs and the containers that wrap them. */
  content(parent: XmlElement): void {
    for (const child of parent.children) this.contentChild(child);
  }

  private contentChild(child: XmlElement): void {
    if (child.name === "r") this.run(child);
    // Tracked insertions, moves and wrappers whose runs are visible text.
    else if (HashSet.has(TRANSPARENT_WRAPPERS, child.name)) this.content(child);
    else if (child.name === "sdt") {
      const sdtContent = findChild(child, "sdtContent");
      if (sdtContent !== undefined) this.content(sdtContent);
    } else if (child.name === "hyperlink") this.hyperlink(child);
    else if (child.name === "fldSimple") this.fldSimple(child);
    else if (MATH_ELEMENTS.includes(child.name))
      mathOf(child).forEach((equation) => this.push(equation));
    else if (child.name === "bookmarkStart") this.bookmarkStart(child);
    else if (child.name === "bookmarkEnd") this.closeBookmark(getAttr(child, "id"));
    // w:del, w:moveFrom (deleted text), w:pPr, proofing marks: skipped.
  }

  /** The inlines inside `el`, collected on their own (fields do not cross it). */
  private inner(el: XmlElement): Piece[] {
    const inner = new InlineCollector(this.refs, this.keep, this.hides);
    inner.content(el);
    return inner.finish();
  }

  private hyperlink(el: XmlElement): void {
    const id = getAttr(el, "id");
    const anchor = getAttr(el, "anchor");
    const address = id === undefined ? "" : (this.refs.rels.get(id) ?? "");
    const url = `${address}${anchor === undefined ? "" : `#${anchor}`}`;
    const title = Option.filter(
      Option.fromUndefinedOr(getAttr(el, "tooltip")),
      (tip) => tip !== "",
    );
    const content = this.inner(el).filter((piece): piece is Inline => piece !== PAGE_BREAK);
    this.push(new Link({ content, target: { url, title } }));
  }

  private fldSimple(el: XmlElement): void {
    const result = this.inner(el);
    const target = hyperlinkField(getAttr(el, "instr") ?? "");
    if (Option.isNone(target)) {
      for (const piece of result) this.push(piece);
      return;
    }
    const content = result.filter((piece): piece is Inline => piece !== PAGE_BREAK);
    this.push(new Link({ content, target: target.value }));
  }
}

/** An equation, and equations on lines of their own. */
const MATH_ELEMENTS: ReadonlyArray<string> = ["oMath", "oMathPara"];

/** Equations as TeX. */
const mathOf = (el: XmlElement): ReadonlyArray<Equation> => {
  const isOwnLine = el.name === "oMathPara";
  return (isOwnLine ? findChildren(el, "oMath") : [el])
    .map((equation) => writeTex(readMath(equation)))
    .filter((text) => text !== "")
    .map((text) => new Equation({ mathType: isOwnLine ? "display" : "inline", text }));
};

/** A paragraph's inlines, split into segments at page breaks. */
const paragraphSegments = (
  xmlElement: XmlElement,
  refs: References,
  keep: BookmarkFilter,
): Inline[][] => {
  const hides = refs.textStyles.hides(paragraphStyle(xmlElement));
  const collector = new InlineCollector(refs, keep, hides);
  collector.content(xmlElement);
  const segments: Inline[][] = [[]];
  for (const piece of collector.finish()) {
    if (piece === PAGE_BREAK) segments.push([]);
    else segments[segments.length - 1]!.push(piece);
  }
  const nonEmpty = segments.filter((segment) => Array.isReadonlyArrayNonEmpty(segment));
  return Array.isReadonlyArrayNonEmpty(nonEmpty) ? nonEmpty : [[]];
};

const paragraphInlines = (
  xmlElement: XmlElement,
  refs: References,
  keep: BookmarkFilter,
): Inline[] => paragraphSegments(xmlElement, refs, keep).flat();

// ============================================================================
// Blocks
// ============================================================================

interface Ctx extends References {
  /** The note of a reference where none can be: always none, and reported. */
  readonly noNote: References["note"];
  readonly numbering: Numbering;
  readonly paragraphStyles: ParagraphStyles;
  /** The headings met that are deeper than the schema's. */
  readonly deepHeadings: Set<XmlElement>;
  /** The bookmarks the document's internal links go to (`w:anchor`, `HYPERLINK \l`). */
  readonly anchors: HashSet.HashSet<string>;
  /** The ids of the paragraph styles for a table's caption. */
  readonly captions: HashSet.HashSet<string>;
  /** The ids of those for a picture's caption. */
  readonly figureCaptions: HashSet.HashSet<string>;
  /** The document's table styles. */
  readonly tableStyles: TableStyles;
  readonly cellStyles: CellStyles;
  /** The width of the text on a page, in twentieths of a point. */
  readonly textWidth: number;
}

/**
 * The ids of the styles Word (`caption`) and Pandoc (`Table Caption`, `Image
 * Caption`) put the caption of a `kind` in: an id is in the language Word was
 * in, a name is not.
 */
const captionStyles = (
  styles: Option.Option<XmlElement>,
  kind: "table" | "image",
): HashSet.HashSet<string> =>
  HashSet.fromIterable([
    "Caption",
    kind === "table" ? "TableCaption" : "ImageCaption",
    ...Option.match(styles, { onNone: () => [], onSome: (root) => findChildren(root, "style") })
      .filter((style) =>
        ["caption", `${kind} caption`].includes(
          Option.getOrElse(
            Option.flatMapNullishOr(Option.fromUndefinedOr(findChild(style, "name")), (name) =>
              getAttr(name, "val"),
            ),
            () => "",
          ).toLowerCase(),
        ),
      )
      .map((style) => getAttr(style, "styleId") ?? ""),
  ]);

/** Every element under `root` in document order, root first, leaving out what is in those named `except` (an explicit stack: bodies nest tables). */
const elementsOf = (root: XmlElement, except = ""): ReadonlyArray<XmlElement> => {
  const stack: Array<XmlElement> = [root];
  return Array.unfold(undefined, () => {
    const el = stack.pop();
    if (el === undefined) return Option.none();
    if (el.name !== except) stack.push(...el.children.toReversed());
    return Option.some([el, undefined] as const);
  });
};

/** The instructions of a paragraph's fields, not of those in its text boxes; one may be split across runs. */
const fieldsOf = (xmlElement: XmlElement): ReadonlyArray<string> => {
  const fields: Array<string> = [];
  for (const el of elementsOf(xmlElement, "txbxContent")) {
    if (el.name === "fldSimple") fields.push(getAttr(el, "instr") ?? "");
    else if (el.name === "fldChar" && getAttr(el, "fldCharType") === "begin") fields.push("");
    else if (el.name === "instrText") fields.push((fields.pop() ?? "") + el.text);
  }
  return fields;
};

/** The bookmarks internal links in `body` go to: hyperlink anchors and `HYPERLINK \l` fields. */
const linkAnchors = (body: XmlElement): HashSet.HashSet<string> =>
  HashSet.fromIterable(
    elementsOf(body).flatMap((el): ReadonlyArray<string> => {
      const anchor = el.name === "hyperlink" ? getAttr(el, "anchor") : undefined;
      if (anchor !== undefined) return [anchor];
      const instr = el.name === "p" ? fieldsOf(el).join("\n") : "";
      return globalThis.Array.from(
        instr.matchAll(/HYPERLINK\b[^"]*?\\l\s+"([^"]*)"/gi),
        (match) => match[1] ?? "",
      );
    }),
  );

/**
 * A heading paragraph's id: the name of its first bookmark. Word's
 * hidden bookmarks (`_GoBack`, `_Toc…`, any name starting with `_`) are
 * skipped unless a link in the document goes to them.
 */
/** Whether a paragraph child is content (a run, link, field…) rather than a marker. */
const isParagraphContent = (el: XmlElement): boolean => PARAGRAPH_CONTENT.includes(el.name);

const bookmarkId = (xmlElement: XmlElement, ctx: Ctx): Option.Option<string> => {
  const kids = xmlElement.children;
  const first = kids.findIndex(isParagraphContent);
  const last = kids.findLastIndex(isParagraphContent);
  // a heading's id bookmark encloses the whole paragraph: it starts before the
  // first content and ends after the last (or in a later paragraph); one that
  // covers only part of the heading is a span in it
  return Array.findFirst(
    kids.flatMap((el, index): ReadonlyArray<string> => {
      if (el.name !== "bookmarkStart" || (first >= 0 && index > first)) return [];
      const wid = getAttr(el, "id");
      const end = kids.findIndex((kid) => kid.name === "bookmarkEnd" && getAttr(kid, "id") === wid);
      return end >= 0 && end < last ? [] : [getAttr(el, "name") ?? ""];
    }),
    keptBookmark(ctx),
  );
};

/** A paragraph's children that hold its text (the rest are properties, bookmarks, proofing marks). */
const PARAGRAPH_CONTENT: ReadonlyArray<string> = [
  "r",
  "hyperlink",
  "fldSimple",
  "ins",
  "moveTo",
  "smartTag",
  "customXml",
  "dir",
  "bdo",
  "sdt",
];

/** Whether a bookmark is kept as an id: named, and not hidden unless a link goes to it. */
const keptBookmark =
  (ctx: Ctx): BookmarkFilter =>
  (name) =>
    name !== "" && (!name.startsWith("_") || HashSet.has(ctx.anchors, name));

/** A paragraph's id, and which of its bookmarks become spans. */
interface ParagraphBookmarks {
  readonly attr: Option.Option<Attributes>;
  readonly spans: BookmarkFilter;
}

/**
 * A paragraph's id (a heading's first kept bookmark) and the bookmarks in it
 * that become spans: the other kept ones.
 */
const paragraphBookmarks = (
  xmlElement: XmlElement,
  ctx: Ctx,
  heading: boolean,
): ParagraphBookmarks => {
  const id = heading ? bookmarkId(xmlElement, ctx) : Option.none();
  const kept = keptBookmark(ctx);
  return {
    attr: Option.map(id, (name) => Attributes.make({ id: Option.some(name) })),
    spans: (name) => kept(name) && !Option.contains(id, name),
  };
};

/** A paragraph's style id, empty when it names none. */
const paragraphStyle = (xmlElement: XmlElement): string => {
  const pPr = findChild(xmlElement, "pPr");
  const pStyle = pPr === undefined ? undefined : findChild(pPr, "pStyle");
  return pStyle === undefined ? "" : (getAttr(pStyle, "val") ?? "");
};

/** The deepest heading the schema has; Word has nine levels. */
const MAX_HEADING = 6;

/** The level of a paragraph that is a heading: what it says itself, or else its style, the schema's deepest for one deeper. */
const headingLevel = (xmlElement: XmlElement, ctx: Ctx): Option.Option<number> =>
  Option.orElse(
    outlineLevel(xmlElement),
    () => ctx.paragraphStyles.of(paragraphStyle(xmlElement)).heading,
  ).pipe(
    Option.filter((level) => level > 0),
    Option.map((level) => {
      if (level > MAX_HEADING) ctx.deepHeadings.add(xmlElement);
      return Math.min(level, MAX_HEADING);
    }),
  );

/** A paragraph's place in a list. */
interface ListItem {
  readonly numId: string;
  readonly ilvl: number;
  /** How many levels deeper than `ilvl` the item nests. */
  readonly depth: number;
}

const listLevel = (ilvl: Option.Option<number>): number =>
  Math.min(
    Math.max(
      Option.getOrElse(Option.filter(ilvl, Number.isFinite), () => 0),
      0,
    ),
    8,
  );

/** The list a paragraph's style puts it in. */
const styleListInfo = (xmlElement: XmlElement, ctx: Ctx): Option.Option<ListItem> =>
  Option.map(
    ctx.paragraphStyles.of(paragraphStyle(xmlElement)).numbering,
    ({ numId, ilvl, styleId, depth }) => ({
      numId,
      ilvl: listLevel(Option.orElse(ctx.numbering.levelOfStyle(numId, styleId), () => ilvl)),
      depth,
    }),
  );

/** The numbering a paragraph gives itself (`w:numPr`), each part of it that it gives. */
const ownNumbering = (xmlElement: XmlElement) => {
  const pPr = findChild(xmlElement, "pPr");
  const numPr = pPr === undefined ? undefined : findChild(pPr, "numPr");
  return Option.map(Option.fromUndefinedOr(numPr), (el) => ({
    numId: childVal(el, "numId"),
    ilvl: childInt(el, "ilvl", "val"),
  }));
};

/** A paragraph's list membership, its own or its style's; `numId="0"` explicitly means "not a list". */
const listInfo = (xmlElement: XmlElement, ctx: Ctx): Option.Option<ListItem> =>
  Option.match(ownNumbering(xmlElement), {
    // a heading's style numbers it, and it is no list item
    onNone: () =>
      Option.isSome(headingLevel(xmlElement, ctx)) ? Option.none() : styleListInfo(xmlElement, ctx),
    onSome: (own) =>
      Option.match(own.numId, {
        // another level of its style's list
        onNone: () =>
          Option.map(
            Option.orElse(styleListInfo(xmlElement, ctx), () =>
              Option.some<ListItem>({ numId: "1", ilvl: 0, depth: 0 }),
            ),
            (item) =>
              Option.match(own.ilvl, {
                onNone: () => item,
                onSome: () => ({ ...item, ilvl: listLevel(own.ilvl), depth: 0 }),
              }),
          ),
        onSome: (numId) =>
          numId === "0"
            ? Option.none()
            : Option.some({ numId, ilvl: listLevel(own.ilvl), depth: 0 }),
      }),
  });

/** The text of a paragraph of code. */
const codeText = (xmlElement: XmlElement, ctx: Ctx): string =>
  inlinesToText(paragraphInlines(xmlElement, { ...ctx, note: ctx.noNote }, NO_BOOKMARKS));

const isLine = (text: string): boolean => !text.includes("\n");

/**
 * Paragraphs of code as blocks: each of one line goes on from the one before
 * it, as they are typed in Word, and one with lines of its own is a block.
 */
const codeBlocks = (paragraphs: ReadonlyArray<XmlElement>, ctx: Ctx): Block[] => {
  const texts = paragraphs.map((xmlElement) => codeText(xmlElement, ctx));
  return Array.isReadonlyArrayNonEmpty(texts)
    ? Array.groupWith(texts, (left, right) => isLine(left) && isLine(right)).map(
        (lines) => new CodeBlock({ text: lines.join("\n") }),
      )
    : [];
};

/** What a paragraph's style says its text is, if it is no heading or list item. */
const paragraphRole = (xmlElement: XmlElement, ctx: Ctx): Option.Option<"quote" | "code"> =>
  xmlElement.name === "p"
    ? ctx.paragraphStyles
        .of(paragraphStyle(xmlElement))
        .role.pipe(
          Option.filter(
            () =>
              Option.isNone(headingLevel(xmlElement, ctx)) &&
              Option.isNone(listInfo(xmlElement, ctx)),
          ),
        )
    : Option.none();

const paragraphToBlocks = (xmlElement: XmlElement, ctx: Ctx): Block[] => {
  const heading = headingLevel(xmlElement, ctx);
  const { attr, spans } = paragraphBookmarks(xmlElement, ctx, Option.isSome(heading));
  const segments = paragraphSegments(xmlElement, ctx, spans);
  return segments.map((inlines, index) =>
    Option.isSome(heading) && index === 0
      ? new Header({ level: heading.value, attr, content: inlines })
      : new Para({ content: inlines }),
  );
};

/** A picture's paragraph and its caption's as a figure; none when no picture could be read. */
const figureOf = (
  xmlElement: XmlElement,
  caption: XmlElement,
  ctx: Ctx,
): Option.Option<Block[]> => {
  const content = paragraphInlines(xmlElement, ctx, keptBookmark(ctx));
  return content.some(
    (inline) => Predicate.isTagged(inline, "Image") || Predicate.isTagged(inline, "Link"),
  )
    ? Option.some([
        new Figure({
          content: [new Para({ content })],
          caption: [new Para({ content: paragraphInlines(caption, ctx, keptBookmark(ctx)) })],
        }),
      ])
    : Option.none();
};

/** A list paragraph as its item's lead block: a `Header` in a heading style, else a `Plain`. */
const listItemBlock = (xmlElement: XmlElement, ctx: Ctx): Block => {
  const heading = headingLevel(xmlElement, ctx);
  const { attr, spans } = paragraphBookmarks(xmlElement, ctx, Option.isSome(heading));
  const content = paragraphInlines(xmlElement, ctx, spans);
  return Option.isSome(heading)
    ? new Header({ level: heading.value, attr, content })
    : new Plain({ content });
};

/** Thrown when tables, text boxes and quotes nest deeper than the reader's `maxDepth`. */
class NestingLimit extends Error {}

/**
 * The deepest chain of nested tables, text boxes and quotes under `el`, counted with an
 * explicit stack: the recursive conversion below would exhaust Node's call
 * stack on a document nested far past `maxDepth` before it could refuse it.
 */
const containerNesting = (el: XmlElement): number => {
  let deepest = 0;
  const stack: Array<readonly [XmlElement, number]> = [[el, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [node, outer] = next;
    const isContainer =
      node.name === "tbl" || node.name === "txbxContent" || Option.isSome(blockControl(node));
    const level = isContainer ? outer + 1 : outer;
    deepest = Math.max(deepest, level);
    for (const child of node.children) stack.push([child, level]);
  }
  return deepest;
};

/** The current block depth and the limit, threaded through nested tables. */
interface Depth {
  readonly level: number;
  readonly max: number;
}

/** A table's rows, including those wrapped in row-level content controls. */
const tableRows = (tbl: XmlElement): XmlElement[] =>
  tbl.children.flatMap((child) =>
    child.name === "tr"
      ? [child]
      : child.name === "sdt"
        ? tableRows(findChild(child, "sdtContent") ?? child)
        : [],
  );

/** A row's cells, including those wrapped in cell-level content controls. */
const rowCells = (tr: XmlElement): XmlElement[] =>
  tr.children.flatMap((child) =>
    child.name === "tc"
      ? [child]
      : child.name === "sdt"
        ? rowCells(findChild(child, "sdtContent") ?? child)
        : [],
  );

/** A span as a cell has it: none for 1. */
const span = (cells: number): Option.Option<number> =>
  cells > 1 ? Option.some(cells) : Option.none();

/** A table's caption: its caption paragraph's text, or else the title it gives assistive technology. */
const captionOf = (
  tbl: XmlElement,
  paragraph: Option.Option<XmlElement>,
  ctx: Ctx,
): Table["caption"] =>
  Option.orElse(
    Option.map(paragraph, (xmlElement) => paragraphInlines(xmlElement, ctx, keptBookmark(ctx))),
    () =>
      propAttr(tbl, "tblPr", "tblCaption").pipe(
        Option.filter((title) => title.trim() !== ""),
        Option.map((title) => [str(title)]),
      ),
  );

const tableToBlock = (
  tbl: XmlElement,
  caption: Option.Option<XmlElement>,
  ctx: Ctx,
  depth: Depth,
): Table => {
  if (depth.level > depth.max) throw new NestingLimit();
  const inner: Depth = { level: depth.level + 1, max: depth.max };
  const markup = tableRows(tbl).map((tr) => ({ tr, cells: rowCells(tr) }));
  const grid = gridRows(markup);
  const headed = headRows(markup);
  const colSpecs = columnsOf(tbl, grid.slice(0, headed), grid.slice(headed), ctx.textWidth);
  const columns = grid.reduce(
    (most, row) =>
      Math.max(most, ...row.slice(-1).map((gridCell) => gridCell.column + gridCell.colSpan)),
    0,
  );
  const lookAt = tableLooks(tbl, ctx.tableStyles.of(tbl), grid.length, columns);
  const rows: TableRow[] = [];
  // loops rather than `map`s, to spend fewer stack frames per nesting level
  for (const placed of grid) {
    const cells: TableCell[] = [];
    for (const cell of placed) {
      const { tc, column, colSpan, rowSpan } = cell;
      const look = lookAt(rows.length, cell);
      cells.push(
        new TableCell({
          attr: Option.flatMap(tc, (el) => ctx.cellStyles.of(el, look)),
          align: ownAlign(Option.flatMap(tc, alignOf), Option.fromUndefinedOr(colSpecs[column])),
          rowSpan: span(rowSpan),
          colSpan: span(colSpan),
          content: Option.isSome(tc) ? bodyToBlocks(tc.value, ctx, inner) : [],
        }),
      );
    }
    rows.push(new TableRow({ cells }));
  }
  return new Table({
    caption: captionOf(tbl, caption, ctx),
    colSpecs,
    head: rows.slice(0, headed),
    body: rows.slice(headed),
    foot: [],
  });
};

/** The elements around blocks that are read as if they were not there: tracked insertions and moves, custom XML. */
const BLOCK_WRAPPERS: ReadonlyArray<string> = ["ins", "moveTo", "customXml"];

/** The elements whose blocks are a cell's, a note's or a text box's, which Word ends with a paragraph. */
const ENDS_WITH_PARAGRAPH: ReadonlyArray<string> = ["tc", "footnote", "endnote", "txbxContent"];

/** The empty paragraph a cell, note or text box that ends with a table, or a control of the writer's, must have after it: no content of its own. */
const closingParagraph = (parent: XmlElement): Option.Option<XmlElement> => {
  const last = parent.children.at(-1);
  return ENDS_WITH_PARAGRAPH.includes(parent.name) &&
    last?.name === "p" &&
    !last.children.some(isParagraphContent) &&
    !hasLine(last) &&
    parent.children.slice(-2, -1).some((el) => el.name === "tbl" || Option.isSome(blockControl(el)))
    ? Option.some(last)
    : Option.none();
};

/** Whether a paragraph has a line of its own above or under it, and is not in a box. */
const hasLine = (el: XmlElement): boolean => {
  const pPr = findChild(el, "pPr");
  const borders = pPr === undefined ? undefined : findChild(pPr, "pBdr");
  const sides = (borders?.children ?? [])
    .filter((border) => !["none", "nil"].includes(getAttr(border, "val") ?? "none"))
    .map(({ name }) => name);
  return (
    (sides.includes("top") || sides.includes("bottom")) &&
    !["left", "right", "start", "end"].some((side) => sides.includes(side))
  );
};

/** The horizontal lines a paragraph is made of: as Word and Pandoc insert one, a shape that says it is a rule. */
const ruleShapes = (el: XmlElement): ReadonlyArray<XmlElement> => {
  const inside = elementsOf(el);
  const shapes = inside.filter(
    (pict) =>
      pict.name === "pict" &&
      pict.children.some((shape) => ["t", "true"].includes(getAttr(shape, "hr") ?? "")),
  );
  return inside.some(({ name, text }) => name === "t" && text.trim() !== "") ? [] : shapes;
};

/** Whether a paragraph is a rule: a line, and no text. */
const isRule = (el: XmlElement): boolean =>
  el.children.some(isParagraphContent)
    ? Array.isReadonlyArrayNonEmpty(ruleShapes(el))
    : hasLine(el);

/** Whether an element is a paragraph that says nothing, and is in no style or list. */
const isBlank = (el: XmlElement): boolean =>
  el.name === "p" &&
  !hasLine(el) &&
  !el.children.some(isParagraphContent) &&
  paragraphStyle(el) === "" &&
  Option.isNone(ownNumbering(el));

/** Whether a paragraph is the one that keeps two tables apart, which Word would join: the first, where there are only blank ones between them. */
const isSeparator = (
  xmlElement: XmlElement,
  index: number,
  siblings: ReadonlyArray<XmlElement>,
): boolean => {
  if (siblings[index - 1]?.name !== "tbl" || !isBlank(xmlElement)) return false;
  return siblings.find((el, at) => at > index && !isBlank(el))?.name === "tbl";
};

/** The first paragraph of a note that holds the note's number and nothing else, before other content. */
const markParagraph = (parent: XmlElement): Option.Option<XmlElement> => {
  const [first, next] = parent.children;
  return (parent.name === "footnote" || parent.name === "endnote") &&
    first?.name === "p" &&
    next !== undefined &&
    elementsOf(first).some(isNoteMark) &&
    !elementsOf(first).some((el) => el.name !== "r" && isParagraphContent(el)) &&
    !elementsOf(first).some(
      (el) => DRAWING_ELEMENTS.includes(el.name) || (el.name === "t" && el.text.trim() !== ""),
    )
    ? Option.some(first)
    : Option.none();
};

/** A table's left indent (`w:tblPr/w:tblInd`), if it sets one. */
const tableIndent = (tbl: XmlElement): Option.Option<number> =>
  Option.flatMap(Option.fromUndefinedOr(findChild(tbl, "tblPr")), (tblPr) =>
    childInt(tblPr, "tblInd", "w"),
  );

/** The fields that number captions, by what Word and LibreOffice call each kind in English. */
const CAPTION_FIELDS = {
  table: /^\s*SEQ\s+Table\b/i,
  image: /^\s*SEQ\s+(?:Figure|Illustration)\b/i,
};

/** Whether a paragraph is numbered as a caption of a `kind`, and is no heading or list item, nor holds a picture. */
const isNumberedCaption = (
  xmlElement: XmlElement,
  kind: keyof typeof CAPTION_FIELDS,
  ctx: Ctx,
): boolean =>
  fieldsOf(xmlElement).some((instr) => CAPTION_FIELDS[kind].test(instr)) &&
  Option.isNone(headingLevel(xmlElement, ctx)) &&
  Option.isNone(listInfo(xmlElement, ctx)) &&
  !elementsOf(xmlElement).some((el) => DRAWING_ELEMENTS.includes(el.name));

/** Whether a paragraph is in a caption's style, or numbered as one, and says something. */
const isCaption = (xmlElement: XmlElement, ctx: Ctx, kind: keyof typeof CAPTION_FIELDS): boolean =>
  (HashSet.has(kind === "table" ? ctx.captions : ctx.figureCaptions, paragraphStyle(xmlElement)) ||
    isNumberedCaption(xmlElement, kind, ctx)) &&
  elementsOf(xmlElement).some((el) => el.name === "t" && el.text.trim() !== "");

/**
 * Convert an element's `w:p`/`w:tbl` children (and those of block-level
 * content controls) into blocks, grouping list items into lists nested by
 * `w:ilvl`, and the paragraphs of a quote or of code (not the quote that is
 * read, when `isQuoted`). The blocks of a text box or diagram go after the paragraph it is anchored to.
 */
const bodyToBlocks = (parent: XmlElement, outer: Ctx, depth: Depth, isQuoted = false): Block[] => {
  const anchored = new Set<XmlElement>();
  const ctx: Ctx = { ...outer, anchored };
  const lists = new ListStack();
  const structural = [markParagraph(parent), closingParagraph(parent)].flatMap(Option.toArray);
  const isLeftOut = (xmlElement: XmlElement, index: number, siblings: ReadonlyArray<XmlElement>) =>
    structural.includes(xmlElement) || isSeparator(xmlElement, index, siblings);

  /** `blocks`, then those of the text boxes and diagrams met reading them; a paragraph that says nothing but holds one is dropped. */
  const withAnchored = (blocks: Block[]): Block[] => {
    if (anchored.size === 0) return blocks;
    const met = globalThis.Array.from(anchored);
    anchored.clear();
    const inner: Depth = { level: depth.level + 1, max: depth.max };
    return [
      ...blocks.filter(
        (block) =>
          !Predicate.isTagged(block, "Para") || Array.isReadonlyArrayNonEmpty(block.content),
      ),
      ...met.flatMap((el) => {
        const diagram = ctx.drawings.diagrams.get(el);
        return diagram === undefined ? bodyToBlocks(el, ctx, inner) : [diagram.list];
      }),
    ];
  };

  /** A numbered paragraph: a new item, in a new list when its `numId` or kind changes at its level. */
  const listParagraph = (
    xmlElement: XmlElement,
    { numId, ilvl, depth: deeper }: ListItem,
  ): void => {
    // a paragraph or table indented to the level continues the item
    const indent = Option.some(ctx.numbering.indent(numId, ilvl));
    lists.item(
      {
        kind: ctx.numbering.kind(numId, ilvl),
        level: ilvl + deeper,
        key: numId,
        restart: false,
        start: ctx.numbering.next(numId, ilvl),
        indent,
        numberStyle: ctx.numbering.numberStyle(numId, ilvl),
        numberDelim: ctx.numbering.numberDelim(numId, ilvl),
      },
      listItemBlock(xmlElement, ctx),
    );
    if (anchored.size > 0) lists.place(indent, () => withAnchored([]));
  };

  const paragraph = (xmlElement: XmlElement): void => {
    const li = listInfo(xmlElement, ctx);
    if (Option.isSome(li)) {
      listParagraph(xmlElement, li.value);
      return;
    }
    // a numbered heading counts, as the levels under it start over at it
    if (Option.isNone(ownNumbering(xmlElement)))
      Option.map(styleListInfo(xmlElement, ctx), ({ numId, ilvl }) =>
        ctx.numbering.next(numId, ilvl),
      );
    lists.place(leftIndent(xmlElement), () => withAnchored(paragraphToBlocks(xmlElement, ctx)));
  };

  /** The paragraphs of a quote, or of code, that start with the one at `index`. */
  const sameRole = (
    siblings: ReadonlyArray<XmlElement>,
    index: number,
    role: "quote" | "code",
    taken: ReadonlySet<XmlElement>,
  ): ReadonlyArray<XmlElement> => {
    const indent = leftIndent(siblings[index]!);
    let end = index + 1;
    for (let next = siblings[end]; next !== undefined; next = siblings[++end]) {
      const isSame =
        !taken.has(next) &&
        Option.contains(paragraphRole(next, ctx), role) &&
        Equal.equals(leftIndent(next), indent);
      if (!isSame) break;
    }
    return siblings.slice(index, end);
  };

  /** What a control of the writer's holds, in the list item it is indented to. */
  const control = ({ kind, indent, content }: BlockControl): void => {
    const inner: Depth = { level: depth.level + 1, max: depth.max };
    lists.place(
      Option.liftPredicate(indent, (left) => left > 0),
      () =>
        kind === "code"
          ? codeBlocks(findChildren(content, "p"), ctx)
          : [new BlockQuote({ content: bodyToBlocks(content, ctx, inner, true) })],
    );
  };

  /** A paragraph of pictures and its caption; if no picture can be read, the two as they come. */
  const captioned = (
    pictures: XmlElement,
    caption: XmlElement,
    siblings: ReadonlyArray<XmlElement>,
  ): void =>
    lists.place(leftIndent(pictures), () =>
      Option.match(figureOf(pictures, caption, ctx), {
        onSome: withAnchored,
        onNone: () => {
          // met again below, each with its own paragraph
          anchored.clear();
          return siblings
            .filter((xmlElement) => xmlElement === pictures || xmlElement === caption)
            .flatMap((xmlElement) => withAnchored(paragraphToBlocks(xmlElement, ctx)));
        },
      }),
    );

  /** Paragraphs that together are a quote, or code. */
  const styled = (paragraphs: ReadonlyArray<XmlElement>, role: "quote" | "code"): void =>
    lists.place(Option.flatMap(Array.head(paragraphs), leftIndent), () =>
      role === "code"
        ? codeBlocks(paragraphs, ctx)
        : [
            new BlockQuote({
              content: paragraphs.flatMap((xmlElement) =>
                withAnchored(paragraphToBlocks(xmlElement, ctx)),
              ),
            }),
          ],
    );

  /** A paragraph on its own: a rule, or text. */
  const single = (xmlElement: XmlElement): void => {
    if (!isRule(xmlElement) || Option.isSome(listInfo(xmlElement, ctx))) paragraph(xmlElement);
    else {
      ruleShapes(xmlElement).forEach((shape) => ctx.drawings.read.add(shape));
      lists.place(leftIndent(xmlElement), () => [new HorizontalRule()]);
    }
  };

  /** What holds blocks without being one: a content control, tracked changes. */
  const wrapper = (el: XmlElement): void => {
    const own = blockControl(el);
    if (Option.isSome(own)) control(own.value);
    else if (el.name === "sdt") {
      const sdtContent = findChild(el, "sdtContent");
      if (sdtContent !== undefined) visit(sdtContent);
    } else if (BLOCK_WRAPPERS.includes(el.name)) visit(el);
  };

  const visit = (el: XmlElement): void => {
    const captions = tableCaptions(el.children, (xmlElement) =>
      isCaption(xmlElement, ctx, "table"),
    );
    const figures = figureCaptions(
      el.children,
      new Set(captions.values()),
      // an item's or a heading's picture stays in it
      (xmlElement) =>
        Option.isNone(listInfo(xmlElement, ctx)) && Option.isNone(headingLevel(xmlElement, ctx)),
      (xmlElement) => isCaption(xmlElement, ctx, "image"),
    );
    const taken = new Set([...captions.values(), ...figures.values(), ...figures.keys()]);
    for (const [index, child] of el.children.entries()) {
      const caption = figures.get(child);
      if (caption !== undefined) captioned(child, caption, el.children);
      if (taken.has(child) || isLeftOut(child, index, el.children)) continue;
      const role = Option.filter(paragraphRole(child, ctx), (kind) => kind === "code" || !isQuoted);
      if (Option.isSome(role)) {
        const paragraphs = sameRole(el.children, index, role.value, taken);
        paragraphs.forEach((sibling) => taken.add(sibling));
        styled(paragraphs, role.value);
      } else if (child.name === "p") single(child);
      else if (MATH_ELEMENTS.includes(child.name))
        lists.place(Option.none(), () => [new Para({ content: mathOf(child) })]);
      else if (child.name === "tbl")
        lists.place(tableIndent(child), () =>
          withAnchored([
            tableToBlock(child, Option.fromUndefinedOr(captions.get(child)), ctx, depth),
          ]),
        );
      else wrapper(child);
    }
  };
  visit(parent);
  return lists.closeAll();
};

/** What the reader leaves out, by the element that holds or refers to it (a `Map`: every element is looked up). */
const SKIPPED_CONTENT = new Map([
  ["commentReference", "comments"],
  ["headerReference", "headers"],
  ["footerReference", "footers"],
  ["drawing", "pictures and drawings"],
  ["pict", "pictures and drawings"],
  // a drawing, with a fallback for older versions of Word
  ["AlternateContent", "pictures and drawings"],
  ["object", "embedded objects"],
  ["ruby", "phonetic guides"],
  ["sym", "symbols"],
  ["altChunk", "imported files"],
]);

/** The kind of each thing in `body` the reader leaves out, in document order; deleted text is not looked into, nor a drawing that was read, but for the content of its text boxes and diagrams. */
const skippedKinds = (body: XmlElement, drawings: DocumentDrawings): ReadonlyArray<string> => {
  const out: Array<string> = [];
  const stack: Array<XmlElement> = [body];
  for (let el = stack.pop(); el !== undefined; el = stack.pop()) {
    if (el.name === "del" || el.name === "moveFrom") continue;
    const kind = SKIPPED_CONTENT.get(el.name);
    // an embedded object is left out though its picture is read
    const isRead = drawings.read.has(el) || (el.name === "sym" && Option.isSome(symbolOf(el)));
    if (kind !== undefined && (!isRead || el.name === "object")) out.push(kind);
    const inside = kind === undefined ? el.children : (drawings.anchored.get(el) ?? []);
    for (let index = inside.length - 1; index >= 0; index--) stack.push(inside[index]!);
  }
  return out;
};

/** The report of `count` headings below the deepest level the schema has. */
const headingsRaised = (count: number): ReadonlyArray<Diagnostic> =>
  count === 0
    ? []
    : [
        {
          format: "docx",
          stage: "read",
          code: "docx.headingLevel",
          severity: "converted",
          path: [],
          detail: `${count} heading(s) of levels 7 to 9 read as level ${MAX_HEADING}`,
        },
      ];

/** Create a DOCX Reader. */
export const makeDocxReader = (given: DocxReaderOptions = {}): Reader<DocxFeature> => {
  const options = checked(DocxReaderOptions, given);
  const maxDepth = settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH);
  const read = (input: Content): Effect.Effect<Doc<DocxFeature>, DocumentParseError> =>
    Effect.try({
      try: () => {
        const pkg = new OpcReader(
          contentToBytes(input),
          settingOr(options.limits, {}),
          optionOf(options.password),
        );
        const docPath = pkg.rootTarget("/officeDocument", "word/document.xml");
        pkg.expectMainPart(docPath, "docx", MAIN_CONTENT_TYPES);
        const root = requiredXml(pkg, docPath, "document");
        const docRels = pkg.rels(docPath);
        const notes = new DocumentNotes(pkg, docRels);
        const numbering = new Numbering(
          Option.flatMap(
            Array.findLast(docRels, (docRel) => docRel.type.endsWith("/numbering")),
            (relationship) => pkg.xml(relationship.target),
          ),
        );

        const body = findChild(root, "body");
        const roots = [...Option.toArray(Option.fromUndefinedOr(body)), ...notes.all];
        if (roots.some((el) => containerNesting(el) > maxDepth)) throw new NestingLimit();
        const top: Depth = { level: 1, max: maxDepth };
        const noNote = (kind: NoteKind) => {
          notes.missing.push(`${kind}s`);
          return Option.none<Note>();
        };
        const drawings = new DocumentDrawings(pkg);
        const styles = Option.flatMap(
          Array.findLast(docRels, (docRel) => docRel.type.endsWith("/styles")),
          (relationship) => pkg.xml(relationship.target),
        );
        const ctx: Ctx = {
          rels: targetsOf(docRels),
          note: (kind, id) =>
            Option.map(
              notes.take(kind, id),
              ({ el, rels }) =>
                // a note has none of its own
                new Note({ content: bodyToBlocks(el, { ...ctx, rels, note: noNote }, top) }),
            ),
          noNote,
          numbering,
          paragraphStyles: new ParagraphStyles(styles),
          deepHeadings: new Set(),
          anchors: roots
            .map(linkAnchors)
            .reduce<HashSet.HashSet<string>>(HashSet.union, HashSet.empty()),
          captions: captionStyles(styles, "table"),
          figureCaptions: captionStyles(styles, "image"),
          drawings,
          anchored: new Set(),
          textStyles: new TextStyles(styles),
          hidden: new Set(),
          tableStyles: new TableStyles(styles),
          cellStyles: new CellStyles(),
          textWidth: body === undefined ? TEXT_WIDTH : textWidthOf(body),
        };
        const blocks = body === undefined ? [] : bodyToBlocks(body, ctx, top);
        const { meta, diagnostics } = readPackageMeta(pkg, "docx");
        const skipped = skippedContent("docx", [
          ...notes.missing,
          ...[...Option.toArray(Option.fromUndefinedOr(body)), ...notes.read].flatMap((el) =>
            skippedKinds(el, drawings),
          ),
          ...globalThis.Array.from(ctx.hidden, () => "pieces of hidden text"),
          ...globalThis.Array.from(drawings.diagrams.values()).flatMap(({ missing }) => missing),
        ]);
        return {
          doc: trustAs<DocxFeature>(document(blocks, meta, drawings.resources)),
          diagnostics: [
            ...skipped,
            ...diagramsRead("docx", drawings.diagrams.size),
            ...headingsRaised(ctx.deepHeadings.size),
            ...notes.diagnostics,
            ...diagnostics,
          ],
        };
      },
      catch: (cause) =>
        cause instanceof NestingLimit
          ? new DocumentParseError({
              format: "docx",
              code: Option.some("LimitExceeded"),
              reason: `Document nests more than ${maxDepth} levels deep (maxDepth)`,
            })
          : ooxmlParseError("docx", cause),
    }).pipe(
      Effect.tap(({ diagnostics }) => logDiagnostics(diagnostics)),
      Effect.flatMap(({ doc }) => limitNestingDepth("docx", doc, maxDepth)),
    );
  return makeReader({ format: "docx", profile: Docx, read, readStream: Option.none() });
};

/**
 * The DOCX sniffer, for `detect`: a zip whose main part (found as
 * the reader finds it) is declared a WordprocessingML main part, which is what
 * the reader requires.
 */
export const sniffDocx: Sniffer = (content) =>
  sniffOpc(content, {
    name: "WordprocessingML",
    fallback: "word/document.xml",
    contentTypes: MAIN_CONTENT_TYPES,
  });

/** A DOCX reader, as a service: a program that depends on it can have one provided. */
export class DocxReader extends Context.Service<DocxReader, Reader<DocxFeature>>()(
  "@thomasfosterau/effect-document/DocxReader",
) {
  /** The DOCX reader with its default options. */
  static readonly layer = Layer.sync(DocxReader, () => makeDocxReader());

  /** A DOCX reader with `options`. */
  static readonly layerWith = (options: DocxReaderOptions): Layer.Layer<DocxReader> =>
    Layer.sync(DocxReader, () => makeDocxReader(options));
}
