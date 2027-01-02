/**
 * The RTF Reader: RTF text -> a prose document in the RTF profile.
 *
 * An effect-parse lexer splits the source into groups, control words, control
 * symbols, hex escapes, `\bin` data and text; a small interpreter then tracks
 * character formatting through groups (`{ }`), turns `\par` into paragraphs
 * and formatted text into runs (Str wrapped in Emph, Strong and so on), and skips destination groups it doesn't model (font/colour
 * tables, field instructions, `\*` destinations). The text of a text
 * box goes after the paragraph the box is anchored in, and that of a footnote in a `Note` there. Cells and rows go
 * through a `TableStack`, which makes tables of them. From the
 * stylesheet it reads only which paragraph styles are headings, so `\sN` and
 * `\outlinelevelN` paragraphs become `Header`s. A paragraph in a list (`\lsN`, or
 * Word 6's `\pn`) is an item of it.
 *
 * Bytes (`\'hh` escapes, and raw 8-bit bytes in `Bytes` input) are decoded
 * through the code page of the active font's `\fcharset` / `\cpg`, falling
 * back to the document's `\ansicpg`, so double-byte code pages (932, 936, 949,
 * 950) combine lead and trail bytes.
 */

import * as Context from "effect/Context";
import * as Record from "effect/Record";
import * as Option from "effect/Option";
import * as HashMap from "effect/HashMap";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import { Ascii, Compiler, Parser, Token } from "@thomasfosterau/effect-parse";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import {
  type Block,
  document,
  Header,
  type Inline,
  LineBreak,
  type Meta,
  Note,
  Para,
  Plain,
  type Resources,
} from "../schema/index.ts";
import { type Doc, trustAs } from "../profile/index.ts";
import {
  type Content,
  logDiagnostics,
  DocumentParseError,
  type ParseErrorCode,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { endnoteDiagnostics, skippedContent } from "../io/skipped.ts";
import type { ListEntry } from "../io/lists.ts";
import { hyperlinkField, pictureField, type SymbolField, symbolField } from "../io/fields.ts";
import { MediaBag } from "../io/pictures.ts";
import { symbolCharacter, type SymbolFont, symbolFont, symbolText } from "../io/symbolFonts.ts";
import { limitNestingDepth } from "../io/reader.ts";
import { DEFAULT_MAX_NESTING_DEPTH } from "../schema/depth.ts";
import {
  CHARACTER_WORDS,
  type CharacterFormat,
  type Look,
  lookOf,
  plainFormat,
  plainLook,
  sameLook,
  styledText,
} from "./characters.ts";
import { CHARSET_CODE_PAGES, decoderFor, isLeadByte, latin1 } from "./codePages.ts";
import { Rtf, type RtfFeature } from "./profile.ts";
import type { Align } from "./table.ts";
import { DrawingProperties, PictureReader } from "./pictures.ts";
import { headingParts, ParagraphInlines } from "./inlines.ts";
import { equationsOf } from "../math/readOffice.ts";
import { isEquation, type MathGroup, mathText, mathWord, startEquation } from "./math.ts";
import { type InfoGroup, InfoReader } from "./info.ts";
import { indentOf, ListTables, ParagraphNumbering } from "./lists.ts";
import { type Placement, TableStack } from "./tableStack.ts";

interface State extends CharacterFormat {
  /** Inside a destination whose text isn't part of the body. */
  skip: boolean;
  /** `\v` hidden text and `\deleted` revisions: present, but not shown. */
  hidden: boolean;
  deleted: boolean;
  /** The active font (`\fN`); none means the default font (`\deffN`). */
  font: Option.Option<number>;
  /** `\ucN`: how many fallback characters follow each `\uN`. */
  uc: number;
  /** Inside the font table, where `\fN` defines a font instead of selecting one. */
  fontTable: boolean;
  /** Inside the stylesheet: the paragraph style (`\sN`) being defined, if any. */
  styleDef: Option.Option<number>;
  /** Inside `\nesttableprops`, whose words describe a nested table's row though it has no text. */
  nestedRow: boolean;
  /** The shape the group is in, until its text box starts. */
  shape: Option.Option<Shape>;
  /** Inside a shown `\upr`, whose `\ud` group has the text in Unicode. */
  unicodeTwin: boolean;
  /** Inside the list tables, or the text of a level in them. */
  listTable: Option.Option<"words" | "text">;
  /** Inside a paragraph's own numbering (`\pn`), or the text it has around the number. */
  numbering: Option.Option<"words" | "before" | "after">;
  /** The field (`\field`) the group is in, and whether it is in its instruction. */
  field: Option.Option<Field>;
  isInstruction: boolean;
  /** Inside the name of a bookmark, at the start or end of it. */
  bookmark: Option.Option<"start" | "end">;
  /** The picture the group is, and whether its text here is the picture's digits. */
  picture: Option.Option<PictureReader>;
  isDigits: boolean;
  /** The properties of the picture or shape the group is in, and what of one is here. */
  properties: Option.Option<DrawingProperties>;
  property: Option.Option<"name" | "value">;
  /** What the group is of the document's properties. */
  info: Option.Option<InfoGroup>;
  /** The object the group is in, until its result. */
  object: Option.Option<EmbeddedObject>;
  /** What the group is of an equation. */
  math: Option.Option<MathGroup>;
}

/** A field, and its instruction as far as it has been read. */
interface Field {
  instruction: string;
}

/** An object, and whether it says what it looks like. */
interface EmbeddedObject {
  hasResult: boolean;
}

/** What a group had of its own, if the one around it has not the same. */
const endedWith = <A>(closed: Option.Option<A>, outer: Option.Option<A>): ReadonlyArray<A> =>
  Option.getOrUndefined(closed) === Option.getOrUndefined(outer) ? [] : Option.toArray(closed);

/** A shape (`\shp`, or Word 6's `\do`), or a group of them. */
interface Shape {
  /** Whether it, or the group it is in, has a text box or a picture, which are read. */
  readonly content: { isRead: boolean };
  readonly properties: DrawingProperties;
  /** Its picture, and the address of the picture's file. */
  picture: Option.Option<readonly [PictureReader, string]>;
}

/** What is being read where a text box starts, to go on with after it. */
interface Anchor {
  /** Whether it is a note, which is content of the paragraph itself. */
  readonly isNote: boolean;
  /** How many groups deep the text box is. */
  readonly depth: number;
  readonly para: ParagraphInlines;
  readonly props: ParagraphProperties;
  readonly tables: TableStack;
  readonly begunItem: Option.Option<ListEntry>;
  /** The blocks of the text boxes the paragraph already has. */
  readonly boxed: ReadonlyArray<Block>;
}

/** The properties of a paragraph, which hold until `\pard`. */
interface ParagraphProperties {
  /** Its style (`\sN`) and outline level. */
  style: number;
  outline: Option.Option<number>;
  align: Option.Option<Align>;
  /** Its left indent (`\liN`), in twips. */
  indent: number;
  /** The list it is in (`\lsN`) and its level there (`\ilvlN`); one no table defines is none. */
  list: Option.Option<number>;
  listLevel: number;
  /** Its own numbering, as Word 6 and RichEdit write it. */
  numbering: Option.Option<ParagraphNumbering>;
  /** How many tables it is in (`\intbl`, `\itapN`). */
  depth: number;
  /** Whether only a `\cell` before it says it is in a table: true until the row ends. */
  impliedDepth: boolean;
}

const plainParagraph = (): ParagraphProperties => ({
  style: 0,
  outline: Option.none(),
  align: Option.none(),
  indent: 0,
  list: Option.none(),
  listLevel: 0,
  numbering: Option.none(),
  depth: 0,
  impliedDepth: false,
});

/** A font, as far as the characters of its text need it. */
interface Font {
  name: string;
  /** Its code page, by its `\fcharset` and its own `\cpg`. */
  charset?: number;
  cpg?: number;
  /** Whether its text has codes of its own, and the characters they are once looked up. */
  isSymbol: boolean;
  symbols?: Option.Option<SymbolFont>;
}

/** The `\fcharset` of fonts such as Symbol and Wingdings. */
const SYMBOL_CHARSET = 2;

/** A paragraph style, as far as headings need it. */
interface Style {
  /** The list whose numbers its paragraphs have. */
  list: Option.Option<number>;
  name: string;
  outlineLevel: Option.Option<number>;
  format: CharacterFormat;
}

/** A heading level (1-6) from an outline level (0-8; 9 is body text). */
const headingLevel = (outlineLevel: number): Option.Option<number> =>
  outlineLevel < 0 || outlineLevel > 8 ? Option.none() : Option.some(Math.min(6, outlineLevel + 1));

const cloneState = (state: State): State => ({ ...state });

/** Destinations whose text never belongs in the body, with or without `\*`. */
const DESTINATIONS = new Set([
  // document tables and metadata
  "fonttbl",
  "colortbl",
  "stylesheet",
  "revtbl",
  "pgdsctbl",
  "filetbl",
  "rsidtbl",
  "xmlnstbl",
  "themedata",
  "colorschememapping",
  "datastore",
  "latentstyles",
  "mmathPr",
  // headers, footers and the lines between the text and its notes
  "header",
  "headerl",
  "headerr",
  "headerf",
  "footer",
  "footerl",
  "footerr",
  "footerf",
  "ftnsep",
  "ftnsepc",
  "ftncn",
  "aftnsep",
  "aftnsepc",
  "aftncn",
  // comments, index and table-of-contents entries
  "annotation",
  "atnid",
  "atnauthor",
  "xe",
  "tc",
  // objects, shapes, and pictures again, for older readers
  "objdata",
  "nonshppict",
  // the picture of an equation
  "mmathPict",
  "shpinst",
  // list numbering text, which is regenerated from the list definition
  "listtext",
  "pntext",
  // what a reader without nested tables shows for the end of a nested row
  "nonesttables",
]);

/** The control words of `TableStack.define`. */
const ROW_PROPERTIES = [
  "trowd",
  "trleft",
  "trhdr",
  "clmgf",
  "clmrg",
  "clvmgf",
  "clvmrg",
  "clftsWidth",
  "cellx",
] as const;

/** The destinations that hold content the reader leaves out, with what they hold; the rest hold properties. */
const SKIPPED_CONTENT = HashMap.make(
  ["header", "headers"],
  ["headerl", "headers"],
  ["headerr", "headers"],
  ["headerf", "headers"],
  ["footer", "footers"],
  ["footerl", "footers"],
  ["footerr", "footers"],
  ["footerf", "footers"],
  ["annotation", "comments"],
);

/** The style words that may follow `\*` without starting a destination: `{\*\cs7 text}` is text. */
const STYLE_WORDS: ReadonlyArray<string> = ["cs", "ds", "ts"];

/** Control words that stand for a single character. */
const SPECIAL_CHARACTERS = HashMap.fromIterable<string, string>(
  Record.toEntries({
    lquote: "\u2018",
    rquote: "\u2019",
    ldblquote: "\u201c",
    rdblquote: "\u201d",
    endash: "\u2013",
    emdash: "\u2014",
    bullet: "\u2022",
    enspace: "\u2002",
    emspace: "\u2003",
    qmspace: "\u2005",
    zwj: "\u200d",
    zwnj: "\u200c",
    zwbo: "\u200b",
    zwnbo: "\u2060",
  }),
);

/** The text of the control symbols that stand for a character. */
const SYMBOL_TEXT = HashMap.make(
  ["\\", "\\"],
  ["{", "{"],
  ["}", "}"],
  ["~", "\u00a0"], // non-breaking space
  ["-", "\u00ad"], // optional (soft) hyphen
  ["_", "\u2011"], // non-breaking hyphen
);

// ============================================================================
// Lexer
// ============================================================================

/** An RTF token. Raw line breaks are kept (as `Newline`) only so the
 * interpreter can tell them apart from text; they carry no meaning. */
type RtfToken =
  | { readonly _tag: "Open" }
  | { readonly _tag: "Close" }
  | { readonly _tag: "Word"; readonly word: string; readonly param: string }
  | { readonly _tag: "Symbol"; readonly symbol: string }
  | { readonly _tag: "Hex"; readonly byte: number }
  | { readonly _tag: "Bin"; readonly data: string }
  | { readonly _tag: "Text"; readonly text: string }
  | { readonly _tag: "Newline"; readonly text: string };

const letters = Token.takeWhile([Token.range("a", "z"), Token.range("A", "Z")], { min: 1 });
const hexByte = Token.takeWhile(
  [Token.range("0", "9"), Token.range("a", "f"), Token.range("A", "F")],
  2,
);

/** `\word` with an optional integer parameter; one trailing space is part of it.
 * A `-` belongs to the parameter only when a digit follows it. */
const controlWord = Parser.map(
  Parser.seq(
    letters,
    Parser.taken(Parser.opt(Parser.seq(Parser.opt(Token.literal("-")), Ascii.digit1))),
    Parser.opt(Token.literal(" ")),
  ),
  ([word, param]): RtfToken => ({ _tag: "Word", word, param }),
);

const OPEN: RtfToken = { _tag: "Open" };
const CLOSE: RtfToken = { _tag: "Close" };

/** `\binN` is followed by N raw bytes, which must not be lexed as RTF. */
const controlWordOrBin = Parser.flatMap(controlWord, (token): Parser.Parser<RtfToken> => {
  if (!Predicate.isTagged(token, "Word") || token.word !== "bin") return Parser.succeed(token);
  const count = Math.max(0, Number(token.param || "0"));
  return Parser.map(Parser.alt(Token.take(count), Token.rest), (data): RtfToken => ({
    _tag: "Bin",
    data,
  }));
});

/** `\'hh`: one byte, by its hex code. */
const hexEscape = Parser.map(Parser.preceded(Token.literal("'"), hexByte), (hex): RtfToken => ({
  _tag: "Hex",
  byte: Number.parseInt(hex, 16),
}));

/** `\` followed by a single non-letter: `\\`, `\{`, `\~`, `\*`, ... */
const controlSymbol = Parser.map(Token.any, (symbol): RtfToken => ({ _tag: "Symbol", symbol }));

/** A lone `\` at the end of the source: no text. */
const NOTHING: RtfToken = { _tag: "Newline", text: "" };

const rtfToken: Parser.Parser<RtfToken> = Parser.alt(
  Parser.as(Token.literal("{"), OPEN),
  Parser.as(Token.literal("}"), CLOSE),
  Parser.preceded(
    Token.literal("\\"),
    Parser.alt(controlWordOrBin, hexEscape, controlSymbol, Parser.as(Parser.eof, NOTHING)),
  ),
  Parser.map(Token.takeWhile("\r\n", { min: 1 }), (text): RtfToken => ({ _tag: "Newline", text })),
  Parser.map(Token.takeTill("\\{}\r\n", { min: 1 }), (text): RtfToken => ({ _tag: "Text", text })),
);

/** RTF source as a flat token list. Every input lexes; there is no syntax error. */
const rtfTokens = Compiler.jit(Parser.repeat(rtfToken));

// ============================================================================
// Interpreter
// ============================================================================

const fail = (reason: string, code: ParseErrorCode = "MalformedText"): never => {
  throw new DocumentParseError({ format: "rtf", reason, code: Option.some(code) });
};

/** What an RTF source holds: its blocks, the kind of each thing left out, and how many of its notes are endnotes. */
interface Parsed {
  readonly blocks: ReadonlyArray<Block>;
  readonly skipped: ReadonlyArray<string>;
  readonly endnotes: number;
  readonly resources: Resources;
  readonly meta: Meta;
}

type WordHandler = (state: State, on: boolean, n?: number) => void;

/** A paragraph property, which a skipped destination's paragraphs keep to themselves. */
const paraProperty =
  (set: (count: number) => void): WordHandler =>
  (state, _, count = 0) => {
    if (!state.skip) set(count);
  };

/**
 * Parse RTF source into a sequence of prose blocks. `binary` marks source
 * decoded from bytes, whose 8-bit characters are code-page bytes.
 */
const parseRtf = (rtf: string, binary: boolean): Parsed => {
  const skipped: Array<string> = [];
  const source = rtf.replace(/^\ufeff/, "").trimStart();
  if (!source.startsWith("{\\rtf"))
    fail("Not an RTF document: expected it to start with {\\rtf", "WrongFormat");

  let para = new ParagraphInlines();
  let pendingText = "";
  let pendingLook: Look = plainLook;

  // the paper's width and margins, in twips, by control word
  const page = { paperw: 12240, margl: 1800, margr: 1800 };
  const textWidth = (): number => {
    const width = page.paperw - page.margl - page.margr;
    return width > 0 ? width : 8640;
  };
  let tables = new TableStack(textWidth);
  const lists = new ListTables();
  // the list item the paragraph is the rest of, after a page break in it
  let begunItem = Option.none<ListEntry>();
  const shapes: Array<Shape> = [];
  // the text boxes being read, the innermost last, and the blocks of those
  // the current paragraph is the anchor of
  const anchors: Array<Anchor> = [];
  let boxed: ReadonlyArray<Block> = [];
  let endnotes = 0;
  const media = new MediaBag();
  const info = new InfoReader((text) => decoderFor(documentCodePage)(text));
  // whether a note's own number was just read: the space after it is no part of the note's text
  let isAfterMark = false;
  // whether a `\*` has been read, and the word after it not yet
  let starred = false;

  let bookmarkName = "";
  // the bookmarks that links in the document go to
  const linked = new Set(
    globalThis.Array.from(source.matchAll(/\\\\l\s+"([^"]*)"/g), ([, name]) => name ?? ""),
  );

  // code pages: the document's (\ansicpg), and each font's (\fcharset, \cpg)
  let documentCodePage = 1252;
  let defaultFont = Option.none<number>();
  let fontDef = Option.none<Font>();
  const fonts = new Map<number, Font>();
  // bytes waiting to be decoded together, so double-byte characters combine
  let bytes: number[] = [];

  const stack: State[] = [
    {
      ...plainFormat,
      skip: false,
      hidden: false,
      deleted: false,
      font: Option.none(),
      uc: 1,
      fontTable: false,
      styleDef: Option.none(),
      nestedRow: false,
      shape: Option.none(),
      unicodeTwin: false,
      listTable: Option.none(),
      numbering: Option.none(),
      field: Option.none(),
      isInstruction: false,
      bookmark: Option.none(),
      picture: Option.none(),
      isDigits: false,
      properties: Option.none(),
      property: Option.none(),
      object: Option.none(),
      info: Option.none(),
      math: Option.none(),
    },
  ];
  const top = (): State => stack[stack.length - 1]!;
  const isShown = (state: State): boolean => !state.skip && !state.hidden && !state.deleted;
  const visible = (): boolean => isShown(top());
  /** Whether text here is of a destination that is not read as text. */
  const isSkipped = (): boolean => top().skip && Option.isNone(top().math);
  /** What the text here is in of an equation that is shown, which no other destination in it is. */
  const mathHere = (): Option.Option<MathGroup> => {
    const { math, hidden, deleted } = top();
    return hidden || deleted ? Option.none() : math;
  };

  const styles = new Map<number, Style>();
  let props = plainParagraph();
  const styleOf = (count: number): Style => {
    let style = styles.get(count);
    if (style === undefined)
      styles.set(
        count,
        (style = {
          list: Option.none(),
          name: "",
          outlineLevel: Option.none(),
          format: { ...plainFormat },
        }),
      );
    return style;
  };
  const styleName = (style: Style): string => style.name.replace(/;\s*$/, "").trim();
  /** The heading level of the current paragraph: its own outline level, else its style's. */
  const paraHeading = (): Option.Option<number> => {
    if (Option.isSome(props.outline)) return headingLevel(props.outline.value);
    const style = styles.get(props.style);
    if (style === undefined) return Option.none();
    if (Option.isSome(style.outlineLevel)) return headingLevel(style.outlineLevel.value);
    const named = /^heading\s*([1-9])$/i.exec(styleName(style));
    return named === null ? Option.none() : headingLevel(Number(named[1]) - 1);
  };

  const activeFont = (): Option.Option<Font> =>
    Option.flatMap(
      Option.orElse(top().font, () => defaultFont),
      (font) => Option.fromUndefinedOr(fonts.get(font)),
    );
  const codePage = (): number => {
    const font = Option.getOrUndefined(activeFont());
    return font?.cpg ?? font?.charset ?? documentCodePage;
  };
  /** The symbol font the text is in, if it is in one. */
  const activeSymbols = (): Option.Option<SymbolFont> => {
    const font = Option.getOrUndefined(activeFont());
    if (font?.isSymbol !== true) return Option.none();
    return (font.symbols ??= symbolFont(font.name.replace(/;.*$/s, "")));
  };
  /** Source text as Unicode, which in a symbol font has codes of its own. */
  const inFont = (text: string): string =>
    Option.match(activeSymbols(), { onNone: () => text, onSome: (font) => symbolText(font, text) });

  const flushText = (): void => {
    if (pendingText !== "") {
      para.push(styledText(pendingText, pendingLook));
      pendingText = "";
    }
  };
  /** The paragraph's content so far, which is then empty. */
  const takeContent = (): ReadonlyArray<Inline> => {
    flushBytes();
    flushText();
    return para.take();
  };
  const isListed = (): boolean => Option.isSome(props.list) || Option.isSome(props.numbering);
  /** The paragraph's place in a list, if it is an item of one: call it once a paragraph, as it counts them. */
  const nextItem = (heading: Option.Option<number>): Option.Option<ListEntry> => {
    const entry = Option.flatMap(props.list, (list) =>
      lists.next(list, props.listLevel, props.indent),
    );
    if (Option.isNone(entry))
      return Option.flatMap(props.numbering, (numbering) => numbering.entry(props.indent));
    // a heading whose style numbers it is no item, though it counts
    const style = styles.get(props.style);
    return Option.isSome(heading) &&
      Option.getOrUndefined(style?.list ?? Option.none()) === Option.getOrUndefined(props.list)
      ? Option.none()
      : entry;
  };
  /** End a paragraph that is no list item, or go on with one that is. */
  const placePara = (
    place: Placement,
    content: ReadonlyArray<Inline>,
    heading: Option.Option<number>,
  ): void => {
    if (Array.isReadonlyArrayEmpty(content)) {
      tables.paragraph(place, Option.none());
      return;
    }
    const style = styles.get(props.style);
    if (Option.isSome(heading))
      tables.paragraph(
        place,
        Option.some(new Header({ level: heading.value, ...headingParts(content) })),
      );
    else if (style !== undefined && styleName(style).toLowerCase() === "caption")
      tables.caption(place, new Para({ content }));
    else tables.paragraph(place, Option.some(new Para({ content })));
  };
  /**
   * End the paragraph: its block, if it has any content, and the text boxes
   * anchored in it. At a paragraph's or cell's mark (`isMarked`) a list item
   * is one even without content.
   */
  const flushPara = (depth = props.depth, isMarked = false): void => {
    const content = takeContent();
    const heading = paraHeading();
    const isItem = Option.isNone(begunItem) && (isMarked || Array.isReadonlyArrayNonEmpty(content));
    const entry = isItem ? nextItem(heading) : Option.none<ListEntry>();
    const indent = Option.match(
      Option.orElse(entry, () => begunItem),
      {
        onNone: () => indentOf(props.indent),
        onSome: (item) => item.indent,
      },
    );
    const place: Placement = { depth, align: props.align, indent };
    if (Option.isNone(entry)) placePara(place, content, heading);
    else
      tables.item(
        place,
        entry.value,
        Option.match(heading, {
          onNone: () => new Plain({ content }),
          onSome: (level) => new Header({ level, ...headingParts(content) }),
        }),
      );
    begunItem = isMarked ? Option.none() : Option.orElse(entry, () => begunItem);
    for (const block of boxed) tables.paragraph(place, Option.some(block));
    boxed = [];
  };
  /** Whether the paragraph has any content, or is the anchor of any. */
  const hasContent = (): boolean => {
    flushBytes();
    flushText();
    return !para.isEmpty || Array.isReadonlyArrayNonEmpty(boxed);
  };
  const append = (raw: string): void => {
    const text = isAfterMark ? raw.replace(/^[ \t]/, "") : raw;
    isAfterMark = false;
    if (text === "") return;
    // a heading style's own look (repeated inline for readers that ignore styles) is the heading's
    const style = Option.isSome(paraHeading()) ? styles.get(props.style) : undefined;
    const look = lookOf(top(), style?.format ?? plainLook);
    if (para.isLinkLook) look.underline = false;
    if (pendingText !== "" && !sameLook(look, pendingLook)) flushText();
    if (pendingText === "") pendingLook = look;
    pendingText += text;
  };
  const emit = (text: string): void => {
    const math = mathHere();
    if (Option.isSome(math)) mathText(math.value, text);
    else if (visible() && text !== "") append(text);
  };
  const flushBytes = (): void => {
    if (Array.isReadonlyArrayEmpty(bytes)) return;
    const decoded = Option.match(activeSymbols(), {
      onNone: () => decoderFor(codePage())(Uint8Array.from(bytes)),
      onSome: (font) => symbolText(font, String.fromCharCode(...bytes)),
    });
    bytes = [];
    emit(decoded);
  };
  const pushText = (text: string): void => {
    if (isSkipped()) {
      skippedText(text);
      return;
    }
    flushBytes();
    emit(text);
  };
  const pushByte = (byte: number): void => {
    if (visible() || Option.isSome(mathHere())) bytes.push(byte);
  };
  /** Whether the buffered bytes end with a lead byte that still needs its trail byte. */
  const awaitingTrailByte = (): boolean => {
    const cp = codePage();
    let index = 0;
    while (index < bytes.length) index += isLeadByte(cp, bytes[index]!) ? 2 : 1;
    return index > bytes.length;
  };

  /** A control word inside the stylesheet: style numbers, outline levels and character formatting. */
  const styleSheetWord = (state: State, word: string, on: boolean, count?: number) => {
    if (word === "stylesheet") {
      state.skip = true;
      state.styleDef = Option.some(0);
    } else if (word === "s") state.styleDef = Option.some(count ?? 0);
    // character, table and section styles are not paragraph styles
    else if (word === "cs" || word === "ts" || word === "ds") state.styleDef = Option.some(-1);
    else if (Option.isNone(state.styleDef)) return;
    else if (word === "outlinelevel")
      styleOf(state.styleDef.value).outlineLevel = Option.some(count ?? 0);
    else if (word === "ls") styleOf(state.styleDef.value).list = Option.fromUndefinedOr(count);
    else CHARACTER_WORDS[word]?.(styleOf(state.styleDef.value).format, on, count);
  };

  /** A control word inside the font table: each font's number and code page. */
  const fontTableWord = (state: State, word: string, count?: number) => {
    if (word === "f" && count !== undefined) {
      const font: Font = { name: "", isSymbol: false };
      fonts.set(count, font);
      fontDef = Option.some(font);
    }
    // a group in a font is not its name
    if (word === "panose" || word === "falt" || word === "fname") state.fontTable = false;
    if (Option.isNone(fontDef) || count === undefined) return;
    const font = fontDef.value;
    if (word === "cpg") font.cpg = count;
    else if (word === "fcharset") {
      font.isSymbol = count === SYMBOL_CHARSET;
      const charset = HashMap.get(CHARSET_CODE_PAGES, count);
      if (Option.isSome(charset)) font.charset = charset.value;
    }
  };

  /** `\uN`: a signed 16-bit UTF-16 code unit; returns the fallback characters to skip. */
  const unicodeWord = (state: State, param: string, count?: number): number => {
    // negative values are N + 65536; surrogate pairs (two `\u`s) combine in the string itself
    if (count === undefined) return 0;
    if (!Number.isInteger(count) || count < -32768 || count > 65535)
      fail(`\\u parameter out of range: ${param}`);
    if (count !== 0) pushText(inFont(String.fromCharCode(count < 0 ? count + 65536 : count)));
    return state.uc;
  };

  /** A control word inside the list tables. */
  const listTableWord = (state: State, word: string, param: string, count?: number): number => {
    if (word === "u") {
      if (Option.contains(state.listTable, "text") && count !== undefined)
        lists.character(count < 0 ? count + 65536 : count);
      return state.uc;
    }
    if (word === "uc") state.uc = Math.max(0, count ?? 1);
    else if (word === "leveltext") state.listTable = Option.some("text");
    else if (word === "levelnumbers" || word === "listname") state.listTable = Option.some("words");
    lists.word(word, param === "" ? 0 : Number(param));
    return 0;
  };

  /** A control word inside a paragraph's own numbering. */
  const numberingWord = (state: State, word: string, count?: number): void => {
    if (word === "pntxtb") state.numbering = Option.some("before");
    else if (word === "pntxta") state.numbering = Option.some("after");
    else if (Option.isSome(props.numbering)) props.numbering.value.word(word, count ?? 0);
  };

  /** A page, column or section break: a paragraph break at least, as the profile has none of them. */
  const breakPage: WordHandler = (state) => {
    if (!state.skip) flushPara();
  };
  const isRow = (state: State): boolean => !state.skip || state.nestedRow;
  /** The depth of the table a mark or a row's properties are for: the outermost, or the paragraph's own. */
  const nestedDepth = (): number => Math.max(2, props.depth);
  const cellMark =
    (depth: () => number): WordHandler =>
    (state) => {
      if (state.skip) return;
      // a paragraph with no text of its own only gives the cell its alignment
      if (hasContent() || isListed()) flushPara(depth(), true);
      tables.endCell(depth(), props.align);
      if (props.depth === 0) {
        props.depth = 1;
        props.impliedDepth = true;
      }
    };
  const rowMark =
    (depth: () => number): WordHandler =>
    (state) => {
      if (!isRow(state)) return;
      if (hasContent()) flushPara(tables.isInRow(depth()) ? depth() : props.depth);
      tables.endRow(depth());
      if (props.impliedDepth) {
        props.depth = 0;
        props.impliedDepth = false;
      }
    };
  const rowProperty =
    (word: string): WordHandler =>
    (state, on, count = 0) => {
      if (isRow(state)) tables.define(state.nestedRow ? nestedDepth() : 1, word, count, on);
    };
  const isInShown = (): boolean => {
    const outer = stack[stack.length - 2];
    return outer !== undefined && isShown(outer);
  };
  /** A shape (`\shp`, or Word 6's `\do`): only the text of its text box is read. */
  const startShape: WordHandler = (state) => {
    state.skip = true;
    // one of a group of shapes is part of the group
    const isInGroup = Option.isSome(state.shape);
    if (!isInShown() && !isInGroup) return;
    const shape: Shape = {
      content: Option.match(state.shape, {
        onNone: () => ({ isRead: false }),
        onSome: ({ content }) => content,
      }),
      properties: new DrawingProperties(),
      picture: Option.none(),
    };
    if (!isInGroup) shapes.push(shape);
    state.shape = Option.some(shape);
    state.properties = Option.some(shape.properties);
  };
  /** Content that the paragraph is the anchor of, which is read as a document of its own up to the group's end. */
  const startAnchored = (state: State, isNote: boolean): void => {
    Object.assign(state, plainFormat, {
      skip: false,
      font: Option.none(),
      shape: Option.none(),
      picture: Option.none(),
      properties: Option.none(),
      property: Option.none(),
      object: Option.none(),
    });
    flushText();
    anchors.push({ isNote, depth: stack.length, para, props, tables, begunItem, boxed });
    para = new ParagraphInlines();
    props = plainParagraph();
    begunItem = Option.none();
    tables = new TableStack(textWidth);
    boxed = [];
  };
  /** The text of a shape's text box. */
  const startTextBox: WordHandler = (state) => {
    if (Option.isNone(state.shape)) return;
    state.shape.value.content.isRead = true;
    startAnchored(state, false);
  };
  /** A footnote, or an endnote. One in another goes after its paragraph, as Word has no such notes. */
  const startNote: WordHandler = (state) => {
    state.skip = true;
    if (isInShown()) startAnchored(state, !anchors.some(({ isNote }) => isNote));
  };
  /** End the text boxes and notes the group that has just closed was in, or every one. */
  const endAnchored = (depth: number): void => {
    for (let anchor = anchors.at(-1); anchor !== undefined; anchor = anchors.at(-1)) {
      if (anchor.depth <= depth) return;
      flushPara();
      const content = tables.end();
      boxed = anchor.isNote ? anchor.boxed : [...anchor.boxed, ...content];
      anchors.pop();
      ({ para, props, tables, begunItem } = anchor);
      if (anchor.isNote && Array.isReadonlyArrayNonEmpty(content)) para.push(new Note({ content }));
    }
  };
  const pict: WordHandler = (state) => {
    const isShapes = Option.contains(state.property, "value");
    state.skip = true;
    // a shape's own picture is the value of one of its properties, which is not shown
    if (
      !isInShown() &&
      !(isShapes && Option.exists(state.properties, ({ name }) => name === "pib"))
    )
      return;
    const picture = new PictureReader();
    state.picture = Option.some(picture);
    state.isDigits = true;
    state.properties = Option.some(picture.properties);
    state.property = Option.none();
  };
  /** The group of a picture has closed: it is an image, or its shape's. */
  const endPicture = (picture: PictureReader, shape: Option.Option<Shape>): void => {
    const { file } = picture;
    if (Option.isNone(file)) {
      if (Option.isNone(shape)) skipped.push("pictures");
      return;
    }
    const url = media.add(file.value);
    if (Option.isSome(shape)) shape.value.picture = Option.some([picture, url]);
    else para.push(picture.image(url, Option.none()));
  };
  /** The group of a shape has closed: its picture goes where it is anchored. */
  const endShape = (shape: Shape): void => {
    if (Option.isNone(shape.picture)) return;
    const [picture, url] = shape.picture.value;
    shape.content.isRead = true;
    para.push(picture.image(url, Option.some(shape.properties)));
  };
  /** What the group that has just closed was, which goes in the paragraph now. */
  const endGroup = (closed: State, outer: State): void => {
    if (Option.isSome(closed.math) && Option.isNone(outer.math))
      for (const equation of equationsOf(closed.math.value)) para.push(equation);
    if (Option.isSome(closed.bookmark)) endBookmarkName(closed.bookmark.value);
    for (const picture of endedWith(closed.picture, outer.picture))
      endPicture(picture, closed.shape);
    for (const shape of endedWith(closed.shape, outer.shape)) endShape(shape);
    if (Option.exists(closed.object, ({ hasResult }) => !hasResult) && Option.isNone(outer.object))
      skipped.push("embedded objects");
  };
  /** What a `SYMBOL` field shows: a character of its font, or of the font the text is in. */
  const symbolOf = ({ code, font, isUnicode }: SymbolField): string =>
    Option.getOrElse(
      Option.flatMap(Option.match(font, { onNone: activeSymbols, onSome: symbolFont }), (symbols) =>
        symbolCharacter(symbols, code),
      ),
      () =>
        isUnicode || code > 0xff
          ? String.fromCharCode(code)
          : decoderFor(documentCodePage)(Uint8Array.of(code)),
    );
  /** The result of a field, which is the text of a link if the field is one. */
  const startResult: WordHandler = (state) => {
    const picture = Option.flatMap(state.field, ({ instruction }) => pictureField(instruction));
    if (Option.isSome(picture) && isShown(state)) para.startPicture(picture.value, stack.length);
    const symbol = Option.flatMap(state.field, ({ instruction }) => symbolField(instruction));
    // its result may be empty, as Word works it out
    if (Option.isSome(symbol) && isShown(state)) {
      pushText(symbolOf(symbol.value));
      state.skip = true;
    }
    const target = Option.flatMap(state.field, ({ instruction }) => hyperlinkField(instruction));
    if (Option.isSome(target) && isShown(state))
      para.startLink(target.value, stack.length, state.underline);
  };
  const bookmarkWord =
    (end: "start" | "end"): WordHandler =>
    (state) => {
      state.skip = true;
      if (!isInShown()) return;
      state.bookmark = Option.some(end);
      bookmarkName = "";
    };
  /** The group of a bookmark's name has closed. Hidden ones (`_GoBack`) are kept only where a link goes to them. */
  const endBookmarkName = (end: "start" | "end"): void => {
    const name = bookmarkName.trim();
    if (name === "" || (name.startsWith("_") && !linked.has(name))) return;
    flushBytes();
    flushText();
    if (end === "start") para.startBookmark(name);
    else para.endBookmark(name);
  };
  const alignment = (align: Option.Option<Align>): WordHandler =>
    paraProperty(() => {
      props.align = align;
    });
  const pageSize = (word: keyof typeof page): WordHandler =>
    paraProperty((count) => {
      page[word] = count;
    });
  const codePageWord =
    (cp: number): WordHandler =>
    () => {
      documentCodePage = cp;
    };
  /** The body's control words; any other is ignored, or skipped as a destination. */
  const BODY_WORDS = HashMap.fromIterable<string, WordHandler>(
    Record.toEntries<string, WordHandler>({
      par: (state) => {
        if (!state.skip) flushPara(props.depth, true);
      },
      sect: breakPage,
      page: breakPage,
      column: breakPage,
      cell: cellMark(() => 1),
      nestcell: cellMark(nestedDepth),
      row: rowMark(() => 1),
      nestrow: rowMark(nestedDepth),
      ...Object.fromEntries(ROW_PROPERTIES.map((word) => [word, rowProperty(word)])),
      nesttableprops: (state) => {
        state.skip = true;
        state.nestedRow = stack[stack.length - 2]?.skip === false;
      },
      // character formatting persists
      pard: paraProperty(() => {
        props = plainParagraph();
      }),
      intbl: paraProperty(() => {
        props.depth = Math.max(1, props.depth);
        props.impliedDepth = false;
      }),
      itap: paraProperty((count) => {
        // deeper than any document read is allowed to nest
        props.depth = Math.min(Math.max(0, count), DEFAULT_MAX_NESTING_DEPTH);
        props.impliedDepth = false;
      }),
      ql: alignment(Option.none()),
      qj: alignment(Option.none()),
      qc: alignment(Option.some("center")),
      qr: alignment(Option.some("right")),
      paperw: pageSize("paperw"),
      margl: pageSize("margl"),
      margr: pageSize("margr"),
      // no section properties are modelled
      sectd: () => {},
      li: paraProperty((count) => {
        props.indent = count;
      }),
      ls: paraProperty((count) => {
        props.list = Option.some(count);
      }),
      ilvl: paraProperty((count) => {
        props.listLevel = count;
      }),
      pn: (state) => {
        state.skip = true;
        if (!isInShown()) return;
        state.numbering = Option.some("words");
        props.numbering = Option.some(new ParagraphNumbering());
      },
      listtable: (state) => {
        state.skip = true;
        state.listTable = Option.some("words");
      },
      listoverridetable: (state) => {
        state.skip = true;
        state.listTable = Option.some("words");
      },
      s: paraProperty((count) => {
        props.style = count;
      }),
      outlinelevel: paraProperty((count) => {
        props.outline = Option.some(count);
      }),
      plain: (state) => {
        Object.assign(state, plainFormat, { hidden: false, deleted: false, font: Option.none() });
      },
      line: () => {
        if (!visible()) return;
        flushBytes();
        flushText();
        para.push(new LineBreak());
      },
      tab: () => pushText("\t"),
      ...CHARACTER_WORDS,
      v: (state, on) => {
        state.hidden = on;
      },
      deleted: (state, on) => {
        state.deleted = on;
      },
      f: (state, _, count) => {
        state.font = Option.fromUndefinedOr(count);
      },
      deff: (_, __, count) => {
        defaultFont = Option.fromUndefinedOr(count);
      },
      ansi: codePageWord(1252),
      mac: codePageWord(10000),
      pc: codePageWord(437),
      pca: codePageWord(850),
      ansicpg: (_, __, count) => {
        if (count !== undefined) documentCodePage = count;
      },
      uc: (state, _, count) => {
        if (count !== undefined && count >= 0) state.uc = count;
      },
      field: (state) => {
        state.field = Option.some({ instruction: "" });
      },
      fldinst: (state) => {
        state.skip = true;
        state.isInstruction = isInShown();
      },
      fldrslt: startResult,
      bkmkstart: bookmarkWord("start"),
      bkmkend: bookmarkWord("end"),
      footnote: startNote,
      ftnalt: (state) => {
        if (!state.skip) endnotes += 1;
      },
      chftn: () => {
        isAfterMark = visible() && anchors.at(-1)?.isNote === true && !hasContent();
      },
      pict,
      // the picture, whose twin `nonshppict` is for older readers
      shppict: (state) => {
        state.skip = !isInShown();
      },
      sp: (state) => {
        if (Option.isSome(state.properties)) state.properties.value.name = "";
      },
      sn: (state) => {
        state.property = Option.some("name");
      },
      sv: (state) => {
        state.property = Option.some("value");
      },
      object: (state) => {
        state.skip = true;
        if (isInShown()) state.object = Option.some({ hasResult: false });
      },
      // what an object looks like
      result: (state) => {
        if (Option.isNone(state.object)) return;
        state.object.value.hasResult = true;
        state.object = Option.none();
        state.skip = false;
      },
      shp: startShape,
      shpgrp: startShape,
      do: startShape,
      shptxt: startTextBox,
      dptxbxtext: startTextBox,
      // the shape again, for readers without shapes
      shprslt: (state) => {
        state.skip = true;
        state.shape = Option.none();
      },
      upr: (state) => {
        state.unicodeTwin = !state.skip;
        state.skip = true;
      },
      ud: (state) => {
        state.skip = !state.unicodeTwin;
        state.unicodeTwin = false;
      },
      info: (state) => {
        state.skip = true;
        if (isInShown()) state.info = Option.some({ kind: "info", key: "" });
      },
      generator: (state) => {
        state.skip = true;
        if (isInShown()) state.info = Option.some(info.start("creator"));
      },
      fonttbl: (state) => {
        state.skip = true;
        state.fontTable = true;
      },
    }),
  );

  /** Record a destination whose content is left out, unless the group around it is not shown either. */
  const noteSkipped = (word: string): void => {
    const kind = HashMap.get(SKIPPED_CONTENT, word);
    if (Option.isSome(kind) && isInShown()) skipped.push(kind.value);
  };

  /** Whether a control word starts an equation, or is in one: an element of it, or a look of its text. */
  const equationWord = (state: State, word: string, on: boolean, count?: number): boolean => {
    if (Option.isNone(state.math)) {
      if (!isEquation(word) || !isInShown()) return false;
      state.skip = true;
      state.math = Option.some(startEquation(word));
      return true;
    }
    if (word === "v") state.hidden = on;
    else if (word === "deleted") state.deleted = on;
    else if (word === "uc") state.uc = Math.max(0, count ?? 1);
    else if (word === "f") state.font = Option.fromUndefinedOr(count);
    else state.math = Option.some(mathWord(state.math.value, word, count));
    return true;
  };

  /** Handle a control word. Returns the number of fallback characters to skip. */
  const handleControlWord = (word: string, param: string): number => {
    const on = param !== "0";
    const currentUndefined = param === "" ? undefined : Number(param);
    const state = top();
    if (starred && !STYLE_WORDS.includes(word)) {
      state.skip = true;
      state.isDigits = false;
    }
    starred = false;
    if (Option.isSome(state.styleDef) || word === "stylesheet") {
      styleSheetWord(state, word, on, currentUndefined);
      return 0;
    }
    if (state.fontTable) {
      fontTableWord(state, word, currentUndefined);
      return 0;
    }
    if (Option.isSome(state.listTable)) return listTableWord(state, word, param, currentUndefined);
    if (Option.isSome(state.numbering)) {
      numberingWord(state, word, currentUndefined);
      return 0;
    }
    if (Option.isSome(state.picture)) state.picture.value.word(word, currentUndefined);
    if (Option.isSome(state.info))
      state.info = Option.some(info.word(state.info.value, word, currentUndefined));
    const special = HashMap.get(SPECIAL_CHARACTERS, word);
    if (Option.isSome(special)) {
      pushText(special.value);
      return 0;
    }
    if (word === "u") return unicodeWord(state, param, currentUndefined);
    if (equationWord(state, word, on, currentUndefined)) return 0;
    noteSkipped(word);
    const handler = HashMap.get(BODY_WORDS, word);
    if (Option.isSome(handler)) handler.value(state, on, currentUndefined);
    else if (DESTINATIONS.has(word)) state.skip = true;
    return 0;
  };

  /** Text of a picture or shape: a picture's digits, or a property's name or value. */
  const drawingText = (text: string): void => {
    const { picture, isDigits, properties, property } = top();
    if (isDigits) {
      if (Option.isSome(picture)) picture.value.digits(text);
    } else if (Option.isSome(properties) && Option.isSome(property)) {
      if (property.value === "name") properties.value.name += text.trim();
      else properties.value.value(text);
    }
  };

  /** Text that is no part of the body: of a field's instruction, a bookmark's name or what is around a list's numbers. */
  const skippedText = (text: string): void => {
    const { listTable, numbering, field, isInstruction, bookmark, info: group } = top();
    if (Option.isSome(group)) info.text(group.value, text);
    if (isInstruction && Option.isSome(field)) field.value.instruction += text;
    if (Option.isSome(bookmark)) bookmarkName += text;
    drawingText(text);
    if (Option.contains(listTable, "text"))
      for (let index = 0; index < text.length; index++) lists.character(text.charCodeAt(index));
    else if (
      Option.isSome(numbering) &&
      numbering.value !== "words" &&
      Option.isSome(props.numbering)
    )
      props.numbering.value.text(text, numbering.value);
  };

  /** A run of source text in a destination. A property's may be bytes, and the second of a pair may be ASCII. */
  const skippedRun = (text: string): void => {
    const { info: property } = top();
    if (Option.isNone(property)) {
      skippedText(text);
      return;
    }
    for (const character of text)
      if (character < "\x80" || binary) info.byte(property.value, character.charCodeAt(0));
      else info.text(property.value, character);
  };

  /** A run of source text (after any `\uN` fallback is skipped). */
  const textRun = (raw: string): void => {
    let text = raw;
    // a style's name, inside the stylesheet
    const def = top().styleDef;
    if (Option.isSome(def)) {
      styleOf(def.value).name += text;
      return;
    }
    if (isSkipped()) {
      if (top().fontTable && Option.isSome(fontDef)) fontDef.value.name += text;
      skippedRun(text);
      return;
    }
    // a double-byte character's trail byte may be written literally: `\'83e`
    if (awaitingTrailByte()) {
      pushByte(text.charCodeAt(0));
      text = text.slice(1);
    }
    if (!binary) {
      pushText(inFont(text));
      return;
    }
    for (const run of text.match(/[\x80-\xff]+|[^\x80-\xff]+/g) ?? []) {
      if (run.charCodeAt(0) >= 0x80)
        for (let index = 0; index < run.length; index++) pushByte(run.charCodeAt(index));
      else pushText(inFont(run));
    }
  };

  // the lexer accepts any input, so this never falls back
  const tokens = Result.getOrElse(Parser.parse(rtfTokens, source), () => []);
  // after \uN, the next \ucN characters are its ANSI fallback and are skipped;
  // a \'hh escape, control word or control symbol counts as one character
  let fallback = 0;

  /** Skip what remains of a `\uN` fallback at the start of a text run. */
  const skipFallback = (text: string): string => {
    const smallest = Math.min(fallback, text.length);
    fallback -= smallest;
    return text.slice(smallest);
  };

  const symbol = (sym: string): void => {
    const text = HashMap.get(SYMBOL_TEXT, sym);
    if (Option.isSome(text)) pushText(text.value);
    else if (sym === "*") starred = true;
    // other control symbols (\| formula, \: index subentry, ...) have no text
  };

  /** Binary data: a picture's, as any other, an object's, is left out. */
  const binaryData = (data: string): void => {
    const { isDigits, picture } = top();
    if (isDigits && Option.isSome(picture)) picture.value.bytes(data);
  };

  const closeGroup = (): void => {
    const closed = stack.pop();
    if (closed !== undefined && Array.isReadonlyArrayNonEmpty(stack)) endGroup(closed, top());
    para.endGroups(stack.length);
    endAnchored(stack.length);
  };

  /** A token that is not text: a group boundary, escape, control word or symbol. */
  const control = (token: Exclude<RtfToken, { readonly _tag: "Text" | "Newline" }>): void => {
    const group = Predicate.isTagged(token, "Open") || Predicate.isTagged(token, "Close");
    if (group) fallback = 0; // a group boundary ends a fallback
    else if (fallback > 0) {
      fallback--;
      return;
    }
    if (Predicate.isTagged(token, "Hex")) {
      const { info: property } = top();
      if (Option.isSome(property)) info.byte(property.value, token.byte);
      else if (isSkipped()) skippedText(String.fromCharCode(token.byte));
      else pushByte(token.byte);
      return;
    }
    flushBytes();
    if (group) flushText();
    if (Predicate.isTagged(token, "Open")) stack.push(cloneState(top()));
    else if (Predicate.isTagged(token, "Close")) closeGroup();
    else if (Predicate.isTagged(token, "Word"))
      fallback = handleControlWord(token.word, token.param);
    else if (Predicate.isTagged(token, "Symbol")) symbol(token.symbol);
    else if (Predicate.isTagged(token, "Bin")) binaryData(token.data);
  };

  for (const token of tokens) {
    if (Predicate.isTagged(token, "Text")) {
      const text = skipFallback(token.text);
      if (text !== "") textRun(text);
    } else if (!Predicate.isTagged(token, "Newline")) {
      // raw line breaks in RTF source are insignificant
      control(token);
      // the outermost group has closed: anything after it is not part of the document
      if (stack.length === 1) break;
    }
  }
  endAnchored(0);
  flushPara();
  const blocks = tables.end();
  for (const { content } of shapes) if (!content.isRead) skipped.push("shapes");
  return { blocks, skipped, endnotes, resources: media.resources, meta: info.meta };
};

/** Read RTF content into a document; a failure is a `DocumentParseError`. */
const readRtf = (input: Content): Effect.Effect<Doc<RtfFeature>, DocumentParseError> =>
  Effect.try({
    try: () => {
      const { blocks, skipped, endnotes, resources, meta } = Predicate.isTagged(input, "Text")
        ? parseRtf(input.text, false)
        : parseRtf(latin1(input.bytes), true);
      return {
        doc: trustAs<RtfFeature>(document(blocks, meta, resources)),
        diagnostics: [...skippedContent("rtf", skipped), ...endnoteDiagnostics("rtf", endnotes)],
      };
    },
    catch: (cause) =>
      cause instanceof DocumentParseError
        ? cause
        : new DocumentParseError({
            format: "rtf",
            reason: `Failed to read rtf: ${String(cause)}`,
            cause,
          }),
  }).pipe(
    Effect.tap(({ doc }) => limitNestingDepth("rtf", doc)),
    Effect.flatMap(({ doc, diagnostics }) => Effect.as(logDiagnostics(diagnostics), doc)),
  );

/** Create an RTF Reader. */
export const makeRtfReader = (): Reader<RtfFeature> =>
  makeReader({ format: "rtf", profile: Rtf, readStream: Option.none(), read: readRtf });

/** An RTF reader, as a service: a program that depends on it can have one provided. */
export class RtfReader extends Context.Service<RtfReader, Reader<RtfFeature>>()(
  "@thomasfosterau/effect-document/RtfReader",
) {
  /** The RTF reader with its default options. */
  static readonly layer = Layer.sync(RtfReader, () => makeRtfReader());
}
