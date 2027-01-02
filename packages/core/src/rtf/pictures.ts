/**
 * Picture files as RTF keeps them, in hex. A bitmap is without the header that
 * makes it a BMP file, and a Windows metafile without the one that gives its
 * size, so these are added in reading and left out in writing.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { EMU_PER_INCH, Image, imageInfo, Resource, str } from "../schema/index.ts";
import { sizeAttributes } from "../io/pictures.ts";

const TWIPS_PER_INCH = 1440;
export const EMU_PER_TWIP = EMU_PER_INCH / TWIPS_PER_INCH;

/** The media type of a picture by its control word. */
const KINDS = new Map([
  ["pngblip", "image/png"],
  ["jpegblip", "image/jpeg"],
  ["emfblip", "image/x-emf"],
  ["wmetafile", "image/x-wmf"],
  ["dibitmap", "image/bmp"],
]);

const SIZES = ["picw", "pich", "picwgoal", "pichgoal", "picscalex", "picscaley"];

/** The size of the header of a BMP file, and of that of a metafile. */
const BMP_HEADER = 14;
const WMF_HEADER = 22;
/** How a metafile with a header begins. */
const WMF_KEY = 0x9ac6cdd7;

const startsWith = (bytes: Uint8Array, signature: ReadonlyArray<number>): boolean =>
  signature.every((byte, index) => bytes[index] === byte);
const isWmfWithHeader = (bytes: Uint8Array): boolean => startsWith(bytes, [0xd7, 0xcd, 0xc6, 0x9a]);
const isBmpFile = (bytes: Uint8Array): boolean => startsWith(bytes, [0x42, 0x4d]);

/** `bytes` after a header of `size` bytes that `write` fills. */
const withHeader = (
  bytes: Uint8Array,
  size: number,
  write: (header: DataView) => void,
): Uint8Array => {
  const out = new Uint8Array(size + bytes.length);
  write(new DataView(out.buffer));
  out.set(bytes, size);
  return out;
};

/** How far into a bitmap its pixels are: after its header, its colour masks and its palette. */
const pixelOffset = (bitmap: Uint8Array): number => {
  const view = new DataView(bitmap.buffer, bitmap.byteOffset, bitmap.byteLength);
  const header = view.getUint32(0, true);
  // the header of OS/2's bitmaps, whose colours are three bytes each
  if (header === 12) {
    const bits = view.getUint16(10, true);
    return header + (bits <= 8 ? 3 * 2 ** bits : 0);
  }
  const bits = view.getUint16(14, true);
  const masks = header === 40 && view.getUint32(16, true) === 3 ? 12 : 0;
  const used = view.getUint32(32, true);
  return header + masks + 4 * (used === 0 && bits <= 8 ? 2 ** bits : used);
};

/** A bitmap as a BMP file. */
const bmpFile = (bitmap: Uint8Array): Uint8Array =>
  isBmpFile(bitmap) || bitmap.length < 40
    ? bitmap
    : withHeader(bitmap, BMP_HEADER, (header) => {
        header.setUint16(0, 0x42_4d);
        header.setUint32(2, BMP_HEADER + bitmap.length, true);
        header.setUint32(10, BMP_HEADER + pixelOffset(bitmap), true);
      });

/** A metafile drawn at a size in twips, as a WMF file. */
const wmfFile = (metafile: Uint8Array, [width, height]: readonly [number, number]): Uint8Array =>
  isWmfWithHeader(metafile)
    ? metafile
    : withHeader(metafile, WMF_HEADER, (header) => {
        const fit = Math.min(1, 32_767 / Math.max(width, height));
        header.setUint32(0, WMF_KEY, true);
        header.setInt16(10, Math.round(width * fit), true);
        header.setInt16(12, Math.round(height * fit), true);
        header.setUint16(14, Math.max(1, Math.round(TWIPS_PER_INCH * fit)), true);
        const sum = Array.reduce(
          Array.range(0, 9),
          0,
          (total, word) => total ^ header.getUint16(word * 2, true),
        );
        header.setUint16(20, sum, true);
      });

/** The value of each hex digit by its character code, and -1 for other characters. */
const DIGITS = Int8Array.from({ length: 128 }, (_, code) => {
  const digit = Number.parseInt(String.fromCharCode(code), 16);
  return Number.isNaN(digit) ? -1 : digit;
});

const fromHex = (hex: string): Uint8Array => {
  const out = new Uint8Array(hex.length >> 1);
  let length = 0;
  let high = -1;
  for (let index = 0; index < hex.length; index++) {
    const digit = DIGITS[hex.charCodeAt(index)] ?? -1;
    if (digit < 0) continue;
    if (high < 0) high = digit;
    else {
      out[length++] = (high << 4) | digit;
      high = -1;
    }
  }
  return out.subarray(0, length);
};

/** What is said of a picture, or of the shape that holds it, one property (`\sp`) after another. */
export class DrawingProperties {
  name = "";
  private readonly values = new Map<string, string>();

  /** A part of the value of the property `name`. */
  value(text: string): void {
    if (this.name === "wzDescription" || this.name === "wzTooltip")
      this.values.set(this.name, (this.values.get(this.name) ?? "") + text);
  }

  private said(name: string): Option.Option<string> {
    return Option.filter(
      Option.fromUndefinedOr(this.values.get(name)),
      (value) => value.trim() !== "",
    );
  }
  get alt(): Option.Option<string> {
    return this.said("wzDescription");
  }
  get title(): Option.Option<string> {
    return this.said("wzTooltip");
  }
}

/** A `\pict` group as it is read. */
export class PictureReader {
  readonly properties = new DrawingProperties();
  private mediaType = Option.none<string>();
  private readonly sizes = new Map<string, number>();
  private readonly hex: Array<string> = [];
  private readonly binary: Array<string> = [];

  word(word: string, count?: number): void {
    const mediaType = KINDS.get(word);
    if (mediaType !== undefined) this.mediaType = Option.some(mediaType);
    else if (SIZES.includes(word) && count !== undefined) this.sizes.set(word, count);
  }
  digits(text: string): void {
    this.hex.push(text);
  }
  /** The bytes of a `\bin`, a character each. */
  bytes(text: string): void {
    this.binary.push(text);
  }

  /** Its size in twips, as scaled. */
  private get size(): Option.Option<readonly [number, number]> {
    const length = (goal: string, scale: string) =>
      (this.sizes.get(goal) ?? 0) * ((this.sizes.get(scale) ?? 100) / 100);
    return Option.liftPredicate(
      [length("picwgoal", "picscalex"), length("pichgoal", "picscaley")] as const,
      ([width, height]) => width > 0 && height > 0,
    );
  }

  /** The picture's file, if it is of a kind that has one. */
  get file(): Option.Option<Resource> {
    const data = Array.isReadonlyArrayEmpty(this.binary)
      ? fromHex(this.hex.join(""))
      : Uint8Array.from(this.binary.join(""), (char) => char.charCodeAt(0));
    if (data.byteLength === 0) return Option.none();
    return Option.map(this.mediaType, (mediaType) => {
      // a metafile's own size is in hundredths of a millimetre
      const own = (word: string) => ((this.sizes.get(word) ?? 0) * TWIPS_PER_INCH) / 2540;
      const bytes =
        mediaType === "image/bmp"
          ? bmpFile(data)
          : mediaType === "image/x-wmf"
            ? wmfFile(
                data,
                Option.getOrElse(this.size, () => [own("picw"), own("pich")] as const),
              )
            : data;
      // a GIF, say, may be called a PNG
      const info = imageInfo(bytes);
      return new Resource({
        mediaType: Option.getOrElse(
          Option.map(info, (known) => known.mediaType),
          () => mediaType,
        ),
        bytes,
      });
    });
  }

  /** The picture as an image whose file is at `url`; what it lacks is taken from the shape that holds it. */
  image(url: string, shape: Option.Option<DrawingProperties>): Image {
    const said = (read: (properties: DrawingProperties) => Option.Option<string>) =>
      Option.orElse(read(this.properties), () => Option.flatMap(shape, read));
    return new Image({
      attr: Option.map(this.size, ([width, height]) =>
        sizeAttributes([width * EMU_PER_TWIP, height * EMU_PER_TWIP]),
      ),
      alt: Option.toArray(said(({ alt }) => alt)).map((text) => str(text)),
      target: { url, title: said(({ title }) => title) },
    });
  }
}

/** Each byte as two hex digits. */
const HEX = globalThis.Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

/** The digits of a line, as Word breaks them. */
const LINE_BYTES = 64;

const toHex = (bytes: Uint8Array, eol: string): string => {
  const lines: Array<string> = [];
  for (let start = 0; start < bytes.length; start += LINE_BYTES) {
    let line = "";
    for (const byte of bytes.subarray(start, start + LINE_BYTES)) line += HEX[byte];
    lines.push(line);
  }
  return lines.join(eol);
};

/** A file as RTF holds it: the control word of its kind, and the bytes; none for a kind RTF has not. */
const embedded = ({
  mediaType,
  bytes,
}: Resource): Option.Option<readonly [word: string, bytes: Uint8Array]> => {
  // the content says what a file is better than its type does
  const type = Option.match(imageInfo(bytes), {
    onNone: () => mediaType,
    onSome: (info) => info.mediaType,
  });
  const word = Array.findFirst(KINDS, ([, kind]) => kind === type);
  return Option.map(word, ([name]) => {
    if (name === "dibitmap")
      return ["dibitmap0", bytes.subarray(isBmpFile(bytes) ? BMP_HEADER : 0)];
    return name === "wmetafile"
      ? ["wmetafile8", bytes.subarray(isWmfWithHeader(bytes) ? WMF_HEADER : 0)]
      : [name, bytes];
  });
};

/** A length in EMU in twips, at least one. */
const twips = (emu: number): number => Math.max(1, Math.round(emu / EMU_PER_TWIP));

/** A file as a `\pict`, drawn at a size in EMU; none for a kind RTF has not. `properties` are its `\sp` groups. */
export const pictureGroup = (
  file: Resource,
  [width, height]: readonly [number, number],
  properties: string,
  eol: string,
): Option.Option<string> =>
  Option.map(embedded(file), ([word, bytes]) => {
    // pixels, or a metafile's hundredths of a millimetre
    const own = Option.match(imageInfo(bytes), {
      onNone: () => [width, height].map((emu) => Math.max(1, Math.round(emu / 360))),
      onSome: (info) => [info.width, info.height].map(Math.round),
    });
    return (
      `{\\pict${properties === "" ? "" : `{\\*\\picprop${properties}}`}` +
      `\\picw${own[0]}\\pich${own[1]}\\picwgoal${twips(width)}\\pichgoal${twips(height)}\\${word}${eol}` +
      `${toHex(bytes, eol)}}`
    );
  });
