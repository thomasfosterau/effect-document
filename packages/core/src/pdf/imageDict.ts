/** Image dictionaries, of Image XObjects and of inline images, whose keys and names are abbreviated. */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { PdfFile } from "./cos/file.ts";
import { type PdfDict, type PdfObject, isArray, isName, isStream } from "./cos/objects.ts";

/** Samples per pixel: 1 (gray), 3 (RGB) or 4 (CMYK). */
export type Components = 1 | 3 | 4;

/** An image dictionary entry under its full or its inline-image (abbreviated) key. */
export const imageEntry = (
  file: PdfFile,
  dict: PdfDict,
  key: string,
  short: string,
): Option.Option<PdfObject> =>
  Option.orElse(Option.fromNullishOr(file.lookup(dict, key)), () =>
    Option.fromNullishOr(file.lookup(dict, short)),
  );

/** A positive pixel count from an image dictionary entry. */
const dimension = (
  file: PdfFile,
  dict: PdfDict,
  key: string,
  short: string,
): Option.Option<number> =>
  Option.filter(
    imageEntry(file, dict, key, short),
    (value): value is number => Predicate.isNumber(value) && value >= 1,
  );

/** An image's size in pixels; none when the dictionary lacks it. */
export const imageSize = (
  file: PdfFile,
  dict: PdfDict,
): Option.Option<{ readonly width: number; readonly height: number }> =>
  Option.all({
    width: dimension(file, dict, "Width", "W"),
    height: dimension(file, dict, "Height", "H"),
  });

/** Whether an image is a stencil mask: one bit per pixel, that says where to paint. */
export const isStencil = (file: PdfFile, dict: PdfDict): boolean =>
  Option.contains(imageEntry(file, dict, "ImageMask", "IM"), true);

/** Bits per sample; 1 for a stencil and 8 where the dictionary doesn't say. */
export const sampleBits = (file: PdfFile, dict: PdfDict): number =>
  isStencil(file, dict)
    ? 1
    : Option.getOrElse(
        Option.filter(imageEntry(file, dict, "BitsPerComponent", "BPC"), Predicate.isNumber),
        () => 8,
      );

/** Samples per pixel for the device and CIE-based colour spaces; none for the rest. */
export const componentsOf = (file: PdfFile, space?: PdfObject): Option.Option<Components> => {
  if (isName(space)) {
    return Match.value(space.name).pipe(
      Match.when(Match.is("DeviceGray", "G", "CalGray"), () => Option.some<Components>(1)),
      Match.when(Match.is("DeviceRGB", "RGB", "CalRGB"), () => Option.some<Components>(3)),
      Match.when(Match.is("DeviceCMYK", "CMYK"), () => Option.some<Components>(4)),
      Match.orElse(() => Option.none()),
    );
  }
  if (!isArray(space)) return Option.none();
  const [family, arg] = space.items.map((item) => file.resolve(item));
  if (!isName(family)) return Option.none();
  if (family.name !== "ICCBased" || !isStream(arg)) return componentsOf(file, family);
  return Option.filter(
    file.lookupNumber(arg.dict, "N"),
    (count): count is Components => count === 1 || count === 3 || count === 4,
  );
};
