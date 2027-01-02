/**
 * Picture files as Image XObjects. JPEG and JPEG 2000 files go in as they
 * are, as does the data of a PNG that is neither interlaced nor has an alpha
 * channel; of any other PNG the colours and the opacity are written apart,
 * as PDF has them. PDF has no place for the rest (GIF, SVG, WebP, …).
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { imageInfo } from "../schema/index.ts";
import { concatBytes } from "./cos/bytes.ts";
import { applyFilter } from "./cos/filters.ts";
import { DEFAULT_PDF_LIMITS, tooLarge } from "./cos/limits.ts";
import {
  type PdfDictEntries,
  pdfArray,
  pdfDict,
  pdfName,
  type PdfRef,
  pdfStream,
  pdfString,
} from "./cos/objects.ts";
import { pngUnpredict } from "./cos/predictors.ts";
import { flateStream, type PdfBuilder } from "./cos/serialize.ts";

/** An image as PDF has it: its data and dictionary, and how opaque its pixels are, if not wholly. */
export interface ImageData {
  readonly width: number;
  readonly height: number;
  readonly entries: PdfDictEntries;
  /** The data with the filter that `entries` name, or samples without one. */
  readonly data: Uint8Array;
  readonly isEncoded: boolean;
  /** A byte a pixel. */
  readonly opacity: Option.Option<Uint8Array>;
}

const uint16 = (data: Uint8Array, at: number): number =>
  ((data[at] ?? 0) << 8) | (data[at + 1] ?? 0);
const uint32 = (data: Uint8Array, at: number): number =>
  uint16(data, at) * 0x1_0000 + uint16(data, at + 2);

const startsWith = (data: Uint8Array, signature: ReadonlyArray<number>): boolean =>
  signature.every((byte, index) => data[index] === byte);

// ---- JPEG -------------------------------------------------------------------

/** Whether a marker starts a frame, which has the image's size: `C0` to `CF` but those of tables. */
const isFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

const jpegSpaces = new Map([
  [1, "DeviceGray"],
  [3, "DeviceRGB"],
  [4, "DeviceCMYK"],
]);

const jpegData = (data: Uint8Array): Option.Option<ImageData> => {
  if (!startsWith(data, [0xff, 0xd8])) return Option.none();
  let isAdobe = false;
  for (let at = 2; at + 9 < data.length;) {
    if (data[at] !== 0xff) return Option.none();
    const marker = data[at + 1]!;
    // a marker may have any number of fill bytes before it
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (isFrame(marker)) {
      const components = data[at + 9] ?? 0;
      return Option.map(Option.fromUndefinedOr(jpegSpaces.get(components)), (space) => ({
        height: uint16(data, at + 5),
        width: uint16(data, at + 7),
        entries: {
          ColorSpace: pdfName(space),
          BitsPerComponent: data[at + 4],
          Filter: pdfName("DCTDecode"),
          // Adobe's own programs write the inks of a JPEG the other way around
          Decode: isAdobe && components === 4 ? pdfArray([1, 0, 1, 0, 1, 0, 1, 0]) : undefined,
        },
        data,
        isEncoded: true,
        opacity: Option.none(),
      }));
    }
    isAdobe ||=
      marker === 0xee && startsWith(data.subarray(at + 4), [0x41, 0x64, 0x6f, 0x62, 0x65]);
    at += 2 + uint16(data, at + 2);
  }
  return Option.none();
};

// ---- JPEG 2000 --------------------------------------------------------------

const jpeg2000Data = (data: Uint8Array): Option.Option<ImageData> =>
  Option.map(
    Option.filter(imageInfo(data), ({ mediaType }) => mediaType === "image/jp2"),
    ({ width, height }) => ({
      width,
      height,
      // the file says what its colours are
      entries: { Filter: pdfName("JPXDecode") },
      data,
      isEncoded: true,
      opacity: Option.none(),
    }),
  );

// ---- PNG --------------------------------------------------------------------

/** How many samples a pixel of each colour type has. */
const CHANNELS = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);

interface Png {
  readonly width: number;
  readonly height: number;
  readonly bits: number;
  readonly type: number;
  readonly channels: number;
  readonly isInterlaced: boolean;
  /** The data of the chunks the pixels are in, a zlib stream. */
  readonly data: Uint8Array;
  readonly palette: Uint8Array;
  /** `tRNS`: how opaque each colour of a palette is, or the one colour that is clear. */
  readonly transparency: Option.Option<Uint8Array>;
}

const parsePng = (file: Uint8Array): Option.Option<Png> => {
  if (!startsWith(file, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return Option.none();
  const chunks: Array<{ readonly type: string; readonly data: Uint8Array }> = [];
  for (let at = 8; at + 8 <= file.length;) {
    const length = uint32(file, at);
    chunks.push({
      type: new TextDecoder("latin1").decode(file.subarray(at + 4, at + 8)),
      data: file.subarray(at + 8, at + 8 + length),
    });
    at += 12 + length;
  }
  const find = (type: string): Option.Option<Uint8Array> =>
    Option.map(
      Array.findFirst(chunks, (chunk) => chunk.type === type),
      ({ data }) => data,
    );
  return Option.gen(function* () {
    const header = yield* find("IHDR");
    const type = header[9] ?? -1;
    const channels = yield* Option.fromUndefinedOr(CHANNELS.get(type));

    return {
      width: uint32(header, 0),
      height: uint32(header, 4),
      bits: header[8] ?? 0,
      type,
      channels,
      isInterlaced: header[12] === 1,
      data: concatBytes(chunks.filter((chunk) => chunk.type === "IDAT").map(({ data }) => data)),
      palette: Option.getOrElse(find("PLTE"), () => new Uint8Array()),
      transparency: find("tRNS"),
    };
  });
};

const rowBytes = (width: number, bits: number): number => Math.ceil((width * bits) / 8);

/** Where the pixels of each pass of an interlaced PNG are: the first, and how far apart. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** Puts a pixel of one row at a place in another. */
const copyPixel = (
  from: Uint8Array,
  column: number,
  to: Uint8Array,
  target: number,
  bits: number,
): void => {
  if (bits >= 8) {
    const size = bits / 8;
    to.set(from.subarray(column * size, (column + 1) * size), target * size);
    return;
  }
  const bit = column * bits;
  const value = ((from[bit >> 3] ?? 0) >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
  const place = target * bits;
  to[place >> 3]! |= value << (8 - bits - (place & 7));
};

/** A PNG's samples in rows of whole bytes. */
const samplesOf = (png: Png): Uint8Array => {
  const { width, height, bits, channels, data, isInterlaced } = png;
  const pixelBits = bits * channels;
  const pixelBytes = Math.max(1, pixelBits >> 3);
  const size = rowBytes(width, pixelBits);
  const limit = DEFAULT_PDF_LIMITS.maxStreamSize;
  // a small file can claim any size
  if (size * height > limit) throw tooLarge("FlateDecode", limit);
  // rows that the file is too short for stay as zeros
  const out = new Uint8Array(size * height);
  const filtered = applyFilter("FlateDecode", data, Option.none(), limit);
  if (!isInterlaced) {
    out.set(pngUnpredict(filtered, pixelBytes, size).subarray(0, out.length));
    return out;
  }
  let at = 0;
  for (const [left, top, across, down] of PASSES) {
    const columns = Math.ceil((width - left) / across);
    const rows = Math.ceil((height - top) / down);
    if (columns <= 0 || rows <= 0) continue;
    const passSize = rowBytes(columns, pixelBits);
    const pass = pngUnpredict(
      filtered.subarray(at, at + (passSize + 1) * rows),
      pixelBytes,
      passSize,
    );
    at += (passSize + 1) * rows;
    for (let index = 0; index < columns * rows; index++) {
      const row = Math.floor(index / columns);
      const column = index % columns;
      copyPixel(
        pass.subarray(row * passSize),
        column,
        out.subarray((top + row * down) * size),
        left + column * across,
        pixelBits,
      );
    }
  }
  return out;
};

const colourSpace = ({ type, palette }: Png): PdfDictEntries[string] =>
  type === 3
    ? pdfArray([
        pdfName("Indexed"),
        pdfName("DeviceRGB"),
        Math.max(0, Math.floor(palette.length / 3) - 1),
        pdfString(palette, true),
      ])
    : pdfName(type === 0 || type === 4 ? "DeviceGray" : "DeviceRGB");

/** The colours and the opacity of pixels that have both, the opacity by its upper byte. */
const parted = (png: Png): readonly [colours: Uint8Array, opacity: Uint8Array] => {
  const { width, height, bits, channels } = png;
  const samples = samplesOf(png);
  const pixel = (channels * bits) / 8;
  const own = pixel - bits / 8;
  const colours = new Uint8Array(width * height * own);
  const opacity = new Uint8Array(width * height);
  for (let index = 0; index < opacity.length; index++) {
    for (let byte = 0; byte < own; byte++)
      colours[index * own + byte] = samples[index * pixel + byte]!;
    opacity[index] = samples[index * pixel + own]!;
  }
  return [colours, opacity];
};

/** How opaque each pixel of a palette's image is. */
const paletteOpacity = (
  { width, height, bits }: Png,
  samples: Uint8Array,
  transparency: Uint8Array,
): Uint8Array => {
  const size = rowBytes(width, bits);
  return Uint8Array.from({ length: width * height }, (_, index) => {
    const bit = (index % width) * bits;
    const byte = samples[Math.floor(index / width) * size + (bit >> 3)]!;
    return transparency[(byte >> (8 - bits - (bit & 7))) & ((1 << bits) - 1)] ?? 255;
  });
};

const pngData = (file: Uint8Array): Option.Option<ImageData> =>
  Option.map(parsePng(file), (png) => {
    const { width, height, bits, type, channels, data, transparency } = png;
    const shared = { width, height };
    const entries = { ColorSpace: colourSpace(png), BitsPerComponent: bits };
    if (type === 4 || type === 6) {
      const [colours, opacity] = parted(png);
      return { ...shared, entries, data: colours, isEncoded: false, opacity: Option.some(opacity) };
    }
    if (type === 3 && Option.isSome(transparency)) {
      const samples = samplesOf(png);
      const opacity = Option.some(paletteOpacity(png, samples, transparency.value));
      return { ...shared, entries, data: samples, isEncoded: false, opacity };
    }
    // the one colour that is clear, as the range from it to itself
    const clear = Option.map(transparency, (colour) =>
      pdfArray(
        Array.makeBy(channels, (index) => uint16(colour, index * 2)).flatMap((sample) => [
          sample,
          sample,
        ]),
      ),
    );
    const keyed = { ...entries, Mask: Option.getOrUndefined(clear) };
    if (png.isInterlaced)
      return {
        ...shared,
        entries: keyed,
        data: samplesOf(png),
        isEncoded: false,
        opacity: Option.none(),
      };
    return {
      ...shared,
      entries: {
        ...keyed,
        Filter: pdfName("FlateDecode"),
        DecodeParms: pdfDict({
          Predictor: 15,
          Colors: channels,
          BitsPerComponent: bits,
          Columns: width,
        }),
      },
      data,
      isEncoded: true,
      opacity: Option.none(),
    };
  });

/** A picture file as PDF has it; none when it is of another type, or damaged. */
export const imageData = (file: Uint8Array): Option.Option<ImageData> =>
  Option.flatten(
    Result.getSuccess(
      Result.try(() =>
        Option.firstSomeOf([jpegData(file), pngData(file), jpeg2000Data(file)]).pipe(
          Option.filter(({ width, height }) => width > 0 && height > 0),
        ),
      ),
    ),
  );

/** Adds an image to a file. */
export const writeImage = (pdf: PdfBuilder, image: ImageData): PdfRef => {
  const { width, height, data, isEncoded, opacity } = image;
  const shared = {
    Type: pdfName("XObject"),
    Subtype: pdfName("Image"),
    Width: width,
    Height: height,
  };
  const mask = Option.map(opacity, (values) =>
    pdf.add(
      flateStream(values, { ...shared, ColorSpace: pdfName("DeviceGray"), BitsPerComponent: 8 }),
    ),
  );
  const entries = { ...shared, ...image.entries, SMask: Option.getOrUndefined(mask) };
  return pdf.add(isEncoded ? pdfStream(pdfDict(entries), data) : flateStream(data, entries));
};
