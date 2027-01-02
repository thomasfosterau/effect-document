/**
 * The RTF Reader: RTF text -> a prose document in the RTF profile.
 *
 * An effect-parse lexer splits the source into groups, control words, control
 * symbols, hex escapes, `\bin` data and text; a small interpreter then tracks
 * character formatting through groups (`{ }`), turns `\par` into paragraphs
 * and formatted text into runs (Str wrapped in Emph/Strong/Underline/
 * Strikeout), and skips destination groups it doesn't model (font/colour
 * tables, footnotes, field instructions, `\*` destinations). Cells and rows go
 * through a `TableStack`, which makes tables of them. From the
 * stylesheet it reads only which paragraph styles are headings, so `\sN` and
 * `\outlinelevelN` paragraphs become `Header`s.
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
  Emph,
  Header,
  type Inline,
  LineBreak,
  Para,
  str,
  Strikeout,
  Strong,
  Underline,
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
import { skippedContent } from "../io/skipped.ts";
import { limitNestingDepth } from "../io/reader.ts";
import { DEFAULT_MAX_NESTING_DEPTH } from "../schema/depth.ts";
import { Rtf, type RtfFeature } from "./profile.ts";
import type { Align } from "./table.ts";
import { TableStack } from "./tableStack.ts";

interface Fmt {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

interface State extends Fmt {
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
}

/** The properties of a paragraph, which hold until `\pard`. */
interface ParagraphProperties {
  /** Its style (`\sN`) and outline level. */
  style: number;
  outline: Option.Option<number>;
  align: Option.Option<Align>;
  /** How many tables it is in (`\intbl`, `\itapN`). */
  depth: number;
  /** Whether only a `\cell` before it says it is in a table: true until the row ends. */
  impliedDepth: boolean;
}

const plainParagraph = (): ParagraphProperties => ({
  style: 0,
  outline: Option.none(),
  align: Option.none(),
  depth: 0,
  impliedDepth: false,
});

/** A paragraph style, as far as headings need it. */
interface Style {
  name: string;
  outlineLevel: Option.Option<number>;
  bold: boolean;
}

/** A heading level (1-6) from an outline level (0-8; 9 is body text). */
const headingLevel = (outlineLevel: number): Option.Option<number> =>
  outlineLevel < 0 || outlineLevel > 8 ? Option.none() : Option.some(Math.min(6, outlineLevel + 1));

const plainFmt: Fmt = { bold: false, italic: false, underline: false, strike: false };

const cloneState = (state: State): State => ({ ...state });
const fmtEq = (left: Fmt, right: Fmt): boolean =>
  left.bold === right.bold &&
  left.italic === right.italic &&
  left.underline === right.underline &&
  left.strike === right.strike;

const wrapRun = (text: string, fmt: Fmt): Inline => {
  // a lone surrogate from an unpaired `\uN` becomes U+FFFD
  let node: Inline = str(text.toWellFormed());
  if (fmt.italic) node = new Emph({ content: [node] });
  if (fmt.bold) node = new Strong({ content: [node] });
  if (fmt.underline) node = new Underline({ content: [node] });
  if (fmt.strike) node = new Strikeout({ content: [node] });
  return node;
};

/** Destinations whose text never belongs in the body, with or without `\*`. */
const DESTINATIONS = new Set([
  // document tables and metadata
  "fonttbl",
  "colortbl",
  "stylesheet",
  "info",
  "revtbl",
  "pgdsctbl",
  "filetbl",
  "listtable",
  "listoverridetable",
  "rsidtbl",
  "generator",
  "xmlnstbl",
  "themedata",
  "colorschememapping",
  "datastore",
  "latentstyles",
  "mmathPr",
  "operator",
  "company",
  // headers, footers and footnotes
  "header",
  "headerl",
  "headerr",
  "headerf",
  "footer",
  "footerl",
  "footerr",
  "footerf",
  "footnote",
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
  // pictures, objects and shapes
  "pict",
  "object",
  "objdata",
  "nonshppict",
  "shp",
  "shpinst",
  "shprslt",
  // field instructions (the result, `\fldrslt`, is the visible text)
  "fldinst",
  // list numbering text, which is regenerated from the list definition
  "listtext",
  "pntext",
  "pn",
  "pntxta",
  "pntxtb",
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
  ["footnote", "footnotes"],
  ["annotation", "comments"],
  ["pict", "pictures"],
  // the picture, whose `nonshppict` twin is for older readers
  ["shppict", "pictures"],
  ["object", "embedded objects"],
  ["shp", "shapes"],
  ["moMath", "equations"],
  ["moMathPara", "equations"],
);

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
// Code pages
// ============================================================================

/** `\fcharsetN` -> Windows code page. Charsets 1 (default) and 2 (symbol) use the document's. */
const CHARSET_CODE_PAGES = HashMap.make(
  [0, 1252],
  [77, 10000],
  [128, 932],
  [129, 949],
  [134, 936],
  [136, 950],
  [161, 1253],
  [162, 1254],
  [163, 1258],
  [177, 1255],
  [178, 1256],
  [186, 1257],
  [204, 1251],
  [222, 874],
  [238, 1250],
);

/** A Windows code page's WHATWG encoding label, or none if unsupported. */
const codePageLabel = (cp: number): Option.Option<string> => {
  if (cp === 874) {
    return Option.some("windows-874");
  } else if (cp === 932) {
    return Option.some("shift_jis");
  } else if (cp === 936) {
    return Option.some("gbk");
  } else if (cp === 949) {
    return Option.some("euc-kr");
  } else if (cp === 950) {
    return Option.some("big5");
  } else if (cp === 10000) {
    return Option.some("macintosh");
  } else if (cp === 10007) {
    return Option.some("x-mac-cyrillic");
  } else if (cp === 20866) {
    return Option.some("koi8-r");
  } else if (cp === 21866) {
    return Option.some("koi8-u");
  } else if (cp === 54936) {
    return Option.some("gb18030");
  } else if (cp === 65001) {
    return Option.some("utf-8");
  }
  if (cp >= 1250 && cp <= 1258) return Option.some(`windows-${cp}`);
  if (cp >= 28592 && cp <= 28606) return Option.some(`iso-8859-${cp - 28590}`);
  return Option.none();
};

/** Decodes a run of bytes in one code page. */
type Decode = (bytes: Uint8Array) => string;

/**
 * cp1252's 0x80–0x9F, per the WHATWG `windows-1252` index (the five bytes
 * cp1252 leaves undefined, 0x81, 0x8D, 0x8F, 0x90 and 0x9D, map to the C1
 * control of the same value). Every other byte is its Latin-1 code point.
 */
const CP1252_C1 =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Decodes cp1252 by table rather than through `TextDecoder`: Node 22's
 * `TextDecoder("windows-1252")` decodes 0x80–0x9F as Latin-1 C1 controls
 * (`\u0093` for a left double quote) instead of the cp1252 characters, and the
 * packages support Node 22.
 */
const decodeCp1252: Decode = (bytes) =>
  globalThis.Array.from(bytes, (byte) =>
    byte >= 0x80 && byte <= 0x9f ? CP1252_C1.charAt(byte - 0x80) : String.fromCharCode(byte),
  ).join("");

const decoders = new Map<number, Decode>();

/** A decoder for a code page; unsupported ones (437, 850, ...) decode as cp1252. */
const decoderFor = (cp: number): Decode => {
  let decoder = decoders.get(cp);
  if (decoder === undefined) {
    const label = Option.getOrElse(codePageLabel(cp), () => "windows-1252");
    decoder =
      label === "windows-1252"
        ? decodeCp1252
        : Result.getOrElse(
            Result.map(
              // any WHATWG encoding label is accepted at runtime (and an
              // unknown one throws, which falls back to cp1252 below)
              Result.try(() => new TextDecoder(label)),
              (textDecoder): Decode =>
                (bytes) =>
                  textDecoder.decode(bytes),
            ),
            () => decodeCp1252,
          );
    decoders.set(cp, decoder);
  }
  return decoder;
};

/** Whether `byte` starts a two-byte character in a double-byte code page. */
const isLeadByte = (cp: number, byte: number): boolean => {
  if (cp === 932) {
    return (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc);
  } else if (cp === 936 || cp === 949 || cp === 950 || cp === 54936) {
    return byte >= 0x81 && byte <= 0xfe;
  } else {
    return false;
  }
};

/** Bytes as a string of the same char codes: RTF is 7-bit ASCII, so bytes are not UTF-8. */
const latin1 = (bytes: Uint8Array): string => {
  let out = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return out;
};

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
  | { readonly _tag: "Bin" }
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

const BIN: RtfToken = { _tag: "Bin" };
const OPEN: RtfToken = { _tag: "Open" };
const CLOSE: RtfToken = { _tag: "Close" };

/** `\binN` is followed by N raw bytes, which must not be lexed as RTF. */
const controlWordOrBin = Parser.flatMap(controlWord, (token): Parser.Parser<RtfToken> => {
  if (!Predicate.isTagged(token, "Word") || token.word !== "bin") return Parser.succeed(token);
  const count = Math.max(0, Number(token.param || "0"));
  return Parser.as(Parser.alt(Token.take(count), Token.rest), BIN);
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

/** What an RTF source holds: its blocks, and the kind of each thing left out. */
interface Parsed {
  readonly blocks: ReadonlyArray<Block>;
  readonly skipped: ReadonlyArray<string>;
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

  const blocks: Block[] = [];
  let para: Inline[] = [];
  let pendingText = "";
  let pendingFmt: Fmt = plainFmt;

  // the paper's width and margins, in twips, by control word
  const page = { paperw: 12240, margl: 1800, margr: 1800 };
  const tables = new TableStack(blocks, () => {
    const width = page.paperw - page.margl - page.margr;
    return width > 0 ? width : 8640;
  });

  // code pages: the document's (\ansicpg), and each font's (\fcharset, \cpg)
  let documentCodePage = 1252;
  let defaultFont = Option.none<number>();
  let fontDef = Option.none<number>();
  const fontCodePages = new Map<number, { charset?: number; cpg?: number }>();
  // bytes waiting to be decoded together, so double-byte characters combine
  let bytes: number[] = [];

  const stack: State[] = [
    {
      ...plainFmt,
      skip: false,
      hidden: false,
      deleted: false,
      font: Option.none(),
      uc: 1,
      fontTable: false,
      styleDef: Option.none(),
      nestedRow: false,
    },
  ];
  const top = (): State => stack[stack.length - 1]!;
  const isShown = (state: State): boolean => !state.skip && !state.hidden && !state.deleted;
  const visible = (): boolean => isShown(top());

  const styles = new Map<number, Style>();
  let props = plainParagraph();
  const styleOf = (count: number): Style => {
    let style = styles.get(count);
    if (style === undefined)
      styles.set(count, (style = { name: "", outlineLevel: Option.none(), bold: false }));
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

  const codePage = (): number => {
    const font = Option.orElse(top().font, () => defaultFont);
    const entry = Option.isNone(font) ? undefined : fontCodePages.get(font.value);
    return entry?.cpg ?? entry?.charset ?? documentCodePage;
  };

  const flushText = (): void => {
    if (pendingText !== "") {
      para.push(wrapRun(pendingText, pendingFmt));
      pendingText = "";
    }
  };
  /** The paragraph so far as a block, if it has any content. */
  const takePara = (): Option.Option<Block> => {
    flushBytes();
    flushText();
    if (!Array.isReadonlyArrayNonEmpty(para)) return Option.none();
    const content = para;
    para = [];
    const heading = paraHeading();
    if (Option.isSome(heading)) return Option.some(new Header({ level: heading.value, content }));
    const block = new Para({ content });
    const style = styles.get(props.style);
    if (style !== undefined && styleName(style).toLowerCase() === "caption") tables.caption(block);
    return Option.some(block);
  };
  const flushPara = (depth = props.depth): void => {
    tables.paragraph(depth, takePara(), props.align);
  };
  const append = (text: string): void => {
    // a heading style's own bold (repeated inline for readers that ignore styles) isn't Strong
    const styleBold = Option.isSome(paraHeading()) && styles.get(props.style)?.bold === true;
    const state = top();
    const fmt: Fmt = {
      bold: state.bold && !styleBold,
      italic: state.italic,
      underline: state.underline,
      strike: state.strike,
    };
    if (pendingText !== "" && !fmtEq(fmt, pendingFmt)) flushText();
    if (pendingText === "") pendingFmt = fmt;
    pendingText += text;
  };
  const emit = (text: string): void => {
    if (!visible() || text === "") return;
    append(text);
  };
  const flushBytes = (): void => {
    if (Array.isReadonlyArrayEmpty(bytes)) return;
    const decoded = decoderFor(codePage())(Uint8Array.from(bytes));
    bytes = [];
    emit(decoded);
  };
  const pushText = (text: string): void => {
    flushBytes();
    emit(text);
  };
  const pushByte = (byte: number): void => {
    if (visible()) bytes.push(byte);
  };
  /** Whether the buffered bytes end with a lead byte that still needs its trail byte. */
  const awaitingTrailByte = (): boolean => {
    const cp = codePage();
    let index = 0;
    while (index < bytes.length) index += isLeadByte(cp, bytes[index]!) ? 2 : 1;
    return index > bytes.length;
  };

  /** A control word inside the stylesheet: style numbers, outline levels and bold. */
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
    else if (word === "b") styleOf(state.styleDef.value).bold = on;
  };

  /** A control word inside the font table: each font's number and code page. */
  const fontTableWord = (word: string, count?: number) => {
    if (word === "f") fontDef = Option.fromUndefinedOr(count);
    if ((word !== "fcharset" && word !== "cpg") || Option.isNone(fontDef) || count === undefined)
      return;
    const entry = fontCodePages.get(fontDef.value) ?? {};
    if (word === "cpg") entry.cpg = count;
    else {
      const charset = HashMap.get(CHARSET_CODE_PAGES, count);
      if (Option.isSome(charset)) entry.charset = charset.value;
    }
    fontCodePages.set(fontDef.value, entry);
  };

  /** `\uN`: a signed 16-bit UTF-16 code unit; returns the fallback characters to skip. */
  const unicodeWord = (state: State, param: string, count?: number): number => {
    // negative values are N + 65536; surrogate pairs (two `\u`s) combine in the string itself
    if (count === undefined) return 0;
    if (!Number.isInteger(count) || count < -32768 || count > 65535)
      fail(`\\u parameter out of range: ${param}`);
    if (count !== 0) pushText(String.fromCharCode(count < 0 ? count + 65536 : count));
    return state.uc;
  };

  const breakPara: WordHandler = (state) => {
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
      const last = takePara();
      if (Option.isSome(last)) tables.paragraph(depth(), last, props.align);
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
      const last = takePara();
      if (Option.isSome(last))
        tables.paragraph(tables.isInRow(depth()) ? depth() : props.depth, last, props.align);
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
      par: breakPara,
      // no sections or pages in the profile: a paragraph break at least
      sect: breakPara,
      page: breakPara,
      column: breakPara,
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
      s: paraProperty((count) => {
        props.style = count;
      }),
      outlinelevel: paraProperty((count) => {
        props.outline = Option.some(count);
      }),
      plain: (state) => {
        Object.assign(state, plainFmt, { hidden: false, deleted: false, font: Option.none() });
      },
      line: () => {
        if (!visible()) return;
        flushBytes();
        flushText();
        para.push(new LineBreak());
      },
      tab: () => pushText("\t"),
      b: (state, on) => {
        state.bold = on;
      },
      i: (state, on) => {
        state.italic = on;
      },
      ul: (state, on) => {
        state.underline = on;
      },
      ulnone: (state) => {
        state.underline = false;
      },
      strike: (state, on) => {
        state.strike = on;
      },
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
      fonttbl: (state) => {
        state.skip = true;
        state.fontTable = true;
      },
    }),
  );

  /** Record a destination whose content is left out, unless the group around it is not shown either. */
  const noteSkipped = (word: string): void => {
    const kind = HashMap.get(SKIPPED_CONTENT, word);
    const outer = stack[stack.length - 2];
    if (Option.isSome(kind) && outer !== undefined && isShown(outer)) skipped.push(kind.value);
  };

  /** Handle a control word. Returns the number of fallback characters to skip. */
  const handleControlWord = (word: string, param: string): number => {
    const on = param !== "0";
    const currentUndefined = param === "" ? undefined : Number(param);
    const state = top();
    if (Option.isSome(state.styleDef) || word === "stylesheet") {
      styleSheetWord(state, word, on, currentUndefined);
      return 0;
    }
    if (state.fontTable) {
      fontTableWord(word, currentUndefined);
      return 0;
    }
    const special = HashMap.get(SPECIAL_CHARACTERS, word);
    if (Option.isSome(special)) {
      pushText(special.value);
      return 0;
    }
    if (word === "u") return unicodeWord(state, param, currentUndefined);
    noteSkipped(word);
    const handler = HashMap.get(BODY_WORDS, word);
    if (Option.isSome(handler)) handler.value(state, on, currentUndefined);
    else if (DESTINATIONS.has(word)) state.skip = true;
    return 0;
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
    // a double-byte character's trail byte may be written literally: `\'83e`
    if (awaitingTrailByte()) {
      pushByte(text.charCodeAt(0));
      text = text.slice(1);
    }
    if (!binary) {
      pushText(text);
      return;
    }
    for (const run of text.match(/[\x80-\xff]+|[^\x80-\xff]+/g) ?? []) {
      if (run.charCodeAt(0) >= 0x80)
        for (let index = 0; index < run.length; index++) pushByte(run.charCodeAt(index));
      else pushText(run);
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
    else if (sym === "*") top().skip = true;
    // other control symbols (\| formula, \: index subentry, ...) have no text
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
      pushByte(token.byte);
      return;
    }
    flushBytes();
    if (group) flushText();
    if (Predicate.isTagged(token, "Open")) stack.push(cloneState(top()));
    else if (Predicate.isTagged(token, "Close")) stack.pop();
    else if (Predicate.isTagged(token, "Word"))
      fallback = handleControlWord(token.word, token.param);
    else if (Predicate.isTagged(token, "Symbol")) symbol(token.symbol);
    // a Bin token's binary data (pictures, objects) is never text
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
  flushPara();
  tables.end();
  return { blocks, skipped };
};

/** Read RTF content into a document; a failure is a `DocumentParseError`. */
const readRtf = (input: Content): Effect.Effect<Doc<RtfFeature>, DocumentParseError> =>
  Effect.try({
    try: () => {
      const { blocks, skipped } = Predicate.isTagged(input, "Text")
        ? parseRtf(input.text, false)
        : parseRtf(latin1(input.bytes), true);
      return {
        doc: trustAs<RtfFeature>(document(blocks)),
        diagnostics: skippedContent("rtf", skipped),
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
