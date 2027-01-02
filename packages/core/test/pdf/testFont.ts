/** Font files for the tests, made from scratch: no font has to be on the machine, or in the repository. */

import * as Array from "effect/Array";

const u8 = (count: number): ReadonlyArray<number> => [count & 0xff];
const u16 = (count: number): ReadonlyArray<number> => [(count >> 8) & 0xff, count & 0xff];
const u32 = (count: number): ReadonlyArray<number> => [
  ...u16(count >>> 16),
  ...u16(count & 0xffff),
];
const ascii = (text: string): ReadonlyArray<number> =>
  globalThis.Array.from(text, (character) => character.charCodeAt(0));
const zeros = (count: number): ReadonlyArray<number> => Array.replicate(0, count);

export interface TestGlyph {
  /** The characters it is the glyph of. */
  readonly chars: string;
  /** Its advance, in thousandths of the font size. */
  readonly advance: number;
  /** The glyphs it is built from (TrueType only); a square otherwise. */
  readonly components?: ReadonlyArray<number>;
}

export interface TestFontOptions {
  readonly name?: string;
  /** The `OS/2` embedding permissions. */
  readonly fsType?: number;
  /** The format of its character map: 12 (all of Unicode), 4 (its first plane), or 4 as a symbol font has it. */
  readonly cmap?: "groups" | "segments" | "symbol";
  /** PostScript outlines, whose glyphs have these CIDs, in place of TrueType ones. */
  readonly cids?: ReadonlyArray<number>;
  /** Glyph names, from glyph 1 on, for a `post` table to give. */
  readonly names?: ReadonlyArray<string>;
}

const SQUARE = [
  ...u16(1),
  ...[0, 0, 500, 500].flatMap(u16),
  ...u16(3),
  ...u16(0),
  ...Array.replicate(1, 4),
  ...[0, 0, 500, 0].flatMap(u16),
  ...[0, 500, 0, 0xfe0c].flatMap(u16),
];

const composite = (components: ReadonlyArray<number>): ReadonlyArray<number> => [
  ...u16(0xffff),
  ...[0, 0, 500, 500].flatMap(u16),
  // the arguments are bytes; MORE_COMPONENTS on all but the last
  ...components.flatMap((component, position) => [
    ...u16(position < components.length - 1 ? 0x22 : 2),
    ...u16(component),
    0,
    0,
  ]),
];

/** A CFF INDEX with two-byte offsets. */
const index = (items: ReadonlyArray<ReadonlyArray<number>>): ReadonlyArray<number> => {
  const offsets = Array.scan(items, 1, (at, item) => at + item.length);
  return [...u16(items.length), ...u8(2), ...offsets.flatMap(u16), ...items.flat()];
};

/** A DICT operand in the five-byte form, so that a DICT's length doesn't depend on its offsets. */
const operand = (count: number): ReadonlyArray<number> => [29, ...u32(count)];

/** The operator that makes a font CID-keyed. */
const ROS = [12, 30];

/** A CID-keyed `CFF` table whose glyph `i` is `i + 2` bytes of charstring. */
const cff = (cids: ReadonlyArray<number>): ReadonlyArray<number> => {
  const top = (charset: number, charStrings: number) =>
    index([
      [
        ...operand(0),
        ...operand(0),
        ...operand(0),
        ...ROS,
        ...operand(charset),
        15,
        ...operand(charStrings),
        17,
      ],
    ]);
  const start = [1, 0, 4, 2, ...index([ascii("Test")])];
  const charset = start.length + top(0, 0).length;
  const charsetData = [0, ...cids.slice(1).flatMap(u16)];
  return [
    ...start,
    ...top(charset, charset + charsetData.length),
    ...charsetData,
    ...index(cids.map((_, position) => [...Array.replicate(0x8b, position + 1), 0x0e])),
  ];
};

/**
 * A `CFF` table, not CID-keyed, whose glyph `i + 1` has the name and the code
 * at `i`; every name goes in the table's own strings.
 */
export const namedCff = (glyphs: ReadonlyArray<readonly [name: string, code: number]>) => {
  const top = (charset: number, encoding: number, charStrings: number) =>
    index([[...operand(charset), 15, ...operand(encoding), 16, ...operand(charStrings), 17]]);
  const start = [1, 0, 4, 2, ...index([ascii("Test")])];
  const strings = index(glyphs.map(([name]) => ascii(name)));
  const charset = start.length + top(0, 0, 0).length + strings.length;
  const charsetData = [0, ...glyphs.flatMap((_, position) => u16(391 + position))];
  const encoding = [0, glyphs.length, ...glyphs.map(([, code]) => code)];
  return Uint8Array.from([
    ...start,
    ...top(charset, charset + charsetData.length, charset + charsetData.length + encoding.length),
    ...strings,
    ...charsetData,
    ...encoding,
    ...index([[0x0e], ...glyphs.map(() => [0x0e])]),
  ]);
};

/** A `post` table: version 2, each name its own string, or version 3, which has none. */
const post = (names: ReadonlyArray<string> = []): ReadonlyArray<number> =>
  Array.isReadonlyArrayEmpty(names)
    ? [...u32(0x30000), ...zeros(28)]
    : [
        ...u32(0x20000),
        ...zeros(28),
        ...u16(names.length + 1),
        ...u16(0),
        ...names.flatMap((_, position) => u16(258 + position)),
        ...names.flatMap((name) => [name.length, ...ascii(name)]),
      ];

type Mapping = readonly [cp: number, glyph: number];

/** Format 12: a group for each character. */
const groupMap = (mappings: ReadonlyArray<Mapping>): ReadonlyArray<number> => [
  ...[0, 1, 3, 10].flatMap(u16),
  ...u32(12),
  ...[12, 0].flatMap(u16),
  ...u32(16 + mappings.length * 12),
  ...u32(0),
  ...u32(mappings.length),
  ...mappings.flatMap(([cp, glyph]) => [cp, cp, glyph].flatMap(u32)),
];

/**
 * Format 4: a segment for each character, the even ones giving the glyph by a
 * difference from the character and the odd ones by a place in a glyph array.
 */
const segmentMap =
  (encoding: number, base: number) =>
  (mappings: ReadonlyArray<Mapping>): ReadonlyArray<number> => {
    const codes = [...mappings.map(([cp]) => cp + base), 0xffff];
    const count = codes.length;
    const words = [
      count * 2,
      ...zeros(3),
      ...codes,
      0,
      ...codes,
      ...codes.map((code, position) =>
        position % 2 === 1 ? 0 : (mappings[position]?.[1] ?? 0) - code,
      ),
      ...codes.map((_, position) => (position % 2 === 1 && position < count - 1 ? count * 2 : 0)),
      ...mappings.map(([, glyph]) => glyph),
    ];
    return [
      ...[0, 1, 3, encoding].flatMap(u16),
      ...u32(12),
      ...[4, 6 + words.length * 2, 0, ...words].flatMap(u16),
    ];
  };

const CMAPS = {
  groups: groupMap,
  segments: segmentMap(1, 0),
  symbol: segmentMap(0, 0xf000),
};

/** A font file with the given glyphs, after the missing glyph (0). */
export const testFont = (
  glyphs: ReadonlyArray<TestGlyph>,
  { name = "Test-Font", fsType = 0, cmap = "groups", cids, names }: TestFontOptions = {},
): Uint8Array => {
  const all: ReadonlyArray<TestGlyph> = [{ chars: "", advance: 500 }, ...glyphs];
  const outlines = all.map(({ components }) =>
    components === undefined ? [...SQUARE] : composite(components),
  );
  const offsets = Array.scan(outlines, 0, (at, outline) => at + outline.length);
  const groups = all
    .flatMap(({ chars }, glyph) =>
      globalThis.Array.from(chars, (character) => [character.codePointAt(0) ?? 0, glyph] as const),
    )
    .toSorted(([first], [second]) => first - second);
  const tables: ReadonlyArray<readonly [string, ReadonlyArray<number>]> = [
    cids === undefined ? ["glyf", outlines.flat()] : ["CFF ", cff(cids)],
    ["OS/2", [...u16(4), ...zeros(6), ...u16(fsType), ...zeros(78), ...u16(700), ...zeros(6)]],
    ["cmap", CMAPS[cmap](groups)],
    [
      "head",
      [
        ...zeros(18),
        ...u16(1000),
        ...zeros(16),
        ...[0, 0, 500, 500].flatMap(u16),
        ...zeros(6),
        ...u16(1),
        ...u16(0),
      ],
    ],
    ["hhea", [...u32(0x10000), ...u16(800), ...u16(0xff38), ...zeros(26), ...u16(all.length)]],
    ["hmtx", all.flatMap(({ advance }) => [...u16(advance), ...u16(0)])],
    ["loca", offsets.flatMap(u32)],
    ["maxp", [...u32(0x10000), ...u16(all.length)]],
    ["name", [...[0, 1, 18, 3, 1, 0x409, 6, name.length, 0].flatMap(u16), ...ascii(name)]],
    ["post", post(names)],
  ];
  const starts = Array.scan(tables, 12 + tables.length * 16, (at, [, data]) => at + data.length);
  return Uint8Array.from([
    ...u32(cids === undefined ? 0x10000 : 0x4f54544f),
    ...u16(tables.length),
    ...zeros(6),
    ...Array.zip(tables, starts).flatMap(([[tag, data], at]) =>
      ascii(tag).concat(u32(0), u32(at), u32(data.length)),
    ),
    ...tables.flatMap(([, data]) => data),
  ]);
};

/** The length of each glyph's outline in a TrueType font file (with long offsets, as these have). */
export const outlineLengths = (font: Uint8Array): ReadonlyArray<number> => {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const tableAt = (tag: string): readonly [number, number] => {
    for (let at = 12; at < 12 + view.getUint16(4) * 16; at += 16)
      if (String.fromCharCode(...font.subarray(at, at + 4)) === tag)
        return [view.getUint32(at + 8), view.getUint32(at + 12)];
    return [0, 0];
  };
  const [loca, size] = tableAt("loca");
  return globalThis.Array.from(
    { length: size / 4 - 1 },
    (_, position) => view.getUint32(loca + position * 4 + 4) - view.getUint32(loca + position * 4),
  );
};
