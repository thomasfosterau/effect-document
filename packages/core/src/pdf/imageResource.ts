/**
 * A page's images as picture files. JPEG and JPEG 2000 data is a file as it
 * is, fax data becomes a TIFF and samples a PNG, transparent where the
 * image's mask says. What is left are JBIG2 data and colour spaces that take
 * a function to compute, such as those of spot colours.
 */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { Resource } from "../schema/index.ts";
import type { PdfFile } from "./cos/file.ts";
import type { Decoded } from "./cos/filters.ts";
import { isLimitError } from "./cos/limits.ts";
import {
  type PdfDict,
  type PdfStream,
  isArray,
  isName,
  isStream,
  isString,
} from "./cos/objects.ts";
import {
  type Components,
  componentsOf,
  imageEntry,
  imageSize,
  isStencil,
  sampleBits,
} from "./imageDict.ts";
import { faxFile, pngFile } from "./imageFiles.ts";

/** An image as a file. */
export interface ImageFile {
  readonly resource: Resource;
  /** Whether the image has a mask that its file is without. */
  readonly unmasked: boolean;
}

/** An image's samples, and how they make colours. */
interface Samples {
  readonly width: number;
  readonly height: number;
  readonly bits: number;
  readonly components: Components;
  /** The rows from top to bottom, each of whole bytes. */
  readonly data: Uint8Array;
  /** The RGB triples that the samples are indexes of. */
  readonly palette: Option.Option<Uint8Array>;
  /** What the least and the greatest sample of each component stand for, where it isn't 0 and 1. */
  readonly decode: Option.Option<ReadonlyArray<number>>;
}

/** Values of 8 bits for each pixel, one (gray) or three (RGB). */
interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly channels: 1 | 3;
  readonly values: Uint8Array;
}

const numbersIn = (
  file: PdfFile,
  dict: PdfDict,
  key: string,
  short: string,
): Option.Option<ReadonlyArray<number>> =>
  imageEntry(file, dict, key, short).pipe(
    Option.filter(isArray),
    Option.map(({ items }) => items.map((item) => file.resolve(item)).filter(Predicate.isNumber)),
  );

const isUsual = (decode: ReadonlyArray<number>): boolean =>
  decode.every((value, index) => value === index % 2);

/** The `/Decode` of an image that isn't the usual one. */
const decodeOf = (
  file: PdfFile,
  dict: PdfDict,
  components: number,
): Option.Option<ReadonlyArray<number>> =>
  Option.filter(
    numbersIn(file, dict, "Decode", "D"),
    (decode) => decode.length === components * 2 && !isUsual(decode),
  );

/** CMYK to RGB, without a colour profile. */
const withoutInk = (ink: number, black: number): number =>
  Math.round(((255 - ink) * (255 - black)) / 255);

/** Colours of 8 bits a component, as RGB triples. */
const inRgb = (values: Uint8Array, components: Components): Uint8Array => {
  if (components === 3) return values;
  const count = Math.floor(values.length / components);
  const out = new Uint8Array(count * 3);
  for (let index = 0; index < count; index++)
    for (let channel = 0; channel < 3; channel++)
      out[index * 3 + channel] =
        components === 1
          ? values[index]!
          : withoutInk(values[index * 4 + channel]!, values[index * 4 + 3]!);
  return out;
};

/** The palette of an `Indexed` colour space, `[/Indexed base hival lookup]`. */
const paletteOf = (file: PdfFile, dict: PdfDict): Option.Option<Uint8Array> =>
  Option.gen(function* () {
    const space = yield* Option.filter(imageEntry(file, dict, "ColorSpace", "CS"), isArray);
    const [family, base, last, lookup] = space.items.map((item) => file.resolve(item));
    if (!isName(family, "Indexed") && !isName(family, "I")) return yield* Option.none();
    const components = yield* componentsOf(file, base);
    const table = isStream(lookup)
      ? file.decodeImage(lookup).data
      : isString(lookup)
        ? lookup.bytes
        : new Uint8Array();
    const colours = Math.min(Predicate.isNumber(last) ? last + 1 : 256, 256);
    // one that is cut short goes on in black
    const whole = new Uint8Array(Math.max(1, colours) * components);
    whole.set(table.subarray(0, whole.length));

    return inRgb(whole, components);
  });

const SAMPLE_BITS = new Set([1, 2, 4, 8, 16]);

const rowBytes = (width: number, components: number, bits: number): number =>
  Math.ceil((width * components * bits) / 8);

/** The data at its full length: one that is cut short goes on in zeros, if at least half is there. */
const whole = (data: Uint8Array, length: number): Option.Option<Uint8Array> => {
  if (data.length >= length) return Option.some(data.subarray(0, length));
  if (data.length * 2 < length) return Option.none();
  const out = new Uint8Array(length);
  out.set(data);
  return Option.some(out);
};

const samplesOf = (file: PdfFile, dict: PdfDict, decoded: Uint8Array): Option.Option<Samples> =>
  Option.gen(function* () {
    const { width, height } = yield* imageSize(file, dict);
    const bits = sampleBits(file, dict);
    const palette = isStencil(file, dict) ? Option.none() : paletteOf(file, dict);
    const components =
      isStencil(file, dict) || Option.isSome(palette)
        ? 1
        : yield* Option.flatMap(imageEntry(file, dict, "ColorSpace", "CS"), (space) =>
            componentsOf(file, space),
          );
    if (!SAMPLE_BITS.has(bits) || (Option.isSome(palette) && bits === 16))
      return yield* Option.none();
    const data = yield* whole(decoded, rowBytes(width, components, bits) * height);

    return {
      width,
      height,
      bits,
      components,
      data,
      palette,
      decode: Option.isSome(palette) ? Option.none() : decodeOf(file, dict, components),
    };
  });

/** The samples one by one, in the order of the pixels, those of 16 bits by their upper 8. */
const unpacked = ({ width, height, bits, components, data }: Samples): Uint8Array => {
  const perRow = width * components;
  const size = rowBytes(width, components, bits);
  const out = new Uint8Array(perRow * height);
  const greatest = (1 << Math.min(bits, 8)) - 1;
  for (let row = 0; row < height; row++)
    for (let index = 0; index < perRow; index++) {
      const bit = index * bits;
      const byte = data[row * size + (bit >> 3)]!;
      out[row * perRow + index] = bits >= 8 ? byte : (byte >> (8 - bits - (bit & 7))) & greatest;
    }
  return out;
};

/** What each value of a component's samples is in 8 bits. */
const scaleOf = ({ bits, decode }: Samples, component: number): Uint8Array => {
  const greatest = (1 << Math.min(bits, 8)) - 1;
  const from = Option.match(decode, { onNone: () => 0, onSome: (all) => all[component * 2] ?? 0 });
  const to = Option.match(decode, {
    onNone: () => 1,
    onSome: (all) => all[component * 2 + 1] ?? 1,
  });
  return Uint8Array.from({ length: greatest + 1 }, (_, value) =>
    Math.round(255 * Math.max(0, Math.min(1, from + (value / greatest) * (to - from)))),
  );
};

/** The colours of an image. */
const pixelsOf = (samples: Samples): Pixels => {
  const { width, height, components, palette } = samples;
  const raw = unpacked(samples);
  if (Option.isSome(palette)) {
    const values = new Uint8Array(raw.length * 3);
    raw.forEach((entry, index) =>
      values.set(palette.value.subarray(entry * 3, entry * 3 + 3), index * 3),
    );
    return { width, height, channels: 3, values };
  }
  const scales = Array.makeBy(components, (component) => scaleOf(samples, component));
  for (let index = 0; index < raw.length; index++)
    raw[index] = scales[index % components]![raw[index]!]!;
  return components === 1
    ? { width, height, channels: 1, values: raw }
    : { width, height, channels: 3, values: inRgb(raw, components) };
};

/** An image that is a mask of another, as how opaque each pixel is. */
const maskPixels = (file: PdfFile, mask: PdfStream): Option.Option<Pixels> =>
  Option.gen(function* () {
    const decoded = file.decodeImage(mask);
    if (Option.isSome(decoded.imageFilter)) return yield* Option.none();
    const pixels = pixelsOf(yield* samplesOf(file, mask.dict, decoded.data));
    if (pixels.channels !== 1) return yield* Option.none();

    // a stencil has ones where nothing is painted
    return isStencil(file, mask.dict)
      ? { ...pixels, values: pixels.values.map((value) => 255 - value) }
      : pixels;
  });

/** The colours from `/Mask [min max …]` that are not painted, as how opaque each pixel is. */
const keyedPixels = (samples: Samples, key: ReadonlyArray<number>): Pixels => {
  const { width, height, components, bits } = samples;
  const raw = unpacked(samples);
  const shift = bits === 16 ? 8 : 0;
  const values = new Uint8Array(width * height).fill(255);
  for (let pixel = 0; pixel < values.length; pixel++) {
    let isClear = true;
    for (let component = 0; component < components && isClear; component++) {
      const value = raw[pixel * components + component]!;
      isClear = value >= key[component * 2]! >> shift && value <= key[component * 2 + 1]! >> shift;
    }
    if (isClear) values[pixel] = 0;
  }
  return { width, height, channels: 1, values };
};

/** What an image says of its transparency. */
type Mask =
  | { readonly _tag: "None" }
  /** One that can't be read. */
  | { readonly _tag: "Unread" }
  | { readonly _tag: "Opacity"; readonly pixels: Pixels };

const NO_MASK: Mask = { _tag: "None" };

const maskOf = (file: PdfFile, dict: PdfDict, samples: Option.Option<Samples>): Mask => {
  const image = Option.orElse(
    Option.filter(Option.some(file.lookup(dict, "SMask")), isStream),
    () => Option.filter(Option.some(file.lookup(dict, "Mask")), isStream),
  );
  const key = numbersIn(file, dict, "Mask", "Mask");
  if (Option.isNone(image) && Option.isNone(key)) return NO_MASK;
  if (Option.isNone(samples)) return { _tag: "Unread" };
  const pixels = Option.isSome(image)
    ? maskPixels(file, image.value)
    : Option.map(
        Option.filter(key, (range) => range.length >= samples.value.components * 2),
        (range) => keyedPixels(samples.value, range),
      );
  return Option.match(pixels, {
    onNone: (): Mask => ({ _tag: "Unread" }),
    onSome: (opacity): Mask => ({ _tag: "Opacity", pixels: opacity }),
  });
};

/** Colours and how opaque they are, in one image as large as the larger of them. */
const blended = (colours: Pixels, opacity: Pixels): Uint8Array => {
  const width = Math.max(colours.width, opacity.width);
  const height = Math.max(colours.height, opacity.height);
  const { channels } = colours;
  const rows = new Uint8Array(width * height * (channels + 1));
  let at = 0;
  for (let row = 0; row < height; row++) {
    const colourRow = Math.floor((row * colours.height) / height) * colours.width;
    const opacityRow = Math.floor((row * opacity.height) / height) * opacity.width;
    for (let column = 0; column < width; column++) {
      const from = (colourRow + Math.floor((column * colours.width) / width)) * channels;
      for (let channel = 0; channel < channels; channel++)
        rows[at++] = colours.values[from + channel]!;
      rows[at++] = opacity.values[opacityRow + Math.floor((column * opacity.width) / width)]!;
    }
  }
  return rows;
};

const PNG_ONLY = { palette: Option.none(), clear: Option.none() } as const;

/** The samples as they are, which a PNG can hold: gray, RGB of whole bytes, or a palette. */
const plainPng = (samples: Samples): Option.Option<Uint8Array> => {
  const { width, height, bits, components, data, palette, decode } = samples;
  if (Option.isSome(decode) || components === 4 || (components === 3 && bits < 8))
    return Option.none();
  const colours = Option.isSome(palette) ? "palette" : components === 1 ? "gray" : "rgb";
  return Option.some(
    pngFile({ width, height, bits, colours, rows: data, palette, clear: Option.none() }),
  );
};

/** A stencil as black where it paints, as the colour it is painted in isn't known, and clear elsewhere. */
const stencilPng = ({ width, height, data, decode }: Samples): Uint8Array =>
  pngFile({
    width,
    height,
    bits: 1,
    colours: "gray",
    rows: Option.isSome(decode) ? data.map((byte) => byte ^ 0xff) : data,
    palette: Option.none(),
    clear: Option.some(1),
  });

/** How many bytes the pixels of an image take as they are put in a file: with those of its mask, if it has one. */
const sizeInMemory = (file: PdfFile, dict: PdfDict): number => {
  const masks = [file.lookup(dict, "SMask"), file.lookup(dict, "Mask")];
  const isPlain = masks.every(Predicate.isNull) && Option.isNone(decodeOf(file, dict, 1));
  const sizes = [dict, ...masks.filter(isStream).map((mask) => mask.dict)].flatMap((own) =>
    Option.toArray(imageSize(file, own)),
  );
  const most = (side: "width" | "height"): number =>
    sizes.reduce((total, size) => Math.max(total, size[side]), 0);
  return Math.ceil(
    most("width") * most("height") * (isPlain ? (sampleBits(file, dict) * 3) / 8 : 4),
  );
};

const sampledFile = (
  file: PdfFile,
  dict: PdfDict,
  decoded: Uint8Array,
): Option.Option<ImageFile> => {
  if (sizeInMemory(file, dict) > file.limits.maxStreamSize) return Option.none();
  return Option.map(samplesOf(file, dict, decoded), (samples) => {
    const stencil = isStencil(file, dict);
    const mask = stencil ? NO_MASK : maskOf(file, dict, Option.some(samples));
    const bytes = stencil
      ? stencilPng(samples)
      : Match.value(mask).pipe(
          Match.tag("Opacity", ({ pixels: opacity }) => {
            const colours = pixelsOf(samples);
            return pngFile({
              width: Math.max(colours.width, opacity.width),
              height: Math.max(colours.height, opacity.height),
              bits: 8,
              colours: colours.channels === 1 ? "grayAlpha" : "rgbAlpha",
              rows: blended(colours, opacity),
              ...PNG_ONLY,
            });
          }),
          Match.orElse(() =>
            Option.getOrElse(plainPng(samples), () => {
              const { width, height, channels, values } = pixelsOf(samples);
              const colours = channels === 1 ? "gray" : "rgb";
              return pngFile({ width, height, bits: 8, colours, rows: values, ...PNG_ONLY });
            }),
          ),
        );
    return {
      resource: new Resource({ mediaType: "image/png", bytes }),
      unmasked: Predicate.isTagged(mask, "Unread"),
    };
  });
};

/** Fax data as a file; none when its rows are aligned to bytes, which a TIFF has no way to say. */
const faxResource = (
  file: PdfFile,
  dict: PdfDict,
  { data, imageParms }: Decoded,
): Option.Option<Resource> => {
  const setting = (key: string) => Option.map(imageParms, (parms) => file.lookup(parms, key));
  const isOn = (key: string): boolean => Option.contains(setting(key), true);
  const numberOf = (key: string, otherwise: number): number =>
    Option.getOrElse(Option.filter(setting(key), Predicate.isNumber), () => otherwise);
  if (isOn("EncodedByteAlign")) return Option.none();
  return Option.map(imageSize(file, dict), ({ width, height }) => {
    const columns = numberOf("Columns", 1728);
    return new Resource({
      mediaType: "image/tiff",
      bytes: faxFile({
        // the data's own width, as it can't be decoded by any other
        width: columns > 0 ? columns : width,
        height,
        data,
        encoding: numberOf("K", 0),
        inverted: isOn("BlackIs1") !== Option.isSome(decodeOf(file, dict, 1)),
      }),
    });
  });
};

const encodedFile = (
  file: PdfFile,
  dict: PdfDict,
  filter: string,
  decoded: Decoded,
): Option.Option<ImageFile> =>
  Match.value(filter).pipe(
    Match.when(Match.is("DCTDecode", "DCT"), () =>
      Option.some(new Resource({ mediaType: "image/jpeg", bytes: decoded.data.slice() })),
    ),
    Match.when("JPXDecode", () =>
      Option.some(new Resource({ mediaType: "image/jp2", bytes: decoded.data.slice() })),
    ),
    Match.when(Match.is("CCITTFaxDecode", "CCF"), () => faxResource(file, dict, decoded)),
    Match.orElse(() => Option.none<Resource>()),
    Option.map((resource) => ({
      resource,
      unmasked: Predicate.isTagged(maskOf(file, dict, Option.none()), "Unread"),
    })),
  );

/** An image's file, if it can be read, and how many bytes were decoded for it. */
export interface ReadImage {
  readonly image: Option.Option<ImageFile>;
  readonly cost: number;
}

/** An image as a file, or none when it is damaged, too large, or stored in a way that isn't read. */
export const imageFile = (file: PdfFile, stream: PdfStream): ReadImage =>
  // no picture is worth failing the text for, even one past a limit
  Result.match(
    Result.try((): ReadImage => {
      const { dict } = stream;
      const decoded = file.decodeImage(stream);
      return Option.match(decoded.imageFilter, {
        onNone: () => ({
          image: sampledFile(file, dict, decoded.data),
          cost: Math.max(decoded.data.length, sizeInMemory(file, dict)),
        }),
        onSome: (filter) => ({
          image: encodedFile(file, dict, filter, decoded),
          cost: decoded.data.length,
        }),
      });
    }),
    {
      onFailure: (cause) => ({
        image: Option.none(),
        cost: isLimitError(cause) ? file.limits.maxStreamSize : stream.data.length,
      }),
      onSuccess: (read) => read,
    },
  );
