/**
 * The RTF Writer: an RTF-profile document -> RTF text.
 *
 * The header declares the code page (`\ansicpg1252`), the `\u` fallback length
 * (`\uc1`), a minimal font table, colour table and stylesheet. Paragraphs
 * become `\pard ... \par`; headings use the `heading N` styles (`\sN` with
 * `\outlinelevel`), and repeat the style's bold, larger look inline for
 * readers that ignore styles. Character formatting is emitted with localized
 * groups (`{\b ...}`), which keeps the on/off bookkeeping trivial.
 */

import * as Option from "effect/Option";
import * as Match from "effect/Match";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type BlockOf,
  type Content,
  type Doc,
  type Inline,
  type InlineOf,
  isNodeIn,
  makeWriter,
  makeWriterTag,
  text,
  type WriteError,
  type Writer,
} from "../index.ts";
import { Rtf, type RtfFeature } from "./profile.ts";
import { optionOf, settingOr } from "../io/settings.ts";

/** Options for the RTF writer. Lengths are in twips (1/1440 inch). */
export interface RtfWriterOptions {
  /** The line ending written after the header and each paragraph. Default `"\n"`. */
  readonly lineEnding?: Option.Option<"\n" | "\r\n">;
  /** The default (body) font's name. Default `"Helvetica"`. */
  readonly font?: Option.Option<string>;
  /** The default font size, in points. Default 12. */
  readonly fontSize?: Option.Option<number>;
  /** Paper size (`\paperw`, `\paperh`); omitted, the reader's default applies. */
  readonly paperWidth?: Option.Option<number>;
  readonly paperHeight?: Option.Option<number>;
  /** Page margins (`\margl`, `\margr`, `\margt`, `\margb`). */
  readonly marginLeft?: Option.Option<number>;
  readonly marginRight?: Option.Option<number>;
  readonly marginTop?: Option.Option<number>;
  readonly marginBottom?: Option.Option<number>;
}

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

const renderInline = (rtfInline: RtfInline): string =>
  Match.valueTags(rtfInline, {
    Str: (str) => escapeRtf(str.text),
    Space: () => " ",
    SoftBreak: () => " ",
    LineBreak: () => "\\line ",
    Emph: (emph) => `{\\i ${renderInlines(emph.content)}}`,
    Strong: (strong) => `{\\b ${renderInlines(strong.content)}}`,
    Underline: (underline) => `{\\ul ${renderInlines(underline.content)}}`,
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

const renderBlock = (rtfBlock: RtfBlock, bodySize: number, eol: string): string => {
  const para = (part: { readonly content: ReadonlyArray<Inline> }) =>
    `\\pard ${renderInlines(part.content)}\\par${eol}`;
  return Match.valueTags(rtfBlock, {
    Para: para,
    Plain: para,
    Header: (h) =>
      `\\pard${headingStyle(h.level)} ${renderInlines(h.content)}\\b0\\fs${bodySize}\\par${eol}`,
  });
};

/** A font name for the font table, where `;` ends the name. */
const fontName = (name: string): string => escapeRtf(name.replaceAll(";", ""));

/** The RTF header: code page, fonts, colours, styles and page setup. */
const renderHeader = (options: RtfWriterOptions, bodySize: number, eol: string): string => {
  const fonts =
    `{\\fonttbl{\\f0\\fswiss\\fcharset0 ${fontName(settingOr(options.font, "Helvetica"))};}` +
    `{\\f1\\fmodern\\fcharset0 Courier New;}}`;
  const styles =
    `{\\stylesheet{\\s0\\fs${bodySize} Normal;}` +
    HEADING_LEVELS.map(
      (level) => `{${headingStyle(level)}\\sbasedon0\\snext0 heading ${level};}`,
    ).join("") +
    "}";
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
    `{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1${eol}${fonts}${eol}{\\colortbl;}${eol}${styles}${eol}` +
    `${page}\\f0\\fs${bodySize}${eol}`
  );
};

/** Create an RTF Writer. */
export const makeRtfWriter = (options: RtfWriterOptions = {}): Writer<RtfFeature> => {
  const eol = settingOr(options.lineEnding, "\n");
  const bodySize = Math.round(settingOr(options.fontSize, 12) * 2);
  const write = (doc: Doc<RtfFeature>): Effect.Effect<Content, WriteError> =>
    Effect.sync(() => {
      const body = doc.blocks
        .map((block) => (isNodeIn(Rtf, block) ? renderBlock(block, bodySize, eol) : ""))
        .join("");
      return text(`${renderHeader(options, bodySize, eol)}${body}}`);
    });
  return makeWriter("rtf", Rtf, write);
};

/** The Context tag for the RTF writer, so a program can depend on an RTF writer and have one provided. */
export const RtfWriterTag = makeWriterTag<RtfFeature>("rtf");
/** A Layer providing the default RTF writer for {@link RtfWriterTag}. */
export const RtfWriterLive = Layer.succeed(RtfWriterTag, makeRtfWriter());
