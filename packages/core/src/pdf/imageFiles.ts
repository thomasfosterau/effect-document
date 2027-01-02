/** Files for images that a PDF has the data of alone: PNG for samples, and TIFF for fax data. */

import * as Option from "effect/Option";
import { concatBytes } from "./cos/bytes.ts";
import { flateEncode } from "./cos/filters.ts";

/** What each of a PNG's pixels is: its colour type. */
const COLOUR_TYPES = { gray: 0, rgb: 2, palette: 3, grayAlpha: 4, rgbAlpha: 6 } as const;

/** An image for {@link pngFile}. */
export interface PngImage {
  readonly width: number;
  readonly height: number;
  /** Bits per sample: 1, 2, 4, 8 or 16 for gray, up to 8 for a palette, and 8 or 16 otherwise. */
  readonly bits: number;
  readonly colours: keyof typeof COLOUR_TYPES;
  /** The rows from top to bottom, each of whole bytes. */
  readonly rows: Uint8Array;
  /** The RGB triples of a palette. */
  readonly palette: Option.Option<Uint8Array>;
  /** The gray that is transparent. */
  readonly clear: Option.Option<number>;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++)
    value = (value & 1) === 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
  return value;
});

const crc32 = (data: Uint8Array): number => {
  let crc = 0xffff_ffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffff_ffff) >>> 0;
};

const uint32 = (value: number): ReadonlyArray<number> => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const named = concatBytes([new TextEncoder().encode(type), data]);
  return concatBytes([
    Uint8Array.from(uint32(data.length)),
    named,
    Uint8Array.from(uint32(crc32(named))),
  ]);
};

/** The rows, each after the byte that says it is not filtered. */
const unfiltered = (rows: Uint8Array, height: number): Uint8Array => {
  const size = rows.length / height;
  const out = new Uint8Array(rows.length + height);
  for (let row = 0; row < height; row++)
    out.set(rows.subarray(row * size, (row + 1) * size), row * (size + 1) + 1);
  return out;
};

/** A PNG file. */
export const pngFile = (image: PngImage): Uint8Array => {
  const { width, height, bits, colours, rows, palette, clear } = image;
  return concatBytes([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk(
      "IHDR",
      Uint8Array.of(...uint32(width), ...uint32(height), bits, COLOUR_TYPES[colours], 0, 0, 0),
    ),
    ...Option.toArray(Option.map(palette, (colors) => chunk("PLTE", colors))),
    ...Option.toArray(Option.map(clear, (gray) => chunk("tRNS", Uint8Array.of(0, gray)))),
    chunk("IDAT", flateEncode(unfiltered(rows, height))),
    chunk("IEND", new Uint8Array()),
  ]);
};

/** A black and white image in a fax encoding (CCITT). */
export interface FaxImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  /** `/K`: below zero for Group 4, zero for Group 3 by rows, above it for Group 3 in two dimensions. */
  readonly encoding: number;
  /** Whether what the encoding calls black is white. */
  readonly inverted: boolean;
}

const TIFF_SHORT = 3;
const TIFF_LONG = 4;

/** A TIFF file (little-endian) of one strip, the fax data as it is. */
export const faxFile = (image: FaxImage): Uint8Array => {
  const { width, height, data, encoding, inverted } = image;
  const tags = [
    [256, TIFF_LONG, width],
    [257, TIFF_LONG, height],
    // one bit a pixel
    [258, TIFF_SHORT, 1],
    // Group 4 or Group 3
    [259, TIFF_SHORT, encoding < 0 ? 4 : 3],
    // white is zero, or black is
    [262, TIFF_SHORT, inverted ? 1 : 0],
    // where the data starts, after the tags
    [273, TIFF_LONG, 8 + 2 + 12 * (encoding < 0 ? 9 : 10) + 4],
    [277, TIFF_SHORT, 1],
    [278, TIFF_LONG, height],
    [279, TIFF_LONG, data.length],
    // Group 3 in two dimensions or one
    ...(encoding < 0 ? [] : [[292, TIFF_LONG, encoding > 0 ? 1 : 0] as const]),
  ] as const;
  const head = new DataView(new ArrayBuffer(8 + 2 + 12 * tags.length + 4));
  head.setUint32(0, 0x002a_4949, true);
  head.setUint32(4, 8, true);
  head.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, value], index) => {
    const at = 10 + 12 * index;
    head.setUint16(at, tag, true);
    head.setUint16(at + 2, type, true);
    head.setUint32(at + 4, 1, true);
    head.setUint32(at + 8, value, true);
  });
  return concatBytes([new Uint8Array(head.buffer), data]);
};
