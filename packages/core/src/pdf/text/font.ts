/**
 * Fonts, for text extraction (ISO 32000-2 §9.5-9.10): how a shown string's
 * bytes split into character codes, what Unicode text each code stands for,
 * and how far each glyph advances.
 *
 * Unicode comes from the font's `/ToUnicode` CMap when there is one, otherwise
 * (simple fonts) from its encoding - a base encoding plus `/Differences` glyph
 * names - or (Type 0 fonts with a UCS-2/UTF-16 CMap) from the codes
 * themselves. Style hints (bold, italic, monospaced) come from the font name
 * and descriptor.
 */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import type { PdfFile } from "../cos/file.ts";
import { attemptRepairable } from "../cos/limits.ts";
import {
  type PdfDict,
  type PdfObject,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
} from "../cos/objects.ts";
import { CMap, parseCMap } from "./cmap.ts";
import {
  type BaseEncodingName,
  baseEncoding,
  glyphToUnicode,
  isBaseEncodingName,
  standardFont,
  standardWidths,
} from "./encodings.ts";

/** One decoded character code. */
export interface Glyph {
  readonly code: number;
  /** The Unicode text it stands for (may be empty, or several characters for a ligature). */
  readonly text: string;
  /** Horizontal advance, in text space units per unit font size (glyph width / 1000). */
  readonly width: number;
  /** Whether word spacing (`Tw`) applies: a single-byte code 32. */
  readonly wordSpace: boolean;
}

/** A font, as text extraction needs it. */
export interface PdfFont {
  /** The base font name, without a subset tag. */
  readonly name: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly monospace: boolean;
  /** Vertical writing mode. */
  readonly vertical: boolean;
  /** Split a shown string into glyphs. */
  readonly decode: (bytes: Uint8Array) => Glyph[];
}

const FIXED_PITCH = 1;
const SYMBOLIC = 4;
const ITALIC = 64;
const FORCE_BOLD = 1 << 18;

const BOLD_NAME = /bold|black|heavy|semibold|demi|extrabold|ultrabold|,bd/i;
const ITALIC_NAME = /italic|oblique|slanted|,it\b|-it$|-ital/i;
const MONO_NAME = /courier|mono|consol|menlo|inconsolata|lucidaconsole|code/i;

const numbers = (file: PdfFile, options?: PdfObject): number[] => {
  const resolveResult = file.resolve(options);
  return isArray(resolveResult)
    ? resolveResult.items
        .map((item) => file.resolve(item))
        .map((item) => (Predicate.isNumber(item) ? item : 0))
    : [];
};

/** A number in a dictionary that may be missing itself, or `fallback`. */
const numberOr = (
  file: PdfFile,
  dict: Option.Option<PdfDict>,
  key: string,
  fallback: number,
): number =>
  Option.getOrElse(
    Option.flatMap(dict, (pdfDict) => file.lookupNumber(pdfDict, key)),
    () => fallback,
  );

/** The `/BaseFont` name without its subset tag, or `""`. */
const baseFontName = (file: PdfFile, dict: PdfDict): string =>
  Option.getOrElse(file.lookupName(dict, "BaseFont"), () => "").replace(/^[A-Z]{6}\+/, "");

/** Style hints from the font name and descriptor. */
const style = (file: PdfFile, name: string, descriptor: Option.Option<PdfDict>) => {
  const flags = numberOr(file, descriptor, "Flags", 0);
  const weight = numberOr(file, descriptor, "FontWeight", 0);
  const angle = numberOr(file, descriptor, "ItalicAngle", 0);
  return {
    bold: BOLD_NAME.test(name) || (flags & FORCE_BOLD) !== 0 || weight >= 600,
    italic: ITALIC_NAME.test(name) || (flags & ITALIC) !== 0 || angle !== 0,
    monospace: MONO_NAME.test(name) || (flags & FIXED_PITCH) !== 0,
  };
};

const loadToUnicode = (file: PdfFile, dict: PdfDict): Option.Option<CMap> => {
  const tu = file.lookup(dict, "ToUnicode");
  if (!isStream(tu)) return Option.none();
  return Option.filter(
    Result.getSuccess(
      attemptRepairable(() =>
        parseCMap(file.decode(tu).data, (name) => Option.getOrUndefined(glyphToUnicode(name))),
      ),
    ),
    (cmap) => cmap.hasUnicode,
  );
};

// ============================================================================
// Simple fonts (Type1, TrueType, Type3, MMType1)
// ============================================================================

const loadSimpleFont = (file: PdfFile, dict: PdfDict, subtype: string): PdfFont => {
  const baseFont = baseFontName(file, dict);
  const descriptor = file.lookupDict(dict, "FontDescriptor");
  const flags = numberOr(file, descriptor, "Flags", 0);
  const standard = Option.getOrUndefined(standardFont(baseFont));

  // the encoding: a base encoding, then /Differences
  let base: BaseEncodingName =
    standard === "Symbol"
      ? "SymbolEncoding"
      : standard === "ZapfDingbats"
        ? "ZapfDingbatsEncoding"
        : subtype === "TrueType"
          ? "WinAnsiEncoding"
          : "StandardEncoding";
  const names: Array<string> = [];
  const encoding = file.lookup(dict, "Encoding");
  let explicit = false;
  if (isName(encoding) && isBaseEncodingName(encoding.name)) {
    base = encoding.name;
    explicit = true;
  } else if (Predicate.isTagged(encoding, "Dict")) {
    const option = file.lookupName(encoding, "BaseEncoding");
    if (Option.isSome(option) && isBaseEncodingName(option.value)) base = option.value;
    explicit = true;
    let code = 0;
    const differences = file.lookupArray(encoding, "Differences");
    for (const item of Option.isSome(differences) ? differences.value.items : []) {
      const resolveResult = file.resolve(item);
      if (Predicate.isNumber(resolveResult)) code = resolveResult;
      else if (isName(resolveResult)) names[code++] = resolveResult.name;
    }
  }
  const baseNames = baseEncoding(base);
  const glyphName = (code: number): string | undefined => names[code] ?? baseNames[code];
  // symbolic TrueType fonts without an encoding index their glyphs by code directly
  const symbolicTrueType = subtype === "TrueType" && !explicit && (flags & SYMBOLIC) !== 0;

  const toUnicode = Option.getOrUndefined(loadToUnicode(file, dict));
  const unicode = (code: number): string => {
    const tu = toUnicode?.toUnicode(code, 1);
    if (tu !== undefined) return tu;
    if (symbolicTrueType) return code >= 0x20 ? String.fromCharCode(code) : "";
    const name = glyphName(code);
    const fromName = Option.flatMap(Option.fromUndefinedOr(name), glyphToUnicode);
    if (Option.isSome(fromName)) return fromName.value;
    // an unknown glyph name (`g12`, `cid42`): fall back to the base encoding
    return Option.getOrElse(
      Option.flatMap(Option.fromUndefinedOr(baseNames[code]), glyphToUnicode),
      () => "",
    );
  };

  // widths
  const firstChar = Option.getOrElse(file.lookupNumber(dict, "FirstChar"), () => 0);
  const widths = numbers(file, dict.entries.get("Widths"));
  const missing = numberOr(file, descriptor, "MissingWidth", 0);
  const matrix = numbers(file, dict.entries.get("FontMatrix"));
  const scale = subtype === "Type3" && Array.isReadonlyArrayNonEmpty(matrix) ? matrix[0] : 0.001;
  const stdWidth = standard === undefined ? undefined : standardWidths(standard);
  const width = (code: number): number => {
    const weight = widths[code - firstChar];
    if (weight !== undefined && weight > 0) return weight * scale;
    const sw = stdWidth?.(glyphName(code) ?? "");
    if (sw !== undefined) return sw * 0.001;
    if (missing > 0) return missing * scale;
    return weight !== undefined ? 0 : 0.5;
  };

  const cache = new Map<number, Glyph>();
  const glyph = (code: number): Glyph => {
    let group = cache.get(code);
    if (group === undefined) {
      group = { code, text: unicode(code), width: width(code), wordSpace: code === 32 };
      cache.set(code, group);
    }
    return group;
  };
  return {
    name: baseFont,
    ...style(file, baseFont, descriptor),
    vertical: false,
    decode: (bytes) => globalThis.Array.from(bytes, glyph),
  };
};

// ============================================================================
// Composite fonts (Type0)
// ============================================================================

const identity = (): CMap => {
  const cMap = new CMap();
  cMap.addCodespace(Uint8Array.of(0, 0), Uint8Array.of(0xff, 0xff));
  return cMap;
};

const loadType0Font = (file: PdfFile, dict: PdfDict): PdfFont => {
  const baseFont = baseFontName(file, dict);
  const cid = Option.filter(
    Option.map(file.lookupArray(dict, "DescendantFonts"), (fonts) => file.resolve(fonts.items[0])),
    isDict,
  );
  const descriptor = Option.flatMap(cid, (pdfDict) => file.lookupDict(pdfDict, "FontDescriptor"));

  // the encoding CMap: codes -> CIDs
  const encoding = file.lookup(dict, "Encoding");
  let cmap: CMap = identity();
  let unicodeCodes = false; // codes are UTF-16 (Uni*-UCS2-*, Uni*-UTF16-*)
  let vertical = false;
  if (isName(encoding)) {
    vertical = encoding.name.endsWith("-V");
    if (/UCS2|UTF16/.test(encoding.name)) unicodeCodes = true;
  } else if (isStream(encoding)) {
    // keep Identity-H
    attemptRepairable(() => {
      const parsed = parseCMap(file.decode(encoding).data);
      if (Array.isReadonlyArrayEmpty(parsed.codespaces)) {
        for (const space of identity().codespaces) parsed.codespaces.push(space);
      }
      cmap = parsed;
      vertical = parsed.vertical;
    });
  }
  const toCid = (code: number, len: number): number => cmap.toCid(code, len) ?? code;

  const toUnicode = Option.getOrUndefined(loadToUnicode(file, dict));
  const unicode = (code: number, len: number): string => {
    const tu = toUnicode?.toUnicode(code, len);
    if (tu !== undefined) return tu;
    if (unicodeCodes) return len === 2 ? String.fromCharCode(code) : String.fromCodePoint(code);
    return "";
  };

  // widths: /DW and /W
  const defaultWidth = numberOr(file, cid, "DW", 1000) * 0.001;
  const widths = new Map<number, number>();
  const match = Option.match(
    Option.flatMap(cid, (pdfDict) => file.lookupArray(pdfDict, "W")),
    { onNone: () => [], onSome: (pdfArray) => pdfArray.items.map((item) => file.resolve(item)) },
  );
  for (let index = 0; index < match.length;) {
    const first = match[index];
    const next = match[index + 1];
    if (!Predicate.isNumber(first)) break;
    if (isArray(next)) {
      next.items.forEach((item, innerIndex) => {
        const resolveResult = file.resolve(item);
        if (Predicate.isNumber(resolveResult))
          widths.set(first + innerIndex, resolveResult * 0.001);
      });
      index += 2;
    } else {
      const last = next;
      const value = match[index + 2];
      if (!Predicate.isNumber(last) || !Predicate.isNumber(value)) break;
      for (let code = first; code <= last && code - first < 65536; code++)
        widths.set(code, value * 0.001);
      index += 3;
    }
  }

  return {
    name: baseFont,
    ...style(file, baseFont, descriptor),
    vertical,
    decode: (bytes) =>
      cmap.codes(bytes, 2).map(({ code, len }) => ({
        code,
        text: unicode(code, len),
        width: widths.get(toCid(code, len)) ?? defaultWidth,
        wordSpace: len === 1 && code === 32,
      })),
  };
};

// ============================================================================

const FALLBACK_FONT: PdfFont = {
  name: "",
  bold: false,
  italic: false,
  monospace: false,
  vertical: false,
  decode: (bytes) =>
    globalThis.Array.from(bytes, (code) => ({
      code,
      text: code >= 0x20 ? String.fromCharCode(code) : "",
      width: 0.5,
      wordSpace: code === 32,
    })),
};

/** Each file's fonts, by object number, or by object for a font written in place. */
const fontCache = new WeakMap<PdfFile, Map<PdfObject | number, PdfFont>>();

/** {@link loadFont}, loading each of a file's fonts once: most are shared by every page. */
export const sharedFont = (file: PdfFile, font?: PdfObject): PdfFont => {
  if (font === undefined) return FALLBACK_FONT;
  const fonts = fontCache.get(file) ?? new Map<PdfObject | number, PdfFont>();
  fontCache.set(file, fonts);
  const key = isRef(font) ? font.num : font;
  const loaded = fonts.get(key) ?? loadFont(file, font);
  fonts.set(key, loaded);
  return loaded;
};

/** Load a font dictionary for text extraction. */
export const loadFont = (file: PdfFile, font?: PdfObject): PdfFont => {
  const dict = file.resolve(font);
  if (!Predicate.isTagged(dict, "Dict")) return FALLBACK_FONT;
  return Result.getOrElse(
    attemptRepairable(() => {
      const subtype = Option.getOrElse(file.lookupName(dict, "Subtype"), () => "Type1");
      return subtype === "Type0" ? loadType0Font(file, dict) : loadSimpleFont(file, dict, subtype);
    }),
    () => FALLBACK_FONT,
  );
};
