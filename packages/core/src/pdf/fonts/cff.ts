/**
 * PostScript outlines (the Compact Font Format, Adobe Technical Note 5176), as
 * far as subsetting needs: where the charstrings are, and which CID selects
 * each glyph.
 */

/** A `CFF` table, ready to embed. */
export interface CffProgram {
  readonly data: Uint8Array;
  readonly cidOf: (glyph: number) => number;
  readonly subset: (glyphs: ReadonlySet<number>) => Uint8Array;
}

/** An INDEX: its items' offsets into the table, one more than it has items, and where it ends. */
interface Index {
  readonly offsets: ReadonlyArray<number>;
  readonly end: number;
  readonly offsetSize: number;
}

export const readIndex = (view: DataView, at: number): Index => {
  const count = view.getUint16(at);
  if (count === 0) return { offsets: [], end: at + 2, offsetSize: 1 };
  const offsetSize = view.getUint8(at + 2);
  // offsets count from the byte before the data
  const base = at + 3 + (count + 1) * offsetSize - 1;
  const offsets = Array.from({ length: count + 1 }, (_, index) => {
    let offset = 0;
    for (let bound = 0; bound < offsetSize; bound++)
      offset = offset * 256 + view.getUint8(at + 3 + index * offsetSize + bound);
    return base + offset;
  });
  return { offsets, end: offsets[count] ?? base, offsetSize };
};

export const CHARSET = 15;
export const CHAR_STRINGS = 17;
/** `ROS`, a two-byte operator (12 30): the font selects its glyphs by CID. */
export const CID_KEYED = 1230;

/** The last operand of each operator of the DICT between two offsets (its only one, for those read here). */
export const readDict = (
  view: DataView,
  start: number,
  end: number,
): ReadonlyMap<number, number> => {
  const entries = new Map<number, number>();
  let operand = 0;
  let at = start;
  while (at < end) {
    const uint8 = view.getUint8(at++);
    if (uint8 === 12) entries.set(1200 + view.getUint8(at++), operand);
    else if (uint8 <= 21) entries.set(uint8, operand);
    else if (uint8 === 28) {
      operand = view.getInt16(at);
      at += 2;
    } else if (uint8 === 29) {
      operand = view.getInt32(at);
      at += 4;
    } else if (uint8 === 30) {
      // a real number, in nibbles up to an 0xf; none of the operators read here takes one
      while ((view.getUint8(at++) & 0xf) !== 0xf);
    } else if (uint8 <= 246) operand = uint8 - 139;
    else if (uint8 <= 250) operand = (uint8 - 247) * 256 + view.getUint8(at++) + 108;
    else operand = -(uint8 - 251) * 256 - view.getUint8(at++) - 108;
  }
  return entries;
};

/** What each glyph is, from a charset: its CID in a CID-keyed font, or the string its name is. */
export const readCharset = (view: DataView, at: number, glyphs: number): ReadonlyArray<number> => {
  const cids = [0];
  const format = view.getUint8(at);
  let next = at + 1;
  while (cids.length < glyphs) {
    const first = view.getUint16(next);
    next += 2;
    let left = 0;
    if (format === 1) left = view.getUint8(next++);
    else if (format === 2) {
      left = view.getUint16(next);
      next += 2;
    }
    for (let index = 0; index <= left && cids.length < glyphs; index++) cids.push(first + index);
  }
  return cids;
};

const END_CHAR = 0x0e;

/** Read a `CFF` table. */
export const readCff = (data: Uint8Array): CffProgram => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const names = readIndex(view, view.getUint8(2));
  const tops = readIndex(view, names.end);
  const top = readDict(view, tops.offsets[0] ?? 0, tops.offsets[1] ?? 0);
  const charStringsAt = top.get(CHAR_STRINGS) ?? 0;
  const charStrings = readIndex(view, charStringsAt);
  const glyphs = charStrings.offsets.length - 1;
  const charset = top.get(CHARSET) ?? 0;
  const cids = top.has(CID_KEYED) && charset > 2 ? readCharset(view, charset, glyphs) : [];

  /**
   * The same table with the charstrings of other glyphs cut to an `endchar`,
   * written over the old ones: nothing else moves, so every offset in the
   * table stays right, and the space left over is zeros, which compress away.
   */
  const subset = (used: ReadonlySet<number>): Uint8Array => {
    const out = data.slice();
    const { offsets, end, offsetSize } = charStrings;
    const base = (offsets[0] ?? 1) - 1;
    out.fill(0, base + 1, end);
    let at = base + 1;
    for (let glyph = 0; glyph <= glyphs; glyph++) {
      let offset = at - base;
      for (let bound = offsetSize - 1; bound >= 0; bound--) {
        out[charStringsAt + 3 + glyph * offsetSize + bound] = offset & 0xff;
        offset = Math.floor(offset / 256);
      }
      if (glyph === glyphs) break;
      if (glyph === 0 || used.has(glyph)) {
        const charString = data.subarray(offsets[glyph], offsets[glyph + 1]);
        out.set(charString, at);
        at += charString.length;
      } else out[at++] = END_CHAR;
    }
    return out;
  };
  return { data, cidOf: (glyph) => cids[glyph] ?? glyph, subset };
};
