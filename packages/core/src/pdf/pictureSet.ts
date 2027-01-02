/** The pictures of a document being written to PDF: their files, each written once, and the size each is set at. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  drawnSize,
  hasOtherAttributes,
  type PictureContent,
  pictureContent,
} from "../io/pictures.ts";
import type { Diagnostic } from "../profile/index.ts";
import { contentId, type Image, inlinesToText, type Resources } from "../schema/index.ts";
import { type PdfDict, pdfDict, type PdfRef } from "./cos/objects.ts";
import type { PdfBuilder } from "./cos/serialize.ts";
import { type ImageData, imageData, writeImage } from "./imageObjects.ts";

/** English Metric Units in a point. */
const EMU_PER_POINT = 12_700;

/** A picture as it is set in a line: on its baseline, as one wide character. */
export interface SetPicture {
  /** The name of its XObject. */
  readonly name: string;
  /** In points. */
  readonly width: number;
  readonly height: number;
  readonly alt: string;
}

const isFile = (content: PictureContent): content is Extract<PictureContent, { _tag: "File" }> =>
  Predicate.isTagged(content, "File");

/** A picture's file, by its name in the PDF. */
interface StoredPicture {
  readonly name: string;
  readonly id: string;
  readonly data: ImageData;
}

/** A diagnostic about `images`, if there are any. */
const report = (
  images: ReadonlySet<Image>,
  issue: Pick<Diagnostic, "code" | "severity" | "detail">,
): ReadonlyArray<Diagnostic> =>
  images.size === 0 ? [] : [{ format: "pdf", stage: "write", path: [], ...issue }];

export class PictureSet {
  private readonly bag: Resources;
  /** The most room a picture has: the page's, between its margins. */
  private readonly room: readonly [width: number, height: number];
  private readonly files = new Map<string, Option.Option<StoredPicture>>();
  // an image is measured and set, so it may be met more than once
  private readonly unwritten = new Set<Image>();
  private readonly attributed = new Set<Image>();

  constructor(bag: Resources, room: readonly [width: number, height: number]) {
    this.bag = bag;
    this.room = room;
  }

  /** An image as it is set, or none when it can't be and its alternate text is set instead. */
  get(image: Image): Option.Option<SetPicture> {
    const { url, title } = image.target;
    const content = Option.filter(pictureContent(this.bag, url), isFile);
    const stored = Option.flatMap(content, ({ resource }) => this.store(url, resource.bytes));
    if (Option.isNone(content) || Option.isNone(stored)) {
      this.unwritten.add(image);
      return Option.none();
    }
    if (hasOtherAttributes(image) || Option.isSome(title)) this.attributed.add(image);
    const [width, height] = drawnSize(image.attr, content.value, this.room[0] * EMU_PER_POINT);
    const size = [width / EMU_PER_POINT, height / EMU_PER_POINT] as const;
    const scale = Math.min(1, this.room[0] / size[0], this.room[1] / size[1]);
    return Option.some({
      name: stored.value.name,
      width: size[0] * scale,
      height: size[1] * scale,
      alt: inlinesToText(image.alt).trim(),
    });
  }

  private store(url: string, file: Uint8Array): Option.Option<StoredPicture> {
    const known = this.files.get(url);
    if (known !== undefined) return known;
    const stored = Option.map(imageData(file), (data) => ({
      name: `Im${this.files.size + 1}`,
      id: contentId(file),
      data,
    }));
    this.files.set(url, stored);
    return stored;
  }

  private get stored(): ReadonlyArray<StoredPicture> {
    return globalThis.Array.from(this.files.values()).flatMap(Option.toArray);
  }

  /** What tells these files from others, for the file's identifier. */
  get ids(): string {
    return this.stored.map(({ id }) => id).join(" ");
  }

  /** Adds the files to `pdf`, as the page's `XObject` resources. */
  write(pdf: PdfBuilder): PdfDict {
    const entries: Record<string, PdfRef> = {};
    for (const { name, data } of this.stored) entries[name] = writeImage(pdf, data);
    return pdfDict(entries);
  }

  /** What the file lacks of the images met. */
  get diagnostics(): ReadonlyArray<Diagnostic> {
    return [
      ...report(this.unwritten, {
        code: "pdf.imagesAsText",
        severity: "dropped-content",
        detail: `${this.unwritten.size} image(s) written as their alternate text: the document has no file for them, or not a PNG, JPEG or JPEG 2000 one`,
      }),
      ...report(this.attributed, {
        code: "pdf.imageAttributesSkipped",
        severity: "dropped-formatting",
        detail: `attributes of ${this.attributed.size} image(s) not written: PDF keeps their width, height and alternate text only`,
      }),
    ];
  }
}
