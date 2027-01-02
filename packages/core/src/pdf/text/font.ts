/**
 * Fonts, for text extraction (ISO 32000-2 §9.5-9.10): how a shown string's
 * bytes split into character codes, what Unicode text each code stands for,
 * and how far each glyph advances.
 *
 * Unicode comes from the font's `/ToUnicode` CMap when there is one, otherwise
 * (simple fonts) from its encoding - a base encoding plus `/Differences` glyph
 * names - or (Type 0 fonts with a predefined CMap) from the codes themselves,
 * and last from the embedded font program. Style hints (bold, italic, monospaced) come from the font name
 * and descriptor.
 */

import * as Function from "effect/Function";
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
  isString,
} from "../cos/objects.ts";
import { CMap, parseCMap } from "./cmap.ts";
import {
  type CodeBudget,
  familiarGlyphs,
  NOTHING,
  type ProgramText,
  readCffText,
  readSfntText,
  readType1,
} from "./fontProgram.ts";
import { dingbatToUnicode, numberedNames } from "./glyphNames.ts";
import { isCjkCollection, latinOfCid, type LegacyCMap, legacyCMap } from "./legacyCjk.ts";
import {
  type BaseEncodingName,
  baseEncoding,
  decodeTextString,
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
  /** Advance in the writing direction, in text space units per unit font size (glyph width / 1000). */
  readonly width: number;
  /** Whether it shows something the file gives no way to know the text of. */
  readonly lost: boolean;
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

const MAX_CODE_POINT = 0x10ffff;

const FIXED_PITCH = 1;
const SYMBOLIC = 4;
const NONSYMBOLIC = 32;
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

/** The keys a descriptor embeds a font program under, and how each is read. */
const PROGRAM_KEYS: ReadonlyArray<
  readonly [string, (data: Uint8Array, budget: CodeBudget) => ProgramText]
> = [
  ["FontFile", readType1],
  ["FontFile2", readSfntText],
  // a bare CFF program starts with its version, 1; an OpenType one with `OTTO`
  ["FontFile3", (data, budget) => (data[0] === 1 ? readCffText(data) : readSfntText(data, budget))],
];

/** How many codes the `cmap` tables of one file are read for; a large CJK font has 50,000. */
const MAX_CODES = 5_000_000;
const codeBudgets = new WeakMap<PdfFile, CodeBudget>();

/**
 * What the font program a descriptor embeds (or `missing`, without one) says
 * its codes and glyphs are. It is read when first asked for: most fonts have a
 * `/ToUnicode` map that says it all.
 */
const embeddedProgram = (
  file: PdfFile,
  descriptor: Option.Option<PdfDict>,
  missing: () => ProgramText,
): (() => ProgramText) => {
  let program: ProgramText | undefined;
  const read = (): ProgramText => {
    const budget = codeBudgets.get(file) ?? { left: MAX_CODES };
    codeBudgets.set(file, budget);
    for (const [key, parse] of PROGRAM_KEYS) {
      const stream = Option.getOrUndefined(
        Option.map(descriptor, (pdfDict) => file.lookup(pdfDict, key)),
      );
      if (isStream(stream))
        // a program this reader can't follow is no worse than none
        return Result.getOrElse(
          attemptRepairable(() => parse(file.decode(stream).data, budget)),
          () => NOTHING,
        );
    }
    return missing();
  };
  return () => (program ??= read());
};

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

/** A simple font's `/Encoding`. */
interface SimpleEncoding {
  /** The names `/Differences` gives, by code. */
  readonly names: ReadonlyArray<string>;
  /** The base encoding the file names, rather than leaving it to the font program. */
  readonly base: Option.Option<BaseEncodingName>;
}

const readEncoding = (file: PdfFile, encoding: PdfObject): Option.Option<SimpleEncoding> => {
  if (isName(encoding))
    return isBaseEncodingName(encoding.name)
      ? Option.some({ names: [], base: Option.some(encoding.name) })
      : Option.none();
  if (!Predicate.isTagged(encoding, "Dict")) return Option.none();
  const names: Array<string> = [];
  let code = 0;
  const differences = file.lookupArray(encoding, "Differences");
  for (const item of Option.isSome(differences) ? differences.value.items : []) {
    const resolveResult = file.resolve(item);
    if (Predicate.isNumber(resolveResult)) code = resolveResult;
    else if (isName(resolveResult)) names[code++] = resolveResult.name;
  }
  return Option.some({
    names,
    base: Option.filter(file.lookupName(encoding, "BaseEncoding"), isBaseEncodingName),
  });
};

/** The base encoding of a font whose file names none. */
const impliedEncoding = (baseFont: string, trueType: boolean, flags: number): BaseEncodingName => {
  const standard = Option.getOrUndefined(standardFont(baseFont));
  if (standard === "Symbol") return "SymbolEncoding";
  if (standard === "ZapfDingbats") return "ZapfDingbatsEncoding";
  return trueType && (flags & NONSYMBOLIC) === 0 ? "WinAnsiEncoding" : "StandardEncoding";
};

/** What a simple font's codes stand for. */
interface SimpleText {
  readonly textOf: (code: number) => string;
  readonly glyphName: (code: number) => Option.Option<string>;
  /** Whether a code without text selects a glyph, other than the missing one. */
  readonly shows: (code: number) => boolean;
}

const simpleText = (
  file: PdfFile,
  dict: PdfDict,
  subtype: string,
  baseFont: string,
  descriptor: Option.Option<PdfDict>,
): SimpleText => {
  const flags = numberOr(file, descriptor, "Flags", 0);
  const trueType = subtype === "TrueType";
  const encoding = readEncoding(file, file.lookup(dict, "Encoding"));
  const names = Option.match(encoding, { onNone: () => [], onSome: (known) => known.names });
  const base = Option.flatMap(encoding, (known) => known.base);
  const baseNames = baseEncoding(
    Option.getOrElse(base, () => impliedEncoding(baseFont, trueType, flags)),
  );
  const program = embeddedProgram(file, descriptor, () => NOTHING);
  const baseName = (code: number) => Option.fromUndefinedOr(baseNames[code]);
  const glyphName = (code: number): Option.Option<string> =>
    Option.fromUndefinedOr(names[code]).pipe(
      Option.orElse(() => (Option.isSome(base) ? Option.none() : program().nameOf(code))),
      Option.orElse(() => baseName(code)),
    );
  /** The text of the glyph the font program itself selects for a code. */
  const programText = (code: number): Option.Option<string> =>
    Option.flatMap(program().glyphOf(code), program().textOf);
  const toUnicode = Option.getOrUndefined(loadToUnicode(file, dict));
  const mapped = (code: number) => Option.fromUndefinedOr(toUnicode?.toUnicode(code, 1));

  // symbolic TrueType fonts without an encoding index their glyphs by code directly
  if (trueType && Option.isNone(encoding) && (flags & SYMBOLIC) !== 0)
    return {
      glyphName,
      shows: (code) => Option.isNone(mapped(code)) && Option.isSome(program().glyphOf(code)),
      textOf: (code) =>
        mapped(code).pipe(
          Option.orElse(() => programText(code)),
          Option.orElse(() => Option.flatMap(baseName(code), glyphToUnicode)),
          Option.getOrElse(() => ""),
        ),
    };

  const fromNumber = numberedNames(names);
  const nameToUnicode = /dingbats/i.test(baseFont) ? dingbatToUnicode : glyphToUnicode;
  return {
    glyphName,
    shows: (code) =>
      Option.isNone(mapped(code)) && Option.exists(glyphName(code), (name) => name !== ".notdef"),
    textOf: (code) =>
      mapped(code).pipe(
        Option.orElse(() => Option.flatMap(glyphName(code), nameToUnicode)),
        Option.orElse(() => programText(code)),
        Option.orElse(() => Option.flatMap(glyphName(code), (name) => fromNumber(name, code))),
        // a name of the font's own: the code may still be that of the base encoding
        Option.orElse(() => Option.flatMap(baseName(code), nameToUnicode)),
        Option.getOrElse(() => ""),
      ),
  };
};

const loadSimpleFont = (file: PdfFile, dict: PdfDict, subtype: string): PdfFont => {
  const baseFont = baseFontName(file, dict);
  const descriptor = file.lookupDict(dict, "FontDescriptor");
  const { textOf, glyphName, shows } = simpleText(file, dict, subtype, baseFont, descriptor);

  // widths
  const firstChar = Option.getOrElse(file.lookupNumber(dict, "FirstChar"), () => 0);
  const widths = numbers(file, dict.entries.get("Widths"));
  const missing = numberOr(file, descriptor, "MissingWidth", 0);
  const matrix = numbers(file, dict.entries.get("FontMatrix"));
  const scale = subtype === "Type3" && Array.isReadonlyArrayNonEmpty(matrix) ? matrix[0] : 0.001;
  const stdWidth = Option.getOrUndefined(Option.map(standardFont(baseFont), standardWidths));
  const width = (code: number): number => {
    const weight = widths[code - firstChar];
    if (weight !== undefined && weight > 0) return weight * scale;
    const sw = stdWidth?.(Option.getOrElse(glyphName(code), () => ""));
    if (sw !== undefined) return sw * 0.001;
    if (missing > 0) return missing * scale;
    return weight !== undefined ? 0 : 0.5;
  };

  const cache = new Map<number, Glyph>();
  const glyph = (code: number): Glyph => {
    let group = cache.get(code);
    if (group === undefined) {
      const text = textOf(code);
      group = {
        code,
        text,
        width: width(code),
        lost: text === "" && shows(code),
        wordSpace: code === 32,
      };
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

/**
 * A CID font's metrics by CID, per unit of the font size, from its `/W` or its
 * `/W2`. Each run of CIDs has `size` numbers, of which the first is kept: the
 * width in `/W`, and how far down the page a glyph runs in `/W2` (§9.7.4.3).
 */
const readCidMetrics = (
  file: PdfFile,
  cid: Option.Option<PdfDict>,
  key: "W" | "W2",
): ReadonlyMap<number, number> => {
  const size = key === "W" ? 1 : 3;
  // vertical text runs down the page, so its displacements are negative
  const unit = key === "W" ? 0.001 : -0.001;
  const metrics = new Map<number, number>();
  const set = (id: number, value?: PdfObject): void => {
    if (Predicate.isNumber(value)) metrics.set(id, value * unit);
  };
  const items = Option.match(
    Option.flatMap(cid, (pdfDict) => file.lookupArray(pdfDict, key)),
    { onNone: () => [], onSome: (pdfArray) => pdfArray.items.map((item) => file.resolve(item)) },
  );
  let index = 0;
  while (index < items.length) {
    const first = items[index];
    const next = items[index + 1];
    if (!Predicate.isNumber(first)) break;
    if (isArray(next)) {
      for (let item = 0; item < next.items.length; item += size)
        set(first + item / size, file.resolve(next.items[item]));
      index += 2;
      continue;
    }
    if (!Predicate.isNumber(next)) break;
    const last = Math.min(next, first + 65535);
    for (let id = first; id <= last; id++) set(id, items[index + 2]);
    index += 2 + size;
  }
  return metrics;
};

/** The text of each CID of a font, as far as its program, its character collection or its glyph map tell. */
const textOfCids = (
  file: PdfFile,
  cid: Option.Option<PdfDict>,
  baseFont: string,
): ((id: number) => Option.Option<string>) => {
  const ordering = cid.pipe(
    Option.flatMap((pdfDict) => file.lookupDict(pdfDict, "CIDSystemInfo")),
    Option.map((info) => file.lookup(info, "Ordering")),
    Option.filter(isString),
    Option.match({ onNone: () => "", onSome: ({ bytes }) => decodeTextString(bytes) }),
  );
  const trueType = Option.contains(
    Option.flatMap(cid, (pdfDict) => file.lookupName(pdfDict, "Subtype")),
    "CIDFontType2",
  );
  const program = embeddedProgram(
    file,
    Option.flatMap(cid, (pdfDict) => file.lookupDict(pdfDict, "FontDescriptor")),
    // without a program, only a TrueType font's CIDs are its own glyph numbers
    () => (trueType ? familiarGlyphs(baseFont) : NOTHING),
  );
  const glyphNumbers = Option.map(cid, (pdfDict) => file.lookup(pdfDict, "CIDToGIDMap")).pipe(
    Option.filter(isStream),
    Option.flatMap((stream) =>
      Result.getSuccess(attemptRepairable(() => file.decode(stream).data)),
    ),
  );
  const glyphOf = (id: number): number =>
    Option.match(glyphNumbers, {
      onNone: () => program().glyphOfCid(id),
      onSome: (map) => (map[id * 2] ?? 0) * 256 + (map[id * 2 + 1] ?? 0),
    });
  // a map to other glyph numbers is from the characters a font is subset by
  const byCharacter = Option.isSome(glyphNumbers) && !isCjkCollection(ordering);
  return (id) => {
    const glyph = glyphOf(id);
    return program()
      .textOf(glyph)
      .pipe(
        Option.orElse(() => latinOfCid(ordering, id)),
        Option.orElse(() =>
          byCharacter && glyph !== 0 && glyph !== id
            ? Option.some(String.fromCharCode(id))
            : Option.none(),
        ),
      );
  };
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
  let legacyText: LegacyCMap["textOf"] = Function.constant("");
  let vertical = false;
  if (isName(encoding)) {
    vertical = encoding.name.endsWith("-V");
    if (/UCS2|UTF16/.test(encoding.name)) unicodeCodes = true;
    const legacy = legacyCMap(encoding.name);
    if (Option.isSome(legacy)) {
      cmap = legacy.value.cmap;
      legacyText = legacy.value.textOf;
    }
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

  // a name here is not allowed, but means the codes are Unicode
  if (isName(file.lookup(dict, "ToUnicode"))) unicodeCodes = true;
  const toUnicode = Option.getOrUndefined(loadToUnicode(file, dict));
  const cidText = textOfCids(file, cid, baseFont);
  const guesses = new Map<number, string>();
  /** The text of a code the file has no Unicode for. */
  const guess = (code: number, len: number): string => {
    const known = guesses.get(code);
    if (known !== undefined) return known;
    const text = legacyText(code, len) || Option.getOrElse(cidText(toCid(code, len)), () => "");
    guesses.set(code, text);
    return text;
  };
  const unicode = (code: number, len: number): string => {
    const tu = toUnicode?.toUnicode(code, len);
    if (tu !== undefined) return tu;
    if (unicodeCodes && len <= 2) return String.fromCharCode(code);
    if (unicodeCodes && code <= MAX_CODE_POINT) return String.fromCodePoint(code);
    return guess(code, len);
  };

  const widths = readCidMetrics(file, cid, vertical ? "W2" : "W");
  const defaultWidth =
    (vertical
      ? -(numbers(file, Option.getOrUndefined(cid)?.entries.get("DW2"))[1] ?? -1000)
      : numberOr(file, cid, "DW", 1000)) * 0.001;
  return {
    name: baseFont,
    ...style(file, baseFont, descriptor),
    vertical,
    decode: (bytes) =>
      cmap.codes(bytes, 2).map(({ code, len }) => {
        const text = unicode(code, len);
        const id = toCid(code, len);
        return {
          code,
          text,
          width: widths.get(id) ?? defaultWidth,
          // CID 0 is the missing glyph
          lost: text === "" && id !== 0 && toUnicode?.toUnicode(code, len) === undefined,
          wordSpace: len === 1 && code === 32,
        };
      }),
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
      lost: false,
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
