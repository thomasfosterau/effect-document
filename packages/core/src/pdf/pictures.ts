/**
 * Which of a file's images are pictures of its content, and their files. Left
 * out are those of the page rather than of its text: what the file marks as an
 * artifact, what is at the same place of several pages (a logo), what lies
 * under a page of text (its background, or the scan it was recognised from)
 * and what is too small to be anything but a line.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import type { Diagnostic } from "../profile/index.ts";
import { MediaBag } from "../io/pictures.ts";
import type { Resources } from "../schema/index.ts";
import type { PdfFile } from "./cos/file.ts";
import type { PdfStream } from "./cos/objects.ts";
import { imageFile } from "./imageResource.ts";
import { isAnnotationMcid } from "./text/annotations.ts";
import type { PageImage, PageText } from "./text/extract.ts";
import { type Picture, rectOfImage, sizeOfImage } from "./text/pictures.ts";

/** On how many pages an image has to be at one place to belong to the page. */
const REPEATS = 3;
/** The share of the page that a background covers. */
const COVER = 0.8;
/** How many characters make a page one of text, whose background is none of its content. */
const TEXT = 100;
/** The least width and height of a picture, in points. */
const SMALLEST = 3;

/** An image with the page it is on. */
interface Painted {
  readonly image: PageImage;
  readonly index: number;
  readonly page: PageText;
}

/** The pictures of a file, their files, and what to say of those that are left out. */
export interface Pictures {
  readonly pictures: ReadonlyArray<Picture>;
  readonly resources: Resources;
  readonly diagnostics: ReadonlyArray<Diagnostic>;
}

/** An image's file in the media bag. */
interface StoredImage {
  readonly url: string;
  /** Whether the file is without the image's mask. */
  readonly unmasked: boolean;
}

/** No pictures. */
export const NO_PICTURES: Pictures = { pictures: [], resources: {}, diagnostics: [] };

/** The characters of a page's own text. */
const textLength = ({ glyphs }: PageText): number =>
  glyphs.filter(({ text, mcid }) => text.trim() !== "" && !Option.exists(mcid, isAnnotationMcid))
    .length;

/** Whether an image covers almost all of its page. */
const coversPage = ({ image, page }: Painted): boolean => {
  const [x0, y0, x1, y1] = rectOfImage(image);
  const across = Math.min(x1, page.width) - Math.max(x0, 0);
  const up = Math.min(y1, page.height) - Math.max(y0, 0);
  return across > 0 && up > 0 && across * up >= page.width * page.height * COVER;
};

const isSmall = ({ image }: Painted): boolean =>
  sizeOfImage(image).some((length) => !(length >= SMALLEST));

/** Whether an image is at one place on several pages. */
const repeated = (painted: ReadonlyArray<Painted>): ((one: Painted) => boolean) => {
  const places = new Map<PdfStream, Map<string, Set<number>>>();
  const placeOf = ({ image }: Painted): string =>
    image.matrix.map((value) => Math.round(value)).join(" ");
  for (const one of painted) {
    const own = places.get(one.image.stream) ?? new Map<string, Set<number>>();
    const place = placeOf(one);
    own.set(place, (own.get(place) ?? new Set()).add(one.index));
    places.set(one.image.stream, own);
  }
  return (one) => (places.get(one.image.stream)?.get(placeOf(one))?.size ?? 0) >= REPEATS;
};

/** Whether the tags of a tagged file have an image, and so it is no decoration. */
const isContent = ({ image }: Painted): boolean =>
  Option.exists(image.mcid, (mcid) => !isAnnotationMcid(mcid));

/** The images of the page rather than of its text. */
const decorations = (painted: ReadonlyArray<Painted>): ((one: Painted) => boolean) => {
  const isRepeated = repeated(painted);
  const lengths = new Map<PageText, number>();
  const hasText = (page: PageText): boolean => {
    const length = lengths.get(page) ?? textLength(page);
    lengths.set(page, length);
    return length >= TEXT;
  };
  return (one) =>
    !isContent(one) && (isSmall(one) || isRepeated(one) || (coversPage(one) && hasText(one.page)));
};

/** The address of a link over the middle of an image. */
const linkOver = ({ image, page }: Painted): Option.Option<string> => {
  const [x0, y0, x1, y1] = rectOfImage(image);
  const across = (x0 + x1) / 2;
  const up = (y0 + y1) / 2;
  return Option.map(
    Array.findFirst(
      page.links,
      ({ rect }) => across >= rect[0] && across <= rect[2] && up >= rect[1] && up <= rect[3],
    ),
    ({ url }) => url,
  );
};

/** The numbers of some pages, for a message. */
export const pageList = (numbers: ReadonlyArray<number>): string =>
  `pages ${numbers.slice(0, 10).join(", ")}${numbers.length > 10 ? ", …" : ""}`;

const report = (
  images: ReadonlyArray<Painted>,
  issue: Pick<Diagnostic, "code" | "severity"> & { readonly detail: string },
): ReadonlyArray<Diagnostic> =>
  Array.isReadonlyArrayEmpty(images)
    ? []
    : [
        {
          format: "pdf",
          stage: "read",
          code: issue.code,
          severity: issue.severity,
          path: [],
          detail: `${issue.detail}: ${images.length} (${pageList(
            Array.dedupe(images.map(({ index }) => index + 1)),
          )})`,
        },
      ];

/** Turns images into files of a media bag, each once, for no more work than a file's limits allow. */
class ImageFiles {
  readonly bag = new MediaBag();
  private readonly files = new Map<PdfStream, Option.Option<StoredImage>>();
  private left: number;
  private readonly file: PdfFile;

  constructor(file: PdfFile) {
    this.file = file;
    this.left = file.limits.maxTotalSize;
  }

  /** An image's file; none when it can't be read. */
  get(stream: PdfStream): Option.Option<StoredImage> {
    const known = this.files.get(stream);
    if (known !== undefined) return known;
    const stored = this.left > 0 ? this.store(stream) : Option.none();
    this.files.set(stream, stored);
    return stored;
  }

  private store(stream: PdfStream): Option.Option<StoredImage> {
    const { image, cost } = imageFile(this.file, stream);
    this.left -= cost;
    return Option.map(image, ({ resource, unmasked }) => ({
      url: this.bag.add(resource),
      unmasked,
    }));
  }
}

/** The pictures among the images of `pages`, or with `decoration` all but those marked as artifacts. */
export const readPictures = (
  file: PdfFile,
  pages: ReadonlyArray<PageText>,
  decoration: boolean,
): Pictures => {
  const painted = pages.flatMap((page, index) =>
    page.images.filter(({ artifact }) => !artifact).map((image) => ({ image, index, page })),
  );
  const isDecoration = decorations(painted);
  const decorative = decoration ? [] : painted.filter(isDecoration);
  const skipped = new Set(decorative);
  const files = new ImageFiles(file);
  const unread: Array<Painted> = [];
  const unmasked: Array<Painted> = [];
  const pictures = painted.flatMap((one): ReadonlyArray<Picture> => {
    if (skipped.has(one)) return [];
    const stored = files.get(one.image.stream);
    if (Option.isNone(stored)) {
      unread.push(one);
      return [];
    }
    if (stored.value.unmasked) unmasked.push(one);
    return [
      {
        page: one.index,
        rect: rectOfImage(one.image),
        size: sizeOfImage(one.image),
        url: stored.value.url,
        link: linkOver(one),
        mcid: one.image.mcid,
      },
    ];
  });
  return {
    pictures,
    resources: files.bag.resources,
    diagnostics: [
      ...report(decorative, {
        code: "pdf.pageDecoration",
        severity: "dropped-content",
        detail: "backgrounds, repeated logos and lines that are images left out",
      }),
      ...report(unread, {
        code: "pdf.unreadableImages",
        severity: "dropped-content",
        detail: "images that are damaged, too large or stored in a way that is not read left out",
      }),
      ...report(unmasked, {
        code: "pdf.imagesWithoutMask",
        severity: "dropped-formatting",
        detail: "images read without their transparency",
      }),
    ],
  };
};
