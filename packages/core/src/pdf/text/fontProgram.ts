/**
 * What an embedded font program says its own codes and glyphs are, for the
 * text of a font with no `/ToUnicode` map (ISO 32000-2 §9.6.5, §9.10.2): the
 * built-in encoding of Type 1 and CFF fonts, and the `cmap` and `post` tables
 * of TrueType ones.
 */

import * as Option from "effect/Option";
import {
  CHAR_STRINGS,
  CHARSET,
  CID_KEYED,
  readCharset,
  readDict,
  readIndex,
} from "../fonts/cff.ts";
import { readTables, type Tables, viewOf } from "../fonts/sfnt.ts";
import { baseEncoding, glyphToUnicode } from "./encodings.ts";
import { CFF_STRINGS, MACINTOSH_GLYPHS } from "./glyphOrders.ts";

/** An embedded font program's account of itself. */
export interface ProgramText {
  /** The name of the glyph a simple font's code selects. */
  readonly nameOf: (code: number) => Option.Option<string>;
  /** The glyph a simple font's code selects. */
  readonly glyphOf: (code: number) => Option.Option<number>;
  /** The glyph a composite font's CID selects, in a font that is not given a map of them. */
  readonly glyphOfCid: (cid: number) => number;
  /** The text a glyph stands for. */
  readonly textOf: (glyph: number) => Option.Option<string>;
}

export const NOTHING: ProgramText = {
  nameOf: () => Option.none(),
  glyphOf: () => Option.none(),
  glyphOfCid: (cid) => cid,
  textOf: () => Option.none(),
};

// ============================================================================
// Type 1
// ============================================================================

/** How far into a Type 1 program its encoding may be: it is in the clear text before the outlines. */
const CLEAR_TEXT = 65536;

/** A Type 1 font program: the `dup 65 /A put` entries of its encoding. */
export const readType1 = (program: Uint8Array): ProgramText => {
  const text = new TextDecoder("latin1").decode(program.subarray(0, CLEAR_TEXT));
  const start = text.indexOf("/Encoding");
  if (start < 0) return NOTHING;
  const rest = text.slice(start);
  // to the `def` that ends it: `.notdef`, in the loop that fills the array, is another word
  const encoding = rest.slice(0, /\sdef\b/.exec(rest)?.index);
  if (encoding.includes("StandardEncoding"))
    return {
      ...NOTHING,
      nameOf: (code) => Option.fromUndefinedOr(baseEncoding("StandardEncoding")[code]),
    };
  const names = new Map(
    Array.from(
      encoding.matchAll(/\bdup\s+(?:(\d+)#)?(\w+)\s*\/([^\s/{}[\]()<>%]+)\s+put\b/g),
      (entry) => [Number.parseInt(entry[2] ?? "", Number(entry[1] ?? 10)), entry[3] ?? ""],
    ),
  );
  return { ...NOTHING, nameOf: (code) => Option.fromUndefinedOr(names.get(code)) };
};

// ============================================================================
// CFF
// ============================================================================

/** The `Encoding` operator of a top DICT. */
const ENCODING = 16;
const STANDARD_STRINGS = 391;
/** The longest name a PostScript font may have for a glyph. */
const LONGEST_NAME = 127;

/** Read each code of a custom CFF encoding, with its glyph. */
const readCffEncoding = (view: DataView, at: number): ReadonlyMap<number, number> => {
  const glyphs = new Map<number, number>();
  const format = view.getUint8(at) & 0x7f;
  const count = view.getUint8(at + 1);
  let glyph = 1;
  for (let index = 0; index < count; index++) {
    if (format === 0) glyphs.set(view.getUint8(at + 2 + index), glyph++);
    else {
      const first = view.getUint8(at + 2 + index * 2);
      const left = view.getUint8(at + 3 + index * 2);
      for (let code = first; code <= first + left; code++) glyphs.set(code, glyph++);
    }
  }
  return glyphs;
};

/** A bare CFF font program. */
export const readCffText = (data: Uint8Array): ProgramText => {
  const view = viewOf(data);
  const tops = readIndex(view, readIndex(view, view.getUint8(2)).end);
  const top = readDict(view, tops.offsets[0] ?? 0, tops.offsets[1] ?? 0);
  // a CID-keyed font's glyphs have no names
  if (top.has(CID_KEYED)) return NOTHING;
  const strings = readIndex(view, tops.end);
  const glyphs = readIndex(view, top.get(CHAR_STRINGS) ?? 0).offsets.length - 1;
  const charset = top.get(CHARSET) ?? 0;
  // the first predefined charset is the standard strings in order; the expert ones are not read
  const ids =
    charset > 2
      ? readCharset(view, charset, glyphs)
      : Array.from({ length: charset === 0 ? glyphs : 0 }, (_, glyph) => glyph);
  const standard = CFF_STRINGS.split(" ");
  const stringOf = (id: number): Option.Option<string> =>
    id < STANDARD_STRINGS
      ? Option.fromUndefinedOr(standard[id])
      : Option.map(Option.fromUndefinedOr(strings.offsets[id - STANDARD_STRINGS + 1]), (end) =>
          String.fromCharCode(
            ...data.subarray(strings.offsets[id - STANDARD_STRINGS], end).subarray(0, LONGEST_NAME),
          ),
        );
  const nameOfGlyph = (glyph: number): Option.Option<string> =>
    Option.flatMap(Option.fromUndefinedOr(ids[glyph]), stringOf);
  const textOf = (glyph: number) => Option.flatMap(nameOfGlyph(glyph), glyphToUnicode);

  const encodingAt = top.get(ENCODING) ?? 0;
  if (encodingAt <= 1)
    return {
      ...NOTHING,
      nameOf: (code) =>
        encodingAt === 0
          ? Option.fromUndefinedOr(baseEncoding("StandardEncoding")[code])
          : Option.none(),
      textOf,
    };
  const encoding = readCffEncoding(view, encodingAt);
  const glyphOf = (code: number) => Option.fromUndefinedOr(encoding.get(code));
  return {
    ...NOTHING,
    nameOf: (code) => Option.flatMap(glyphOf(code), nameOfGlyph),
    glyphOf,
    textOf,
  };
};

// ============================================================================
// TrueType
// ============================================================================

const MAX_CODE_POINT = 0x10ffff;

/**
 * How many codes one file's `cmap` tables may still be read for: a few bytes
 * can map every code there is, and a file can have any number of fonts.
 */
export interface CodeBudget {
  left: number;
}

/** The `[first code, last code, glyph of a code]` runs of a `cmap` subtable, in the order it gives them. */
type CodeRuns = ReadonlyArray<readonly [number, number, (code: number) => number]>;

const byteRuns = (view: DataView): CodeRuns => [[0, 255, (code) => view.getUint8(6 + code)]];

const segmentRuns = (view: DataView): CodeRuns => {
  const segments = view.getUint16(6) / 2;
  const startAt = 16 + segments * 2;
  const deltaAt = startAt + segments * 2;
  const offsetAt = deltaAt + segments * 2;
  return Array.from({ length: segments }, (_, index) => {
    const start = view.getUint16(startAt + index * 2);
    const delta = view.getUint16(deltaAt + index * 2);
    const offset = view.getUint16(offsetAt + index * 2);
    const glyphOf = (code: number): number => {
      if (offset === 0) return (code + delta) & 0xffff;
      // the offset counts from where it is itself stored
      const at = offsetAt + index * 2 + offset + (code - start) * 2;
      const glyph = at + 2 <= view.byteLength ? view.getUint16(at) : 0;
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
    };
    return [start, view.getUint16(14 + index * 2), glyphOf] as const;
  });
};

const trimmedRuns = (view: DataView): CodeRuns => {
  const first = view.getUint16(6);
  return [
    [first, first + view.getUint16(8) - 1, (code) => view.getUint16(10 + (code - first) * 2)],
  ];
};

const groupRuns = (view: DataView): CodeRuns =>
  Array.from({ length: view.getUint32(12) }, (_, index) => {
    const start = view.getUint32(16 + index * 12);
    const glyph = view.getUint32(24 + index * 12);
    return [
      start,
      view.getUint32(20 + index * 12),
      (code: number) => glyph + code - start,
    ] as const;
  });

const RUNS: ReadonlyMap<number, (view: DataView) => CodeRuns> = new Map([
  [0, byteRuns],
  [4, segmentRuns],
  [6, trimmedRuns],
  [12, groupRuns],
]);

/** Every code of a `cmap` subtable with its glyph. Codes ascend, so one out of order is skipped. */
const codesOf = (view: DataView, budget: CodeBudget): ReadonlyMap<number, number> => {
  const glyphs = new Map<number, number>();
  let next = 0;
  for (const [first, last, glyphOf] of RUNS.get(view.getUint16(0))?.(view) ?? [])
    for (
      next = Math.max(next, first);
      next <= Math.min(last, MAX_CODE_POINT) && budget.left > 0;
      next++
    ) {
      budget.left--;
      const glyph = glyphOf(next);
      if (glyph !== 0) glyphs.set(next, glyph);
    }
  return glyphs;
};

/** A `cmap` table's subtables: those of Unicode, a symbol font's own codes, and the Macintosh's. */
const readSubtables = (cmap: Uint8Array, budget: CodeBudget) => {
  const view = viewOf(cmap);
  const subtables = Array.from({ length: view.getUint16(2) }, (_, index) => {
    const at = 4 + index * 8;
    return {
      kind: `${view.getUint16(at)}.${view.getUint16(at + 2)}`,
      table: viewOf(cmap.subarray(view.getUint32(at + 4))),
    };
  });
  const codes = (kind: RegExp): Option.Option<ReadonlyMap<number, number>> =>
    Option.map(
      Option.fromUndefinedOr(subtables.findLast((subtable) => kind.test(subtable.kind))),
      ({ table }) => codesOf(table, budget),
    );
  return {
    unicode: codes(/^(0\.\d+|3\.10?)$/),
    symbol: codes(/^3\.0$/),
    macintosh: codes(/^1\.0$/),
  };
};

/** Characters that only look like the ones more often meant: CJK radicals, and the private use area. */
const isSubstitute = (codePoint: number): boolean =>
  (codePoint >= 0x2e80 && codePoint <= 0x2fdf) || (codePoint >= 0xe000 && codePoint <= 0xf8ff);

/** The character of each glyph: the first that selects it, unless a later one is no substitute. */
const charactersOf = (codes: ReadonlyMap<number, number>): ReadonlyMap<number, number> => {
  const characters = new Map<number, number>();
  for (const [codePoint, glyph] of codes) {
    const known = characters.get(glyph);
    if (known === undefined || (isSubstitute(known) && !isSubstitute(codePoint)))
      characters.set(glyph, codePoint);
  }
  return characters;
};

const POST_NAMES = 34;
const MACINTOSH_COUNT = 258;

/** The glyph names of a `post` table. */
const readPostNames = (tables: Tables): ((glyph: number) => Option.Option<string>) => {
  const post = tables.get("post");
  const macintosh = MACINTOSH_GLYPHS.split(" ");
  const version = post === undefined ? 0 : viewOf(post).getUint32(0);
  if (version === 0x00010000) return (glyph) => Option.fromUndefinedOr(macintosh[glyph]);
  if (post === undefined || version !== 0x00020000) return () => Option.none();
  const view = viewOf(post);
  const count = view.getUint16(32);
  const indexes = Array.from({ length: count }, (_, glyph) =>
    view.getUint16(POST_NAMES + glyph * 2),
  );
  const names: string[] = [];
  for (let at = POST_NAMES + count * 2; at < post.length;) {
    const end = at + 1 + (post[at] ?? 0);
    names.push(String.fromCharCode(...post.subarray(at + 1, end)));
    at = end;
  }
  return (glyph) => {
    const index = indexes[glyph];
    return index === undefined
      ? Option.none()
      : Option.fromUndefinedOr(
          index < MACINTOSH_COUNT ? macintosh[index] : names[index - MACINTOSH_COUNT],
        );
  };
};

/** The glyphs of a CID-keyed OpenType font, by CID; an OpenType font's other CIDs are glyph numbers. */
const readGlyphsByCid = (tables: Tables): ReadonlyMap<number, number> => {
  const data = tables.get("CFF ");
  if (data === undefined) return new Map();
  const view = viewOf(data);
  const tops = readIndex(view, readIndex(view, view.getUint8(2)).end);
  const top = readDict(view, tops.offsets[0] ?? 0, tops.offsets[1] ?? 0);
  const charset = top.get(CHARSET) ?? 0;
  if (!top.has(CID_KEYED) || charset <= 2) return new Map();
  const glyphs = readIndex(view, top.get(CHAR_STRINGS) ?? 0).offsets.length - 1;
  return new Map(readCharset(view, charset, glyphs).map((cid, glyph) => [cid, glyph]));
};

/** The glyph a code selects, if there is a subtable of its kind. */
const glyphIn = (codes: Option.Option<ReadonlyMap<number, number>>, code: number) =>
  Option.flatMap(codes, (glyphs) => Option.fromUndefinedOr(glyphs.get(code)));

/** A TrueType or OpenType font program. */
export const readSfntText = (data: Uint8Array, budget: CodeBudget): ProgramText => {
  const tables = readTables(data);
  const cmap = Option.map(Option.fromUndefinedOr(tables.get("cmap")), (table) =>
    readSubtables(table, budget),
  );
  const symbol = Option.flatMap(cmap, (subtables) => subtables.symbol);
  const macintosh = Option.flatMap(cmap, (subtables) => subtables.macintosh);
  const characters = Option.map(
    Option.flatMap(cmap, (subtables) => subtables.unicode),
    charactersOf,
  );
  const nameOfGlyph = readPostNames(tables);
  const glyphsByCid = readGlyphsByCid(tables);
  const textOf = (glyph: number): Option.Option<string> =>
    Option.flatMap(characters, (known) => Option.fromUndefinedOr(known.get(glyph))).pipe(
      Option.map((codePoint) => String.fromCodePoint(codePoint)),
      Option.orElse(() => Option.flatMap(nameOfGlyph(glyph), glyphToUnicode)),
    );
  return {
    nameOf: () => Option.none(),
    // a symbol font keeps its codes in the private use area (§9.6.5.4)
    glyphOf: (code) =>
      glyphIn(symbol, 0xf000 + code).pipe(
        Option.orElse(() => glyphIn(symbol, code)),
        Option.orElse(() => glyphIn(macintosh, code)),
      ),
    glyphOfCid: (cid) => glyphsByCid.get(cid) ?? cid,
    textOf,
  };
};

// ============================================================================
// Fonts that are not embedded
// ============================================================================

/** Fonts whose glyphs are all in the order {@link familiarGlyphs} reads, and ones known to share its start. */
const FAMILIAR = /^(Arial(?!Black|Unicode)|TimesNewRoman|CourierNew)/;
const PARTLY_FAMILIAR = /^(ArialBlack|Verdana|CenturyGothic)/;
/** Where the Macintosh order has the no-break space and the apple, which those fonts leave out. */
const NO_BREAK_SPACE = 172;
const APPLE = 210;
/** The first of the Cyrillic alphabet, А to я, in the fonts read whole. */
const CYRILLIC = 570;

/**
 * The glyphs of a well-known font that the file names but doesn't hold, and
 * whose codes are glyph numbers: these fonts keep the Macintosh order.
 */
export const familiarGlyphs = (name: string): ProgramText => {
  const plain = name.replace(/[\s-]/g, "");
  const whole = FAMILIAR.test(plain);
  if (!whole && !PARTLY_FAMILIAR.test(plain)) return NOTHING;
  const order = MACINTOSH_GLYPHS.split(" ").filter(
    (_, index) => index !== NO_BREAK_SPACE && index !== APPLE && (whole || index < NO_BREAK_SPACE),
  );
  return {
    ...NOTHING,
    textOf: (glyph) =>
      whole && glyph >= CYRILLIC && glyph < CYRILLIC + 64
        ? Option.some(String.fromCodePoint(0x410 + glyph - CYRILLIC))
        : Option.flatMap(Option.fromUndefinedOr(order[glyph]), glyphToUnicode),
  };
};
