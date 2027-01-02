/**
 * TrueType and OpenType font files (the "sfnt" container, ISO/IEC 14496-22),
 * as far as embedding one needs: which glyph shows a character, how far it
 * advances, the font-wide metrics, and a copy holding only the glyphs used.
 */

import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { concatBytes } from "../cos/bytes.ts";
import { type CffProgram, readCff } from "./cff.ts";

/** A font file the writer can't use, or may not embed. */
export class PdfFontError extends Schema.TaggedError<
  PdfFontError,
  { readonly brand: unique symbol }
>()("PdfFontError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

/** A font, as embedding it needs. Distances are in thousandths of the font size. */
export interface FontProgram {
  /** Its PostScript name (`NotoSans-Bold`). */
  readonly name: string;
  /** What its outlines are: TrueType's (`glyf`) or PostScript's (`CFF`). */
  readonly outlines: "truetype" | "cff";
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  /** Degrees counter-clockwise from vertical: negative for an italic. */
  readonly italicAngle: number;
  readonly bbox: readonly [number, number, number, number];
  /** The glyph for a character; 0, the missing glyph, when it has none. */
  readonly glyphOf: (codePoint: number) => number;
  readonly advanceOf: (glyph: number) => number;
  /** The character identifier (CID) a PDF selects the glyph by. */
  readonly cidOf: (glyph: number) => number;
  /** Whether its licence has it embedded whole: `subset` then keeps every glyph. */
  readonly whole: boolean;
  /** The font program to embed, holding the outlines of `glyphs` only. */
  readonly subset: (glyphs: ReadonlySet<number>) => Uint8Array;
}

export type Tables = ReadonlyMap<string, Uint8Array>;

export const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const fail = (reason: string): never => {
  throw new PdfFontError({ reason });
};

const TRUETYPE = 0x00010000;
const APPLE_TRUETYPE = 0x74727565; // "true"
const OPENTYPE_CFF = 0x4f54544f; // "OTTO"
const COLLECTION = 0x74746366; // "ttcf"

const tagAt = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

/** The font's tables by tag; a collection's are those of its first font. */
export const readTables = (file: Uint8Array): Tables => {
  const view = viewOf(file);
  const start = view.getUint32(0) === COLLECTION ? view.getUint32(12) : 0;
  const version = view.getUint32(start);
  if (version !== TRUETYPE && version !== APPLE_TRUETYPE && version !== OPENTYPE_CFF)
    fail("not a TrueType or OpenType font file (WOFF files must be unpacked first)");
  return new Map(
    Array.from({ length: view.getUint16(start + 4) }, (_, index) => {
      const at = start + 12 + index * 16;
      const offset = view.getUint32(at + 8);
      return [tagAt(file, at), file.subarray(offset, offset + view.getUint32(at + 12))] as const;
    }),
  );
};

const required = (tables: Tables, tag: string): Uint8Array =>
  tables.get(tag) ?? fail(`the font has no "${tag}" table`);

// ============================================================================
// Characters to glyphs (cmap)
// ============================================================================

type GlyphLookup = (codePoint: number) => number;

/** The first of `count` ascending range ends that is not below `cp`; `count` when all are. */
const rangeAt = (count: number, cp: number, endOf: (i: number) => number): number => {
  let low = 0;
  let high = count;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (endOf(mid) < cp) low = mid + 1;
    else high = mid;
  }
  return low;
};

/** Format 4: segments of the Basic Multilingual Plane. */
const segmentLookup = (dataView: DataView): GlyphLookup => {
  const segments = dataView.getUint16(6) / 2;
  const endAt = 14;
  const startAt = endAt + segments * 2 + 2;
  const deltaAt = startAt + segments * 2;
  const offsetAt = deltaAt + segments * 2;
  return (cp) => {
    const index = rangeAt(segments, cp, (position) => dataView.getUint16(endAt + position * 2));
    if (index === segments) return 0;
    const start = dataView.getUint16(startAt + index * 2);
    if (start > cp) return 0;
    const delta = dataView.getUint16(deltaAt + index * 2);
    const offset = dataView.getUint16(offsetAt + index * 2);
    if (offset === 0) return (cp + delta) & 0xffff;
    // the offset counts from where it is itself stored
    const glyph = dataView.getUint16(offsetAt + index * 2 + offset + (cp - start) * 2);
    return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
  };
};

/** Format 6: one run of codes. */
const trimmedLookup = (dataView: DataView): GlyphLookup => {
  const first = dataView.getUint16(6);
  const count = dataView.getUint16(8);
  return (cp) =>
    cp >= first && cp < first + count ? dataView.getUint16(10 + (cp - first) * 2) : 0;
};

/** Format 12: groups over all of Unicode. */
const groupLookup = (dataView: DataView): GlyphLookup => {
  const groups = dataView.getUint32(12);
  return (cp) => {
    const index = rangeAt(groups, cp, (position) => dataView.getUint32(20 + position * 12));
    if (index === groups) return 0;
    const start = dataView.getUint32(16 + index * 12);
    return start > cp ? 0 : dataView.getUint32(24 + index * 12) + (cp - start);
  };
};

const LOOKUPS: ReadonlyMap<number, (t: DataView) => GlyphLookup> = new Map([
  [4, segmentLookup],
  [6, trimmedLookup],
  [12, groupLookup],
]);

/** The best subtable found so far. */
interface RankedLookup {
  readonly rank: number;
  readonly lookup: GlyphLookup;
}

/**
 * How much of Unicode a subtable covers, by its platform and encoding: all of
 * it, its first plane, or a symbol font's own codes. Others are not Unicode.
 */
const RANKS: ReadonlyMap<string, number> = new Map([
  ["3.10", 3],
  ["0.4", 3],
  ["0.6", 3],
  ["3.1", 2],
  ["0.0", 2],
  ["0.1", 2],
  ["0.2", 2],
  ["0.3", 2],
  ["3.0", 1],
]);

const readCmap = (cmap: Uint8Array): GlyphLookup => {
  const view = viewOf(cmap);
  let best: RankedLookup = { rank: 0, lookup: () => 0 };
  for (let index = 0; index < view.getUint16(2); index++) {
    const at = 4 + index * 8;
    const rank = RANKS.get(`${view.getUint16(at)}.${view.getUint16(at + 2)}`) ?? 0;
    const table = viewOf(cmap.subarray(view.getUint32(at + 4)));
    const make = LOOKUPS.get(table.getUint16(0));
    if (make === undefined || rank <= best.rank) continue;
    const lookup = make(table);
    // a symbol font keeps its characters in the private use area
    best = { rank, lookup: rank === 1 ? (cp) => lookup(cp < 0x100 ? 0xf000 + cp : cp) : lookup };
  }
  return best.rank === 0 ? fail("the font has no Unicode character map") : best.lookup;
};

// ============================================================================
// Names and metrics
// ============================================================================

/** The PostScript name (name 6), reduced to what a PDF name keeps readable. */
const readName = (tables: Tables): Option.Option<string> => {
  const table = tables.get("name");
  if (table === undefined) return Option.none();
  const view = viewOf(table);
  const strings = view.getUint16(4);
  for (let index = 0; index < view.getUint16(2); index++) {
    const at = 6 + index * 12;
    if (view.getUint16(at + 6) !== 6) continue;
    const start = strings + view.getUint16(at + 10);
    // UTF-16BE or MacRoman: a PostScript name is ASCII, so the zero bytes are all that differ
    const name = String.fromCharCode(...table.subarray(start, start + view.getUint16(at + 8)));
    return Option.some(name.replace(/[^!-~]|[()<>[\]{}/%#]/g, ""));
  }
  return Option.none();
};

const RESTRICTED = 2;
const BITMAPS_ONLY = 0x200;
const WHOLE_ONLY = 0x100;

/** Whether the font may only be embedded whole (`OS/2` fsType); refuses one that may not be at all. */
const mustStayWhole = (os2: Option.Option<DataView>, name: string): boolean => {
  const flags = Option.match(os2, { onNone: () => 0, onSome: (dataView) => dataView.getUint16(8) });
  if ((flags & 0xf) === RESTRICTED || (flags & BITMAPS_ONLY) !== 0)
    fail(`the licence of the font "${name}" does not allow embedding it (OS/2 fsType ${flags})`);
  return (flags & WHOLE_ONLY) !== 0;
};

// ============================================================================
// TrueType subsets
// ============================================================================

const WORD_ARGUMENTS = 1;
const SCALE = 8;
const MORE_COMPONENTS = 0x20;
const XY_SCALE = 0x40;
const TWO_BY_TWO = 0x80;

/** The glyphs a composite glyph is built from. */
const componentsOf = (glyph: Uint8Array): ReadonlyArray<number> => {
  if (glyph.length < 10) return [];
  const view = viewOf(glyph);
  if (view.getInt16(0) >= 0) return [];
  const out: number[] = [];
  let at = 10;
  let flags = MORE_COMPONENTS;
  while ((flags & MORE_COMPONENTS) !== 0) {
    flags = view.getUint16(at);
    out.push(view.getUint16(at + 2));
    at += 4 + ((flags & WORD_ARGUMENTS) !== 0 ? 4 : 2);
    if ((flags & SCALE) !== 0) at += 2;
    else if ((flags & XY_SCALE) !== 0) at += 4;
    else if ((flags & TWO_BY_TWO) !== 0) at += 8;
  }
  return out;
};

const checksum = (bytes: Uint8Array): number => {
  let sum = 0;
  for (let index = 0; index < bytes.length; index++)
    sum = (sum + ((bytes[index] ?? 0) << (24 - (index % 4) * 8))) >>> 0;
  return sum;
};

/** A font file from its tables. */
const buildSfnt = (unordered: Tables): Uint8Array => {
  // the directory is in tag order
  const tables = Array.from(unordered).toSorted(([left], [right]) => (left < right ? -1 : 1));
  const header = new Uint8Array(12 + tables.length * 16);
  const view = viewOf(header);
  const power = Math.floor(Math.log2(tables.length));
  view.setUint32(0, TRUETYPE);
  view.setUint16(4, tables.length);
  view.setUint16(6, 16 * 2 ** power);
  view.setUint16(8, power);
  view.setUint16(10, 16 * tables.length - 16 * 2 ** power);
  const parts = [header];
  let offset = header.length;
  tables.forEach(([tag, data], index) => {
    const at = 12 + index * 16;
    for (let code = 0; code < 4; code++) header[at + code] = tag.charCodeAt(code);
    view.setUint32(at + 4, checksum(data));
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, data.length);
    const padded = new Uint8Array(Math.ceil(data.length / 4) * 4);
    padded.set(data);
    parts.push(padded);
    offset += padded.length;
  });
  return concatBytes(parts);
};

/** Tables a TrueType font program in a PDF needs beside the outlines, kept as they are. */
const KEPT_TABLES = ["cvt ", "fpgm", "head", "hhea", "maxp", "prep"];

/**
 * Subsets keep every glyph's number, so the instructions and composites in the
 * outlines stay valid: a glyph left out is an empty one, and the runs of equal
 * offsets and zero metrics that leaves compress to almost nothing.
 */
const trueTypeSubset =
  (tables: Tables, numGlyphs: number, longMetrics: number) =>
  (used: ReadonlySet<number>): Uint8Array => {
    const glyf = required(tables, "glyf");
    const loca = viewOf(required(tables, "loca"));
    const long = viewOf(required(tables, "head")).getInt16(50) !== 0;
    const offsetOf = (glyph: number) =>
      long ? loca.getUint32(glyph * 4) : loca.getUint16(glyph * 2) * 2;
    const outlineOf = (glyph: number) => glyf.subarray(offsetOf(glyph), offsetOf(glyph + 1));

    const kept = new Set<number>();
    const pending = [0, ...used];
    for (let glyph = pending.pop(); glyph !== undefined; glyph = pending.pop()) {
      if (kept.has(glyph) || glyph >= numGlyphs) continue;
      kept.add(glyph);
      pending.push(...componentsOf(outlineOf(glyph)));
    }

    const outlines: Uint8Array[] = [];
    const newLoca = new Uint8Array((numGlyphs + 1) * (long ? 4 : 2));
    const newLocaView = viewOf(newLoca);
    const hmtx = required(tables, "hmtx").slice();
    let offset = 0;
    for (let glyph = 0; glyph <= numGlyphs; glyph++) {
      if (long) newLocaView.setUint32(glyph * 4, offset);
      else newLocaView.setUint16(glyph * 2, offset / 2);
      if (glyph === numGlyphs) break;
      if (kept.has(glyph)) {
        const outline = outlineOf(glyph);
        const padded = new Uint8Array(Math.ceil(outline.length / 4) * 4);
        padded.set(outline);
        outlines.push(padded);
        offset += padded.length;
      } else if (glyph < longMetrics - 1) hmtx.fill(0, glyph * 4, glyph * 4 + 4);
    }
    const all = new Map<string, Uint8Array>([
      ...KEPT_TABLES.flatMap((tag) => {
        const table = tables.get(tag);
        return table === undefined ? [] : [[tag, table] as const];
      }),
      ["glyf", concatBytes(outlines)],
      ["hmtx", hmtx],
      ["loca", newLoca],
    ]);
    return buildSfnt(all);
  };

// ============================================================================

const parse = (file: Uint8Array): FontProgram => {
  const tables = readTables(file);
  const head = viewOf(required(tables, "head"));
  const hhea = viewOf(required(tables, "hhea"));
  const numGlyphs = viewOf(required(tables, "maxp")).getUint16(4);
  const os2 = Option.map(
    Option.filter(Option.fromUndefinedOr(tables.get("OS/2")), (bytes) => bytes.length >= 78),
    viewOf,
  );
  const name = Option.getOrElse(readName(tables), () => "Embedded");
  const whole = mustStayWhole(os2, name);

  const unitsPerEm = head.getUint16(18);
  if (unitsPerEm === 0) fail(`the font "${name}" has no units per em`);
  const scaled = (units: number): number => Math.round((units * 1000) / unitsPerEm);

  const longMetrics = hhea.getUint16(34);
  const hmtx = viewOf(required(tables, "hmtx"));
  const advanceOf = (glyph: number): number =>
    longMetrics === 0 ? 0 : scaled(hmtx.getUint16(Math.min(glyph, longMetrics - 1) * 4));

  const cffTable = tables.get("CFF ");
  if (cffTable === undefined && !tables.has("glyf"))
    fail(`the font "${name}" has neither TrueType nor CFF outlines`);
  const cff: Option.Option<CffProgram> = Option.map(Option.fromUndefinedOr(cffTable), readCff);
  const ascent = scaled(hhea.getInt16(4));

  const outlines = Option.match(cff, {
    onNone: () => ({
      outlines: "truetype" as const,
      cidOf: (glyph: number) => glyph,
      subset: whole ? () => buildSfnt(tables) : trueTypeSubset(tables, numGlyphs, longMetrics),
    }),
    onSome: (cffProgram) => ({
      outlines: "cff" as const,
      cidOf: cffProgram.cidOf,
      subset: whole ? () => cffProgram.data : cffProgram.subset,
    }),
  });
  return {
    name,
    ascent,
    descent: scaled(hhea.getInt16(6)),
    capHeight: Option.match(
      Option.filter(os2, (dataView) => dataView.getUint16(0) >= 2 && dataView.byteLength >= 90),
      { onNone: () => ascent, onSome: (dataView) => scaled(dataView.getInt16(88)) },
    ),
    italicAngle: Option.match(Option.fromUndefinedOr(tables.get("post")), {
      onNone: () => 0,
      onSome: (post) => viewOf(post).getInt32(4) / 65536,
    }),
    bbox: [
      scaled(head.getInt16(36)),
      scaled(head.getInt16(38)),
      scaled(head.getInt16(40)),
      scaled(head.getInt16(42)),
    ],
    glyphOf: readCmap(required(tables, "cmap")),
    advanceOf,
    whole,
    ...outlines,
  };
};

/** Read a font file, throwing a {@link PdfFontError} for one that can't be embedded. */
export const readFont = (file: Uint8Array): FontProgram =>
  Result.getOrThrowWith(
    Result.try({
      try: () => parse(file),
      catch: (cause) =>
        // a table read past its end
        cause instanceof RangeError
          ? new PdfFontError({ reason: "the font file is damaged or cut short" })
          : cause,
    }),
    Function.identity,
  );
