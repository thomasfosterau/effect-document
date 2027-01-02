import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
/**
 * The PDF Writer: a PDF-profile document -> .pdf bytes.
 *
 * A small typesetter lays the blocks out top to bottom on fixed-size pages:
 * paragraphs are word-wrapped using the standard fonts' metrics, headings are
 * set larger and bold, lists are indented under bullets or numbers (nested
 * lists indent further), code is set in Courier with its line breaks kept,
 * block quotes are indented, rules are drawn, and a table's rows are set in
 * columns with lines around their cells. Bold/italic runs switch to
 * the matching Helvetica face, inline code to Courier; underline and
 * strikeout are drawn as lines; links get a URI link annotation. A picture is set
 * in its line as one large character.
 *
 * Text uses the standard 14 fonts with WinAnsiEncoding unless the `fonts`
 * option supplies font files, which are embedded with the glyphs used; a
 * character no font has is written as `?`. The document's `title`/`author`/`subject`/`keywords`
 * metadata go into the document information dictionary.
 */

import * as Schema from "effect/Schema";
import { describeCause } from "./describe.ts";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import {
  type Block,
  type Inline,
  inlinesToText,
  type Meta,
  type BulletList,
  type CodeBlock,
  type OrderedList,
  type Resources,
} from "../schema/index.ts";
import {
  type BlockOf,
  type Diagnostic,
  type Doc,
  type InlineOf,
  isNodeIn,
} from "../profile/index.ts";
import {
  bytes,
  type Content,
  logDiagnostics,
  makeWriter,
  DocumentWriteError,
  type Writer,
} from "../io/index.ts";
import {
  type PdfDictEntries,
  type PdfObject,
  type PdfRef,
  type PdfString,
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfName,
  pdfStream,
  pdfTextString,
} from "./cos/objects.ts";
import { PdfBuilder, fileId, flateStream } from "./cos/serialize.ts";
import { FontSet, type FontStyle, PdfFonts, num } from "./fonts/set.ts";
import { PictureSet, type SetPicture } from "./pictureSet.ts";
import { hasCjk, mayBreakBetween } from "./text/cjk.ts";
import type { Script } from "./text/scripts.ts";
import {
  type Extent,
  layoutTable,
  type Position,
  type TableContent,
  tableExtent,
  type TableSheet,
} from "./tables.ts";
import { metadataDiagnostics, metaText } from "../io/metaDates.ts";
import { writePdfDate } from "./dates.ts";
import { Pdf, type PdfFeature } from "./profile.ts";
import {
  checked,
  limitSetting,
  optionOf,
  sizeSetting,
  setting,
  settingOr,
} from "../io/settings.ts";

/** Page sizes in points. */
export const PAGE_SIZES = {
  a4: [595.28, 841.89],
  letter: [612, 792],
  legal: [612, 1008],
  a5: [419.53, 595.28],
} as const;

/** A page's width or height. */
const Side = Schema.Finite.check(Schema.isGreaterThan(0));

/** Options for the PDF writer. */
export const PdfWriterOptions = Schema.Struct({
  /** Page size: a named size or `[width, height]` in points (default `a4`). */
  pageSize: setting(
    Schema.Union([Schema.Literals(["a4", "letter", "legal", "a5"]), Schema.Tuple([Side, Side])]),
  ),
  /** Page margin in points (default 72, one inch). */
  margin: limitSetting,
  /** Body font size in points (default 11). */
  fontSize: sizeSetting,
  /** Flate-compress page content (default true). */
  compress: setting(Schema.Boolean),
  /**
   * Font files to set the text in and embed, for characters the standard
   * fonts lack (they hold only WinAnsiEncoding's: Western European Latin).
   * None by default.
   */
  fonts: setting(PdfFonts),
});
export type PdfWriterOptions = typeof PdfWriterOptions.Type;

// ============================================================================
// Styles
// ============================================================================

interface Style extends FontStyle {
  readonly underline: boolean;
  readonly strike: boolean;
  readonly script: Option.Option<Script>;
  readonly url: Option.Option<string>;
  /** The picture that the text, one {@link PICTURE}, stands for. */
  readonly picture: Option.Option<SetPicture>;
  /** The id of the place that the text, which is empty, stands for: links lead there. */
  readonly anchor: Option.Option<string>;
}

/** The character that stands for a picture among the text. */
const PICTURE = "\ufffc";

const PLAIN: Style = {
  bold: false,
  italic: false,
  mono: false,
  underline: false,
  strike: false,
  script: Option.none(),
  url: Option.none(),
  picture: Option.none(),
  anchor: Option.none(),
};

// ============================================================================
// Inline flattening and line breaking
// ============================================================================

interface Piece {
  readonly text: string;
  readonly style: Style;
}

/** Marks a hard line break among styled text pieces. */
const HARD_BREAK: unique symbol = Symbol("hardBreak");

/** Styled text pieces and the hard line breaks between them. */
type Pieces = Array<Piece | typeof HARD_BREAK>;

/** What styled text is flattened with: the style around it, and the document's pictures. */
interface Flattening {
  readonly style: Style;
  readonly pictures: PictureSet;
}

/** Flatten inlines into styled text pieces. */
const flatten = (inlines: ReadonlyArray<Inline>, around: Flattening, out: Pieces = []): Pieces => {
  // inlines outside the PDF profile (narrowing removes them first) are dropped
  for (const inline of inlines) if (isNodeIn(Pdf, inline)) flattenInline(inline, around, out);
  return out;
};

/**
 * Flatten one inline of the PDF profile. The table is exhaustive over the
 * profile's inlines, so a feature added to it without a rendering here is a
 * compile error.
 */
const flattenInline = (
  inlineOf: InlineOf<PdfFeature>,
  { style, pictures }: Flattening,
  out: Pieces,
): void => {
  const within = (content: ReadonlyArray<Inline>, more: Partial<Style>): void =>
    void flatten(content, { style: { ...style, ...more }, pictures }, out);
  Match.valueTags(inlineOf, {
    Str: (str) => void out.push({ text: str.text, style }),
    Space: () => void out.push({ text: " ", style }),
    SoftBreak: () => void out.push({ text: " ", style }),
    LineBreak: () => void out.push(HARD_BREAK),
    Emph: (emph) => within(emph.content, { italic: true }),
    Strong: (strong) => within(strong.content, { bold: true }),
    Underline: (underline) => within(underline.content, { underline: true }),
    Strikeout: (strikeout) => within(strikeout.content, { strike: true }),
    Superscript: (raised) => within(raised.content, { script: Option.some("Superscript") }),
    Subscript: (lowered) => within(lowered.content, { script: Option.some("Subscript") }),
    Code: (code) => void out.push({ text: code.text, style: { ...style, mono: true } }),
    Link: (link) => within(link.content, { url: Option.some(link.target.url) }),
    Span: ({ attr, content }) => {
      const anchor = Option.flatMap(attr, ({ id }) => id);
      if (Option.isSome(anchor)) out.push({ text: "", style: { ...style, anchor } });
      within(content, {});
    },
    Image: (image) => {
      const picture = pictures.get(image);
      if (Option.isNone(picture)) within(image.alt, {});
      else out.push({ text: PICTURE, style: { ...style, picture } });
    },
  });
};

/** How large a superscript and a subscript are, and how far above the line, in the size of the text around them. */
const SCRIPT_SIZE = 0.65;
const SCRIPT_SHIFT = { Superscript: 0.35, Subscript: -0.15 } as const;

/** The size of text in a style, among text of `size`. */
const sizeIn = ({ script }: Style, size: number): number =>
  Option.isSome(script) ? size * SCRIPT_SIZE : size;

/** How wide text, or the picture it stands for, is. */
const widthOf = (fonts: FontSet, text: string, style: Style, size: number): number =>
  Option.match(style.picture, {
    onNone: () => (fonts.widthOf(text, style) * sizeIn(style, size)) / 1000,
    onSome: ({ width }) => width,
  });

/** A positioned run of text on a line. */
interface Segment {
  readonly text: string;
  readonly style: Style;
  readonly x: number;
  readonly width: number;
}

interface LaidLine {
  readonly segments: ReadonlyArray<Segment>;
  readonly width: number;
}

/** A word, or the part of one up to where a line may break, or spaces; in one style. */
interface Token {
  readonly text: string;
  readonly style: Style;
  readonly space: boolean;
  /** Whether a line may end before it, though no space comes there. */
  readonly breakBefore: boolean;
}

/** Split a word where a line may be broken inside it: between Chinese or Japanese characters. */
const breakable = (word: string): ReadonlyArray<string> => {
  const parts: string[] = [];
  let part = "";
  let before = "";
  for (const ch of word) {
    if (before !== "" && mayBreakBetween(before, ch)) {
      parts.push(part);
      part = "";
    }
    part += ch;
    before = ch;
  }
  parts.push(part);
  return parts;
};

/** Whether a line may end between two words that no space parts: before and after a picture, and in CJK text. */
const mayBreak = (before: string, after: string): boolean =>
  before === PICTURE || after === PICTURE || mayBreakBetween(before, after);

/** The tokens of one piece, after the word `before`, if no space comes between. */
const tokensOf = (
  { text, style }: { readonly text: string; readonly style: Style },
  before: string,
): ReadonlyArray<Token> => {
  // a place that a link leads to takes no room
  if (Option.isSome(style.anchor)) return [{ text, style, space: false, breakBefore: false }];
  const tokens: Token[] = [];
  let last = before;
  for (const part of text.replace(/[\r\n\t]+/g, " ").split(/( +)/)) {
    if (part === "") continue;
    const space = part.startsWith(" ");
    if (space || (last === "" && !hasCjk(part)))
      tokens.push({ text: part, style, space, breakBefore: false });
    else
      breakable(part).forEach((word, index) => {
        const breakBefore = index > 0 || (last !== "" && mayBreak(last, word));
        tokens.push({ text: word, style, space, breakBefore });
      });
    last = space ? "" : part;
  }
  return tokens;
};

const tokenize = (pieces: Readonly<Pieces>): ReadonlyArray<Token | typeof HARD_BREAK> => {
  const tokens: Array<Token | typeof HARD_BREAK> = [];
  let before = "";
  for (const piece of pieces) {
    if (piece === HARD_BREAK) {
      tokens.push(HARD_BREAK);
      before = "";
      continue;
    }
    for (const token of tokensOf(piece, before)) {
      tokens.push(token);
      if (token.space) before = "";
      else if (token.text !== "") before = token.text;
    }
  }
  return tokens;
};

/** How much of `text` (in UTF-16 units) is no wider than `room`: whole characters, at least one. */
const fitting = (
  fonts: FontSet,
  text: string,
  style: Style,
  size: number,
  room: number,
): readonly [end: number, fits: boolean] => {
  let width = 0;
  let end = 0;
  for (const ch of text) {
    width += widthOf(fonts, ch, style, size);
    const fits = width <= room;
    if (!fits && end > 0) return [end, true];
    end += ch.length;
    if (!fits) return [end, false];
  }
  return [end, true];
};

/** A word, or a picture made no wider than a line. */
const fitted = (token: Token, maxWidth: number): Token =>
  Option.match(token.style.picture, {
    onNone: () => token,
    onSome: (picture) =>
      picture.width <= maxWidth
        ? token
        : {
            ...token,
            style: {
              ...token.style,
              picture: Option.some({
                ...picture,
                width: maxWidth,
                height: (picture.height * maxWidth) / picture.width,
              }),
            },
          },
  });

/** Break styled pieces into lines no wider than `maxWidth`. */
const breakLines = (
  fonts: FontSet,
  pieces: Readonly<Pieces>,
  size: number,
  maxWidth: number,
): LaidLine[] => {
  const measure = (text: string, style: Style): number => widthOf(fonts, text, style, size);
  const toks = tokenize(pieces).map((tok) => (tok === HARD_BREAK ? tok : fitted(tok, maxWidth)));

  const lines: LaidLine[] = [];
  let segs: Segment[] = [];
  let xValue = 0;
  const push = (text: string, style: Style): void => {
    const width = measure(text, style);
    const last = segs[segs.length - 1];
    if (last !== undefined && last.style === style)
      segs[segs.length - 1] = { ...last, text: last.text + text, width: last.width + width };
    else segs.push({ text, style, x: xValue, width });
    xValue += width;
  };
  const flush = (): void => {
    // trailing spaces don't count
    let last = segs.at(-1);
    while (last !== undefined && last.text.trim() === "" && Option.isNone(last.style.anchor)) {
      xValue -= last.width;
      segs.pop();
      last = segs.at(-1);
    }
    if (last !== undefined && /\s$/.test(last.text)) {
      const text = last.text.replace(/\s+$/, "");
      const width = measure(text, last.style);
      xValue -= last.width - width;
      segs[segs.length - 1] = { ...last, text, width };
    }
    lines.push({ segments: segs, width: xValue });
    segs = [];
    xValue = 0;
  };

  for (let index = 0; index < toks.length; index++) {
    const tok = toks[index];
    if (tok === undefined) continue;
    if (tok === HARD_BREAK) {
      flush();
      continue;
    }
    if (tok.space) {
      if (Array.isReadonlyArrayNonEmpty(segs)) push(" ", tok.style);
      continue;
    }
    // a word together with any directly attached words in other styles
    let wordWidth = 0;
    let innerIndex = index;
    const word: Token[] = [];
    for (
      let next = toks[innerIndex];
      next !== undefined &&
      next !== HARD_BREAK &&
      !next.space &&
      (innerIndex === index || !next.breakBefore);
    ) {
      word.push(next);
      wordWidth += measure(next.text, next.style);
      next = toks[++innerIndex];
    }
    if (xValue + wordWidth > maxWidth && segs.some((seg) => seg.text.trim() !== "")) flush();
    const fitsWhole = xValue + wordWidth <= maxWidth;
    for (const token of word) {
      if (fitsWhole) {
        push(token.text, token.style);
        continue;
      }
      // a word longer than the line is broken by characters
      let rest = token.text;
      for (;;) {
        const [end, fits] = fitting(fonts, rest, token.style, size, maxWidth - xValue);
        // not even one character is left room for on a line that has some
        if (!fits && xValue > 0) {
          flush();
          continue;
        }
        if (end === rest.length) break;
        push(rest.slice(0, end), token.style);
        flush();
        rest = rest.slice(end);
      }
      push(rest, token.style);
    }
    index = innerIndex - 1;
  }
  if (Array.isReadonlyArrayNonEmpty(segs) || Array.isReadonlyArrayEmpty(lines)) flush();
  return lines;
};

// ============================================================================
// Pages
// ============================================================================

// ============================================================================
// Structure (tagged PDF)
// ============================================================================

/**
 * A structure element being built: its standard structure type (`P`, `H2`,
 * `L`, …), its attributes (`/A`) and its kids in reading order. The writer
 * tags its output so a reader can take the structure from the tags
 * rather than infer it from the layout.
 */
interface StructNode {
  /** The element's number, in the order elements were opened (the root is 0). */
  readonly id: number;
  readonly type: string;
  readonly attributes: Option.Option<PdfObject>;
  /** What a picture shows, in words; empty for none. */
  readonly alt: string;
  readonly kids: Array<StructKid>;
}

/** A structure element's kid: another element, a marked-content sequence on a page, or a link annotation. */
type StructKid =
  | { readonly _tag: "Node"; readonly node: StructNode }
  | { readonly _tag: "Content"; readonly page: number; readonly mcid: number }
  | { readonly _tag: "Annot"; readonly page: number; readonly link: number };

interface PageLink {
  readonly rect: readonly [number, number, number, number];
  readonly url: string;
  /** The `Link` structure element the annotation belongs to. */
  readonly owner: StructNode;
}

interface PageOut {
  /** The page's index, which is also its `/StructParents` key. */
  readonly index: number;
  readonly ops: string[];
  readonly links: Array<PageLink>;
  /** The structure element each marked-content id on the page belongs to, by id. */
  readonly mcids: Array<StructNode>;
}

/** How high above its top a line's baseline is, in text of a size. */
const baselineOf = (size: number, lineHeight: number): number =>
  size * 0.75 + (lineHeight - size) / 2;

/** How high a line is: as its text, or as the tallest of its pictures with what text has under its baseline. */
const heightOfLine = ({ segments }: LaidLine, size: number, lineHeight: number): number =>
  segments.reduce(
    (height, { style }) =>
      Option.match(style.picture, {
        onNone: () => height,
        onSome: (picture) =>
          Math.max(height, picture.height + lineHeight - baselineOf(size, lineHeight)),
      }),
    lineHeight,
  );

const LINK_COLOUR = "0 0 0.6";

const HEADING_SIZES = [24, 20, 17, 15, 13.5, 12.5];

/** Where a block starts: its page's index and the top of its first line. */
interface Anchor {
  readonly page: number;
  readonly top: number;
}

/** Where a link within the document leads. */
interface Target extends Anchor {
  readonly left: number;
}

/** A heading, for the document outline: its level, its text and where it starts. */
interface OutlineEntry {
  readonly level: number;
  readonly title: string;
  readonly at: Anchor;
}

/** How far over the foot of a page is no more than rounding. */
const SLACK = 0.01;

class Typesetter implements TableSheet {
  readonly pages: PageOut[] = [];
  /** The headings, in order, for the outline. */
  readonly headings: OutlineEntry[] = [];
  /** Where links within the document lead, by id. */
  readonly targets = new Map<string, Target>();
  /** The structure tree's root element. */
  readonly root: StructNode = {
    id: 0,
    type: "Document",
    attributes: Option.none(),
    alt: "",
    kids: [],
  };
  /** How many structure elements there are, the root included. */
  elements = 1;
  /** The open structure elements, outermost first. */
  private readonly open: Array<StructNode> = [this.root];
  /** The marked-content sequence open on the page, and the element it belongs to. */
  private marked: Option.Option<StructNode> = Option.none();
  private page!: PageOut;
  private y = 0;
  readonly top: number;
  readonly bottom: number;
  inset = 0;
  align: TableSheet["align"] = Option.none();
  /** Whether what is set is decoration, such as a table's head on each page after its first. */
  isDecoration = false;

  readonly width: number;
  readonly height: number;
  readonly margin: number;
  body: number;
  readonly fonts: FontSet;
  readonly pictures: PictureSet;

  constructor(
    [width, height]: readonly [number, number],
    margin: number,
    body: number,
    fonts: FontSet,
    resources: Resources,
  ) {
    this.fonts = fonts;
    this.pictures = new PictureSet(resources, [
      width - 2 * margin,
      // with room for what text has under its baseline
      height - 2 * margin - body,
    ]);
    this.width = width;
    this.height = height;
    this.margin = margin;
    this.body = body;
    this.top = height - margin;
    this.bottom = margin;
    this.newPage();
  }

  private newPage(): void {
    this.endMarked();
    // there already, if another cell of the same row ran over to it
    const index = Array.isReadonlyArrayEmpty(this.pages) ? 0 : this.page.index + 1;
    this.page = this.pages[index] ?? { index, ops: [], links: [], mcids: [] };
    if (index === this.pages.length) this.pages.push(this.page);
    this.y = this.top;
  }

  /** Inlines as pieces of text in a style. */
  pieces(inlines: ReadonlyArray<Inline>, style: Style = PLAIN): Pieces {
    return flatten(inlines, { style, pictures: this.pictures });
  }

  goTo(at: Position): void {
    this.endMarked();
    this.page = this.pages[at.page] ?? this.page;
    this.y = at.y;
  }

  textWidth(left: number): number {
    return this.width - 2 * this.margin - this.inset - left;
  }

  asDecoration(draw: () => void): void {
    this.endMarked();
    const before = this.isDecoration;
    this.isDecoration = true;
    draw();
    this.endMarked();
    this.isDecoration = before;
  }

  mark(): number {
    this.endMarked();
    return this.page.ops.length;
  }

  decorate(page: number, operations: string, at?: number): void {
    this.endMarked();
    const ops = this.pages[page]?.ops ?? [];
    ops.splice(at ?? ops.length, 0, "/Artifact BMC", operations, "EMC");
  }

  private get current(): StructNode {
    // the root is never popped
    return this.open[this.open.length - 1] ?? this.root;
  }

  /** Open a structure element inside the current one; its content follows until {@link end}. */
  begin(type: string, attributes?: PdfObject, alt = ""): void {
    this.endMarked();
    if (this.isDecoration) return;
    const node: StructNode = {
      id: this.elements++,
      type,
      attributes: Option.fromUndefinedOr(attributes),
      alt,
      kids: [],
    };
    this.current.kids.push({ _tag: "Node", node });
    this.open.push(node);
  }

  /** Close the innermost structure element. */
  end(): void {
    this.endMarked();
    if (this.open.length > 1 && !this.isDecoration) this.open.pop();
  }

  /** Make sure the content that follows is marked as the current element's, on this page. */
  private beginMarked(): void {
    const owner = this.current;
    if (Option.isSome(this.marked) && this.marked.value === owner) return;
    this.endMarked();
    if (this.isDecoration) {
      this.page.ops.push("/Artifact BMC");
      this.marked = Option.some(owner);
      return;
    }
    const mcid = this.page.mcids.length;
    this.page.mcids.push(owner);
    owner.kids.push({ _tag: "Content", page: this.page.index, mcid });
    this.page.ops.push(`/${owner.type} <</MCID ${mcid}>> BDC`);
    this.marked = Option.some(owner);
  }

  /** End the open marked-content sequence, if any (at a page or element boundary). */
  endMarked(): void {
    if (Option.isNone(this.marked)) return;
    this.page.ops.push("EMC");
    this.marked = Option.none();
  }

  /** Drawing that is decoration, not content (a rule, an underline, a quote bar): an artifact. */
  private artifact(op: string): void {
    this.endMarked();
    this.page.ops.push("/Artifact BMC", op, "EMC");
  }

  /** Leave vertical space (not at the top of a page). */
  space(amount: number): void {
    if (this.y < this.top) this.y -= amount;
  }

  /** Make sure `amount` fits on the page, or start a new one; whether it did. */
  need(amount: number): boolean {
    const isShort = this.y - amount < this.bottom - SLACK && this.y < this.top;
    if (isShort) this.newPage();
    return isShort;
  }

  /**
   * Set laid-out lines at a left offset, with a line height. A list item's
   * `marker` is set beside the first line as its `Lbl` element, after which
   * the elements `marker.body` names are opened (the item's `LBody`, and the
   * paragraph inside it) for the lines to belong to.
   */
  lines(
    lines: ReadonlyArray<LaidLine>,
    left: number,
    size: number,
    lineHeight: number,
    marker?: { text: string; x: number; body: ReadonlyArray<string> },
  ): Anchor {
    let anchor: Anchor = { page: this.page.index, top: this.y };
    lines.forEach((line, index) => {
      const height = heightOfLine(line, size, lineHeight);
      this.need(height);
      if (index === 0) anchor = { page: this.page.index, top: this.y };
      const baseline = this.y - height + lineHeight - baselineOf(size, lineHeight);
      if (index === 0 && marker !== undefined) {
        this.begin("Lbl");
        this.text(marker.text, PLAIN, size, this.margin + marker.x, baseline);
        this.end();
        marker.body.forEach((type) => this.begin(type));
      }
      for (const seg of line.segments) {
        const at = this.margin + left + seg.x;
        if (Option.isSome(seg.style.anchor)) {
          this.place(seg.style.anchor.value, left + seg.x, { page: this.page.index, top: this.y });
          continue;
        }
        const link = Option.isSome(seg.style.url);
        if (link) this.begin("Link");
        if (Option.isSome(seg.style.picture))
          this.picture(seg.style.picture.value, seg.style.url, at, baseline);
        else this.styled(seg, size, at, baseline);
        if (link) this.end();
      }
      this.y -= height;
    });
    return anchor;
  }

  /** Makes links to `#id` lead to a place, the first one marked with that id. */
  place(id: string, left: number, { page, top }: Anchor): void {
    if (!this.isDecoration && !this.targets.has(id))
      this.targets.set(id, { page, left: this.margin + left, top });
  }

  /** Makes what the open `Link` element shows in `rect` open `url`, if there is one. */
  private link(url: Option.Option<string>, rect: PageLink["rect"]): void {
    if (Option.isNone(url) || this.isDecoration) return;
    // a script in a link has an element of its own
    const owner = this.open.findLast(({ type }) => type === "Link") ?? this.current;
    owner.kids.push({ _tag: "Annot", page: this.page.index, link: this.page.links.length });
    this.page.links.push({ rect, url: url.value, owner });
  }

  /** A picture from its lower left corner, as a `Figure` with its alternate text. */
  private picture(
    { name, width, height, alt }: SetPicture,
    url: Option.Option<string>,
    left: number,
    bottom: number,
  ): void {
    const box = [left, bottom, left + width, bottom + height] as const;
    this.begin(
      "Figure",
      pdfDict({
        O: pdfName("Layout"),
        BBox: pdfArray(box.map((side) => Math.round(side * 100) / 100)),
      }),
      alt,
    );
    this.beginMarked();
    this.page.ops.push(
      `q ${num(width)} 0 0 ${num(height)} ${num(left)} ${num(bottom)} cm /${name} Do Q`,
    );
    this.end();
    this.link(url, box);
  }

  /** Text of a line, in a `Span` for each thing about its look that a reader can only know from the tags. */
  private styled({ text, style, width }: Segment, size: number, left: number, up: number): void {
    const shift = Option.match(style.script, {
      onNone: () => 0,
      onSome: (script) => Math.round(SCRIPT_SHIFT[script] * size * 100) / 100,
    });
    const looks: ReadonlyArray<PdfDictEntries> = [
      ...(shift === 0 ? [] : [{ BaselineShift: shift }]),
      ...(style.underline ? [{ TextDecorationType: pdfName("Underline") }] : []),
      ...(style.strike ? [{ TextDecorationType: pdfName("LineThrough") }] : []),
    ];
    looks.forEach((look) => this.begin("Span", pdfDict({ O: pdfName("Layout"), ...look })));
    this.text(text, style, sizeIn(style, size), left, up + shift, width);
    looks.forEach(() => this.end());
  }

  private text(
    text: string,
    style: Style,
    size: number,
    xValue: number,
    yValue: number,
    width?: number,
  ): void {
    if (text === "") return;
    this.beginMarked();
    const ops = this.page.ops;
    const colour = Option.as(style.url, LINK_COLOUR);
    if (Option.isSome(colour)) ops.push(`${colour.value} rg`);
    ops.push(...this.fonts.show(text, style, size, xValue, yValue, colour));
    if (Option.isSome(colour)) ops.push("0 g");
    const currentWidth = width ?? (this.fonts.widthOf(text, style) * size) / 1000;
    this.link(style.url, [
      xValue,
      yValue - size * 0.22,
      xValue + currentWidth,
      yValue + size * 0.8,
    ]);
    const rule = (dy: number): void => {
      this.artifact(
        `${num(size / 18)} w ${num(xValue)} ${num(yValue + dy)} m ${num(xValue + currentWidth)} ${num(yValue + dy)} l S`,
      );
    };
    if (style.underline) rule(-size * 0.12);
    if (style.strike) rule(size * 0.3);
  }

  /** A horizontal rule across the text width. */
  rule(left: number): void {
    this.need(this.body);
    const difference = this.y - this.body / 2;
    this.artifact(
      `0.5 w ${num(this.margin + left)} ${num(difference)} m ${num(this.width - this.margin - this.inset)} ${num(difference)} l S`,
    );
    this.y -= this.body;
  }

  /** A vertical bar beside a block quote, from `fromY` to the current position. */
  bar(xValue: number, fromY: number, toY: number): void {
    this.artifact(`0.6 g ${num(this.margin + xValue)} ${num(toY)} 2 ${num(fromY - toY)} re f 0 g`);
  }

  get position(): Position {
    return { page: this.page.index, y: this.y };
  }
}

/** Lines set against the middle or the right of a width, if they are to be. */
const aligned = (
  lines: ReadonlyArray<LaidLine>,
  width: number,
  align: TableSheet["align"],
): ReadonlyArray<LaidLine> => {
  const part = Option.contains(align, "right") ? 1 : Option.contains(align, "center") ? 0.5 : 0;
  if (part === 0) return lines;
  return lines.map((line) => {
    const by = Math.max(0, width - line.width) * part;
    return { ...line, segments: line.segments.map((seg) => ({ ...seg, x: seg.x + by })) };
  });
};

/** How much smaller than the text code is set. */
const CODE_SIZE = 0.85;
/** How far a list's items, and a quote, are set in. */
const ITEM_INDENT = 18;
const QUOTE_INDENT = 24;
/** The height of a line of text, as a part of its size. */
const LINE_HEIGHT = 1.35;

/** How narrow a picture is made for a table's column at most, in points, if it is wider. */
const SMALL_PICTURE = 72;

/** The longest word and the longest line of styled text. */
const textExtent = (fonts: FontSet, pieces: Readonly<Pieces>, size: number): Extent => {
  let [min, max, word, line] = [0, 0, 0, 0];
  for (const token of tokenize(pieces)) {
    if (token === HARD_BREAK) [word, line] = [0, 0];
    else {
      const width = widthOf(fonts, token.text, token.style, size);
      // a picture is made smaller before it is given more room
      const narrowest = Option.isSome(token.style.picture) ? Math.min(width, SMALL_PICTURE) : width;
      word = token.space ? 0 : token.breakBefore ? narrowest : word + narrowest;
      line += width;
      min = Math.max(min, word);
      max = Math.max(max, line);
    }
  }
  return { min, max };
};

/** The extent of blocks above each other, set in by `indent`. */
const stacked = (extents: ReadonlyArray<Extent>, indent = 0): Extent =>
  extents.reduce<Extent>(
    (widest, { min, max }) => ({
      min: Math.max(widest.min, min + indent),
      max: Math.max(widest.max, max + indent),
    }),
    { min: 0, max: 0 },
  );

/** How narrow and how wide blocks can be, by their text. */
const blocksExtent = (ts: Typesetter, blocks: ReadonlyArray<Block>): Extent =>
  stacked(blocks.filter((block) => isNodeIn(Pdf, block)).map((block) => blockExtent(ts, block)));

const blockExtent = (ts: Typesetter, blockOf: BlockOf<PdfFeature>): Extent => {
  const text = (content: ReadonlyArray<Inline>, style = PLAIN, size = ts.body): Extent =>
    textExtent(ts.fonts, ts.pieces(content, style), size);
  const list = ({ items }: BulletList | OrderedList): Extent =>
    stacked(
      items.map((item) => blocksExtent(ts, item)),
      ITEM_INDENT,
    );
  return Match.valueTags(blockOf, {
    Para: (para) => text(para.content),
    Plain: (plain) => text(plain.content),
    Header: (h) => text(h.content, { ...PLAIN, bold: true }, HEADING_SIZES[h.level - 1] ?? ts.body),
    CodeBlock: (codeBlock) =>
      stacked(
        codeBlock.text
          .split(/\r?\n/)
          .map((line) =>
            textExtent(
              ts.fonts,
              [{ text: line, style: { ...PLAIN, mono: true } }],
              ts.body * CODE_SIZE,
            ),
          ),
      ),
    BulletList: list,
    OrderedList: list,
    BlockQuote: (blockQuote) => stacked([blocksExtent(ts, blockQuote.content)], QUOTE_INDENT),
    HorizontalRule: () => ({ min: 0, max: 0 }),
    Table: (table) => tableExtent(table, (content) => blocksExtent(ts, content)),
  });
};

/** How the writer sets and measures what is in a table. */
const tableContent = (ts: Typesetter): TableContent => ({
  blocks: (blocks, left) => layoutBlocks(ts, blocks, left, true),
  caption: (inlines, left) => {
    const lines = breakLines(ts.fonts, ts.pieces(inlines), ts.body, ts.textWidth(left));
    ts.lines(lines, left, ts.body, ts.body * LINE_HEIGHT);
    ts.space(ts.body * 0.4);
  },
  extentOf: (blocks) => blocksExtent(ts, blocks),
  heightOf: (blocks, width) =>
    Option.map(
      Option.all(
        blocks.map((block) =>
          Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain")
            ? Option.some(
                breakLines(ts.fonts, ts.pieces(block.content), ts.body, width).reduce(
                  (total, line) => total + heightOfLine(line, ts.body, ts.body * LINE_HEIGHT),
                  0,
                ),
              )
            : Option.none(),
        ),
      ),
      (heights) =>
        heights.reduce((total, height) => total + height, 0) +
        Math.max(0, heights.length - 1) * ts.body * 0.8,
    ),
});

/** A code block: monospaced, hard-wrapped at the column limit, line breaks and indentation kept. */
const layoutCodeBlock = (
  ts: Typesetter,
  codeBlock: CodeBlock,
  left: number,
  textWidth: number,
): void => {
  const body = ts.body;
  const size = body * CODE_SIZE;
  const style: Style = { ...PLAIN, mono: true };
  const points = (units: number): number => (units * size) / 1000;
  // a wide character (Chinese, Japanese) takes more than one of the columns
  const column = ts.fonts.widthOf(" ", style);
  const limit = column * Math.max(8, Math.floor(textWidth / points(column)));
  const out: LaidLine[] = [];
  const line = (chunk: string, width: number): void => {
    // leading spaces become an offset, so the text starts where its ink does
    const text = chunk.trimStart();
    const indent = ts.fonts.widthOf(chunk.slice(0, chunk.length - text.length), style);
    out.push({
      segments:
        text === "" ? [] : [{ text, style, x: points(indent), width: points(width - indent) }],
      width: points(width),
    });
  };
  for (const raw of codeBlock.text.replace(/\t/g, "    ").split(/\r?\n/)) {
    let chunk = "";
    let width = 0;
    for (const ch of raw) {
      const advance = ts.fonts.widthOf(ch, style);
      if (chunk !== "" && width + advance > limit) {
        line(chunk, width);
        chunk = "";
        width = 0;
      }
      chunk += ch;
      width += advance;
    }
    line(chunk, width);
  }
  // block-level code: a `Code` element placed as a block
  ts.begin("Code", pdfDict({ O: pdfName("Layout"), Placement: pdfName("Block") }));
  ts.lines(out, left, size, size * 1.3);
  ts.end();
  ts.space(body * 0.8);
};

/** A bullet or ordered list: each item's first paragraph beside its marker, the rest indented. */
const layoutList = (
  ts: Typesetter,
  list: BulletList | OrderedList,
  left: number,
  textWidth: number,
  tight: boolean,
): void => {
  const body = ts.body;
  const indent = ITEM_INDENT;
  const ordered = Predicate.isTagged(list, "OrderedList");
  // `L` > `LI` > `Lbl` (the marker) and `LBody` (the item's blocks)
  ts.begin(
    "L",
    pdfDict({ O: pdfName("List"), ListNumbering: pdfName(ordered ? "Decimal" : "Disc") }),
  );
  list.items.forEach((item, index) => {
    const marker = ordered ? `${Option.getOrElse(list.start, () => 1) + index}.` : "•";
    ts.begin("LI");
    item.forEach((child, code) => {
      if (code === 0 && (Predicate.isTagged(child, "Plain") || Predicate.isTagged(child, "Para"))) {
        const lines = breakLines(ts.fonts, ts.pieces(child.content), body, textWidth - indent);
        ts.lines(lines, left + indent, body, body * 1.35, {
          text: marker,
          x: left + 4,
          body: ["LBody", "P"],
        });
        ts.end(); // P
        ts.space(body * 0.15);
      } else {
        if (code === 0)
          ts.lines([{ segments: [], width: 0 }], left + indent, body, body * 1.35, {
            text: marker,
            x: left + 4,
            body: ["LBody"],
          });
        layoutBlocks(ts, [child], left + indent, true);
      }
    });
    if (Array.isReadonlyArrayNonEmpty(item)) ts.end(); // LBody
    ts.end(); // LI
  });
  ts.end(); // L
  if (!tight) ts.space(body * 0.65);
};

/** Lay out a sequence of blocks; blocks outside the PDF profile (narrowing removes them first) are skipped. */
const layoutBlocks = (
  ts: Typesetter,
  blocks: ReadonlyArray<Block>,
  left: number,
  tight = false,
): void => {
  blocks.forEach((block, index) => {
    if (isNodeIn(Pdf, block)) layoutBlock(ts, block, left, tight, index === blocks.length - 1);
  });
};

/**
 * Lay out one block of the PDF profile; `last`: it ends its sequence.
 * Exhaustive over the profile's blocks.
 */
const layoutBlock = (
  ts: Typesetter,
  blockOf: BlockOf<PdfFeature>,
  left: number,
  tight: boolean,
  last: boolean,
): void => {
  const body = ts.body;
  const textWidth = ts.textWidth(left);
  const paragraph = (part: { readonly content: ReadonlyArray<Inline> }, isPara: boolean): void => {
    const lines = aligned(
      breakLines(ts.fonts, ts.pieces(part.content), body, textWidth),
      textWidth,
      ts.align,
    );
    ts.begin("P");
    ts.lines(lines, left, body, body * 1.35);
    ts.end();
    if (!tight || !last) ts.space(isPara ? body * 0.8 : tight ? body * 0.3 : body * 0.8);
  };
  Match.valueTags(blockOf, {
    Para: (para) => paragraph(para, true),
    Plain: (plain) => paragraph(plain, false),
    Header: (h) => {
      const size = HEADING_SIZES[h.level - 1] ?? body;
      ts.space(size * 0.6);
      const lines = breakLines(
        ts.fonts,
        ts.pieces(h.content, { ...PLAIN, bold: true }),
        size,
        textWidth,
      );
      ts.begin(`H${h.level}`);
      const at = ts.lines(lines, left, size, size * 1.25);
      ts.end();
      Option.map(
        Option.flatMap(h.attr, ({ id }) => id),
        (id) => ts.place(id, left, at),
      );
      const title = inlinesToText(h.content).replace(/\s+/g, " ").trim();
      if (title !== "" && !ts.isDecoration) ts.headings.push({ level: h.level, title, at });
      ts.space(size * 0.4);
    },
    CodeBlock: (codeBlock) => layoutCodeBlock(ts, codeBlock, left, textWidth),
    BulletList: (bulletList) => layoutList(ts, bulletList, left, textWidth, tight),
    OrderedList: (orderedList) => layoutList(ts, orderedList, left, textWidth, tight),
    BlockQuote: (blockQuote) => {
      const start = ts.position;
      ts.begin("BlockQuote");
      layoutBlocks(ts, blockQuote.content, left + QUOTE_INDENT);
      ts.end();
      const end = ts.position;
      if (start.page === end.page) ts.bar(left + 8, start.y, end.y + body * 0.8);
    },
    Table: (table) => {
      layoutTable(ts, table, left, tableContent(ts));
      if (!tight || !last) ts.space(body * 0.8);
    },
    HorizontalRule: () => {
      ts.rule(left);
      ts.space(body * 0.5);
    },
  });
};

// ============================================================================
// File assembly
// ============================================================================

/** The first of `keys` the metadata has text for. */
const metaString = (meta: Meta, ...keys: ReadonlyArray<string>): PdfDictEntries[string] => {
  const text = keys
    .map((key) => meta[key])
    .find((value) => Predicate.isString(value) && value !== "");
  return Predicate.isString(text) ? pdfTextString(text) : undefined;
};

/** `meta[key]` as a PDF date, if it is a date. */
const metaDateString = (meta: Meta, key: string): PdfDictEntries[string] =>
  Option.getOrUndefined(
    Option.map(Option.flatMap(metaText(meta, key), writePdfDate), (date) => pdfTextString(date)),
  );

/** The metadata as JSON text, a stable input to the file identifier. */
const MetaJson = Schema.fromJsonString(Schema.Unknown);

/**
 * Write the structure elements under `root` (the `Document` element), each a
 * `/StructElem` whose kids are elements, marked content (an MCID on the
 * element's own page, or a marked-content reference on another) and link
 * annotations (object references).
 */
const writeStructure = (
  pdf: PdfBuilder,
  root: StructNode,
  treeRef: PdfRef,
  structRef: (node: StructNode) => PdfRef,
  pages: ReadonlyArray<PdfRef>,
  annots: ReadonlyArray<ReadonlyArray<PdfRef>>,
): void => {
  // (recursive, as the layout is: the structure nests as deep as the document)
  const write = (node: StructNode, parent: PdfRef): void => {
    const ownPage = node.kids.flatMap((kid) =>
      Predicate.isTagged(kid, "Content") ? [kid.page] : [],
    )[0];
    const kids = node.kids.map((kid): PdfObject =>
      Match.valueTags(kid, {
        Node: ({ node: child }) => structRef(child),
        Content: ({ page, mcid }) =>
          page === ownPage ? mcid : pdfDict({ Type: pdfName("MCR"), Pg: pages[page], MCID: mcid }),
        Annot: ({ page, link }) =>
          pdfDict({ Type: pdfName("OBJR"), Obj: annots[page]?.[link], Pg: pages[page] }),
      }),
    );
    pdf.set(
      structRef(node),
      pdfDict({
        Type: pdfName("StructElem"),
        S: pdfName(node.type),
        P: parent,
        Pg: ownPage === undefined ? undefined : pages[ownPage],
        K: pdfArray(kids),
        A: Option.getOrUndefined(node.attributes),
        Alt: node.alt === "" ? undefined : pdfTextString(node.alt),
      }),
    );
    node.kids.forEach((kid) => {
      if (Predicate.isTagged(kid, "Node")) write(kid.node, structRef(node));
    });
  };
  write(root, treeRef);
};

/** An outline item and the items nested under it (deeper headings that follow it). */
interface OutlineNode {
  readonly entry: OutlineEntry;
  readonly children: OutlineNode[];
}

/** Nest headings by level: each one goes under the nearest earlier heading of a lower level. */
const outlineTree = (headings: ReadonlyArray<OutlineEntry>): OutlineNode[] => {
  const roots: OutlineNode[] = [];
  const open: OutlineNode[] = [];
  headings.forEach((entry) => {
    const node: OutlineNode = { entry, children: [] };
    const parentAt = open.findLastIndex((outlineNode) => outlineNode.entry.level < entry.level);
    open.splice(parentAt + 1);
    const parent = open[open.length - 1];
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
    open.push(node);
  });
  return roots;
};

/** The number of items under a node, all open. */
const descendants = (node: OutlineNode): number =>
  node.children.reduce((total, child) => total + 1 + descendants(child), 0);

/**
 * Write the document outline (bookmarks) from the headings: one item
 * per heading, nested by level, each going to the top of its first line.
 * None when there are no headings.
 */
const writeOutline = (
  pdf: PdfBuilder,
  headings: ReadonlyArray<OutlineEntry>,
  pages: ReadonlyArray<PdfRef>,
): Option.Option<PdfRef> => {
  const roots = outlineTree(headings);
  if (Array.isReadonlyArrayEmpty(roots)) return Option.none();
  const root = pdf.alloc();
  const items = (nodes: ReadonlyArray<OutlineNode>, parent: PdfRef): readonly [PdfRef, PdfRef] => {
    const refs = nodes.map(() => pdf.alloc());
    nodes.forEach((node, index) => {
      const ref = refs[index] ?? parent;
      const [first, last] = Array.isReadonlyArrayNonEmpty(node.children)
        ? items(node.children, ref)
        : [undefined, undefined];
      const page = pages[node.entry.at.page];
      pdf.set(
        ref,
        pdfDict({
          Title: pdfTextString(node.entry.title),
          Parent: parent,
          Prev: refs[index - 1],
          Next: refs[index + 1],
          First: first,
          Last: last,
          Count: Array.isReadonlyArrayNonEmpty(node.children) ? descendants(node) : undefined,
          Dest:
            page === undefined
              ? undefined
              : pdfArray([
                  page,
                  pdfName("XYZ"),
                  null,
                  Math.round(node.entry.at.top * 100) / 100,
                  null,
                ]),
        }),
      );
    });
    return [refs[0] ?? parent, refs[refs.length - 1] ?? parent];
  };
  const [first, last] = items(roots, root);
  pdf.set(
    root,
    pdfDict({
      Type: pdfName("Outlines"),
      First: first,
      Last: last,
      Count: roots.reduce((total, node) => total + 1 + descendants(node), 0),
    }),
  );
  return Option.some(root);
};

/** In the order a name tree keeps its names in: by their bytes. */
const byBytes: Order.Order<PdfString> = Order.make((left, right) => {
  const length = Math.min(left.bytes.length, right.bytes.length);
  for (let at = 0; at < length; at++)
    if (left.bytes[at] !== right.bytes[at]) return left.bytes[at]! < right.bytes[at]! ? -1 : 1;
  return Order.Number(left.bytes.length, right.bytes.length);
});

/** The name tree of where links within the document lead, if it has any. */
const destinationNames = (
  targets: ReadonlyMap<string, Target>,
  pages: ReadonlyArray<PdfRef>,
): PdfDictEntries[string] => {
  const names = Array.sortWith(
    globalThis.Array.from(targets, ([id, target]) => ({ name: pdfTextString(id), target })),
    ({ name }) => name,
    byBytes,
  );
  if (Array.isReadonlyArrayEmpty(names)) return undefined;
  const placed = names.flatMap(({ name, target: { page, left, top } }) => [
    name,
    pdfArray([
      pages[page] ?? null,
      pdfName("XYZ"),
      Math.round(left * 100) / 100,
      Math.round(top * 100) / 100,
      null,
    ]),
  ]);
  return pdfDict({ Dests: pdfDict({ Names: pdfArray(placed) }) });
};

/** A rendered PDF, and the fonts and pictures it is set in, which know what they could not show. */
interface Rendered {
  readonly data: Uint8Array;
  readonly fonts: FontSet;
  readonly pictures: PictureSet;
}

const render = (doc: Doc<PdfFeature>, options: PdfWriterOptions): Rendered => {
  const pageSize = settingOr(options.pageSize, "a4");
  const [width, height] = Predicate.isString(pageSize) ? PAGE_SIZES[pageSize] : pageSize;
  const compress = settingOr(options.compress, true);
  const fonts = new FontSet(optionOf(options.fonts));
  const ts = new Typesetter(
    [width, height],
    settingOr(options.margin, 72),
    settingOr(options.fontSize, 11),
    fonts,
    Option.getOrElse(doc.resources, () => ({})),
  );
  layoutBlocks(ts, doc.blocks, 0);
  ts.endMarked();

  const pdf = new PdfBuilder();
  const catalogRef = pdf.alloc();
  const pagesRef = pdf.alloc();
  const resources = pdfDict({
    Font: fonts.write(pdf),
    XObject: ts.pictures.write(pdf),
    ProcSet: pdfArray(["PDF", "Text", "ImageB", "ImageC", "ImageI"].map((set) => pdfName(set))),
  });

  const treeRef = pdf.alloc();
  // page i's marked content is ParentTree key i; the link annotations follow
  const kids: PdfRef[] = ts.pages.map(() => pdf.alloc());
  const structRefs = globalThis.Array.from({ length: ts.elements }, () => pdf.alloc());
  const structRef = (node: StructNode): PdfRef => structRefs[node.id] ?? treeRef;
  const annotRefs: PdfRef[][] = [];
  const linkParents: PdfObject[] = [];
  Array.zip(ts.pages, kids).forEach(([page, pageRef], index) => {
    const content = latin1ToBytes(page.ops.join("\n"));
    const contentRef = pdf.add(compress ? flateStream(content) : pdfStream(pdfDict(), content));
    const annots = page.links.map(({ rect, url, owner }) => {
      linkParents.push(ts.pages.length + linkParents.length, structRef(owner));
      return pdf.add(
        pdfDict({
          Type: pdfName("Annot"),
          Subtype: pdfName("Link"),
          Rect: pdfArray(rect.map((count) => Math.round(count * 100) / 100)),
          Border: pdfArray([0, 0, 0]),
          ...(ts.targets.has(url.slice(1)) && url.startsWith("#")
            ? { Dest: pdfTextString(url.slice(1)) }
            : {
                A: pdfDict({ Type: pdfName("Action"), S: pdfName("URI"), URI: pdfTextString(url) }),
              }),
          StructParent: ts.pages.length + (linkParents.length / 2 - 1),
        }),
      );
    });
    annotRefs.push(annots);
    pdf.set(
      pageRef,
      pdfDict({
        Type: pdfName("Page"),
        Parent: pagesRef,
        MediaBox: pdfArray([0, 0, width, height]),
        Resources: resources,
        Contents: contentRef,
        Annots: Array.isReadonlyArrayNonEmpty(annots) ? pdfArray(annots) : undefined,
        StructParents: index,
        // the tab order follows the structure
        Tabs: pdfName("S"),
      }),
    );
  });
  pdf.set(pagesRef, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray(kids), Count: kids.length }));

  writeStructure(pdf, ts.root, treeRef, structRef, kids, annotRefs);
  const parentTree = pdfDict({
    Nums: pdfArray([
      ...ts.pages.flatMap((page, index) => [index, pdfArray(page.mcids.map(structRef))]),
      ...linkParents,
    ]),
  });
  pdf.set(
    treeRef,
    pdfDict({
      Type: pdfName("StructTreeRoot"),
      K: structRef(ts.root),
      ParentTree: parentTree,
      ParentTreeNextKey: ts.pages.length + linkParents.length / 2,
    }),
  );
  pdf.set(
    catalogRef,
    pdfDict({
      Type: pdfName("Catalog"),
      Pages: pagesRef,
      MarkInfo: pdfDict({ Marked: true }),
      Names: destinationNames(ts.targets, kids),
      Outlines: Option.getOrUndefined(writeOutline(pdf, ts.headings, kids)),
      StructTreeRoot: treeRef,
      Lang: metaString(doc.meta, "lang", "language"),
    }),
  );

  const meta = doc.meta;
  const info = pdf.add(
    pdfDict({
      Title: metaString(meta, "title"),
      Author: metaString(meta, "author"),
      Subject: metaString(meta, "subject"),
      Keywords: metaString(meta, "keywords"),
      Creator: metaString(meta, "creator"),
      Producer: pdfTextString("effect-document"),
      CreationDate: metaDateString(meta, "created"),
      ModDate: metaDateString(meta, "modified"),
    }),
  );
  const seed = latin1ToBytes(
    Schema.encodeSync(MetaJson)(meta) +
      ts.pages.map((page) => page.ops.join("")).join("") +
      ts.pictures.ids,
  );
  const data = pdf.build({
    root: catalogRef,
    info: Option.some(info),
    extra: Option.some({ ID: fileId(seed) }),
  });
  return { data, fonts, pictures: ts.pictures };
};

/** Render a PDF-profile document to PDF bytes. */
export const renderPdf = (doc: Doc<PdfFeature>, options: PdfWriterOptions = {}): Uint8Array =>
  render(doc, options).data;

/** How many characters there are, and the first few. */
const described = (characters: ReadonlyMap<string, number>): readonly [number, string] => {
  const shown = globalThis.Array.from(characters.keys())
    .slice(0, 10)
    .map((ch) => (ch < " " ? `U+${ch.charCodeAt(0).toString(16).padStart(4, "0")}` : ch))
    .join(" ");
  return [
    globalThis.Array.from(characters.values()).reduce((total, code) => total + code, 0),
    `${shown}${characters.size > 10 ? " …" : ""}`,
  ];
};

/** What a reader of the file loses to its fonts: at most one diagnostic of each kind for the document. */
const fontDiagnostics = (fonts: FontSet): ReadonlyArray<Diagnostic> => {
  const diagnostics: Diagnostic[] = [];
  if (fonts.replaced.size > 0) {
    const [count, shown] = described(fonts.replaced);
    diagnostics.push({
      format: "pdf",
      stage: "write",
      code: "pdf.charactersReplaced",
      severity: "dropped-content",
      path: [],
      detail: `${count} character(s) ${fonts.embeds ? "no font given has" : "outside WinAnsiEncoding"} written as "?": ${shown}`,
    });
  }
  if (fonts.unshaped.size > 0) {
    const [count, shown] = described(fonts.unshaped);
    diagnostics.push({
      format: "pdf",
      stage: "write",
      code: "pdf.textNotShaped",
      severity: "dropped-formatting",
      path: [],
      detail: `${count} character(s) of a script that needs shaping or runs right to left drawn one by one, left to right: ${shown}`,
    });
  }
  return diagnostics;
};

/** Create a PDF Writer. */
export const makePdfWriter = (given: PdfWriterOptions = {}): Writer<PdfFeature> => {
  const options = checked(PdfWriterOptions, given);
  const write = (doc: Doc<PdfFeature>): Effect.Effect<Content, DocumentWriteError> =>
    Effect.try({
      try: () => render(doc, options),
      catch: (cause) =>
        new DocumentWriteError({
          format: "pdf",
          reason: describeCause(cause),
          cause,
        }),
    }).pipe(
      Effect.flatMap(({ data, fonts, pictures }) =>
        Effect.as(
          logDiagnostics([
            ...fontDiagnostics(fonts),
            ...pictures.diagnostics,
            ...metadataDiagnostics("pdf", doc.meta),
          ]),
          bytes(data),
        ),
      ),
    );
  return makeWriter("pdf", Pdf, write);
};

/** A PDF writer, as a service: a program that depends on it can have one provided. */
export class PdfWriter extends Context.Service<PdfWriter, Writer<PdfFeature>>()(
  "@thomasfosterau/effect-document/PdfWriter",
) {
  /** The PDF writer with its default options. */
  static readonly layer = Layer.sync(PdfWriter, () => makePdfWriter());

  /** A PDF writer with `options`. */
  static readonly layerWith = (options: PdfWriterOptions): Layer.Layer<PdfWriter> =>
    Layer.sync(PdfWriter, () => makePdfWriter(options));
}
