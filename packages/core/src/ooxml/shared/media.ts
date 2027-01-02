/**
 * Picture files, as DOCX and PPTX keep them: parts of the package, or
 * addresses outside it, which go to and from the document's media bag.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { Resource, type Resources } from "../../schema/index.ts";
import { MediaBag, type PictureContent, pictureContent } from "../../io/pictures.ts";
import type { OpcReader } from "./opc.ts";
import { getAttr, type XmlElement } from "./xml.ts";

const NS_SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";

const EXTENSIONS = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["bmp", "image/bmp"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["svg", "image/svg+xml"],
  ["emf", "image/x-emf"],
  ["wmf", "image/x-wmf"],
]);

/** The extension of a file of a media type, `bin` for one not known here. */
const extensionOf = (mediaType: string): string =>
  Option.getOrElse(
    Option.map(
      Array.findFirst(EXTENSIONS, ([, type]) => type === mediaType),
      ([extension]) => (extension === "jpg" ? "jpeg" : extension),
    ),
    () => "bin",
  );

/** Reads a package's picture files into a media bag, each once. */
export class MediaReader {
  private readonly bag = new MediaBag();
  /** The address of each part's file, once read. */
  private readonly files = new Map<string, Option.Option<string>>();
  private readonly pkg: OpcReader;

  constructor(pkg: OpcReader) {
    this.pkg = pkg;
  }

  /** The files read, by id. */
  get resources(): Resources {
    return this.bag.resources;
  }

  /** The address in the media bag of the file at `path`; none when the package lacks it. */
  url(path: string): Option.Option<string> {
    const known = this.files.get(path);
    if (known !== undefined) return known;
    const name = path.replace(/^\//, "");
    const extension = /[^.]*$/.exec(name)?.[0].toLowerCase() ?? "";
    const url = Option.map(this.pkg.bytes(path), (bytes) =>
      this.bag.add(
        new Resource({
          bytes,
          mediaType: Option.getOrElse(
            Option.orElse(Option.fromUndefinedOr(EXTENSIONS.get(extension)), () =>
              this.pkg.contentType(path),
            ),
            () => "application/octet-stream",
          ),
          filename: Option.some(name),
        }),
      ),
    );
    this.files.set(path, url);
    return url;
  }
}

/** Where a picture's bytes are: a file in the package, its part named, or an address outside it. */
export type PictureSource =
  | (Extract<PictureContent, { readonly _tag: "File" }> & { readonly target: string })
  | Extract<PictureContent, { readonly _tag: "Address" }>;

/** The image files of a package being written, each written once. */
export class PictureFiles {
  private readonly bag: Resources;
  private readonly files = new Map<string, Option.Option<PictureSource>>();
  /** How many images have no file: their alternate text is written instead. */
  missing = 0;
  private drawings = 0;

  constructor(bag: Resources) {
    this.bag = bag;
  }

  /** The number of the next drawing, which must have one of its own. */
  nextDrawing(): number {
    this.drawings += 1;
    return this.drawings;
  }

  /** Where the picture at `url` is written, or none when the media bag lacks it. */
  source(url: string): Option.Option<PictureSource> {
    const known = this.files.get(url);
    if (known !== undefined) return known;
    const source = Option.map(pictureContent(this.bag, url), (content): PictureSource =>
      Predicate.isTagged(content, "File")
        ? {
            ...content,
            target: `media/image${this.written.length + 1}.${extensionOf(content.resource.mediaType)}`,
          }
        : content,
    );
    this.files.set(url, source);
    return source;
  }

  /** The files to write. */
  get written(): ReadonlyArray<Extract<PictureSource, { readonly _tag: "File" }>> {
    return globalThis.Array.from(this.files.values()).flatMap((source) =>
      Option.toArray(source).flatMap((pictureSource) =>
        Predicate.isTagged(pictureSource, "File") ? [pictureSource] : [],
      ),
    );
  }
}

/** An attribute that is there and not blank. */
export const filledAttr = (el: Option.Option<XmlElement>, name: string): Option.Option<string> =>
  Option.filter(
    Option.flatMapNullishOr(el, (xmlElement) => getAttr(xmlElement, name)),
    (value) => value.trim() !== "",
  );

/** A picture's `a:blip`; `rel` is the relationship of its file or address. */
export const blipXml = (source: PictureSource, rel: string): string => {
  const isFile = Predicate.isTagged(source, "File");
  // Office draws an SVG only when its extension names it
  return isFile && source.resource.mediaType === "image/svg+xml"
    ? `<a:blip r:embed="${rel}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
        `<asvg:svgBlip xmlns:asvg="${NS_SVG}" r:embed="${rel}"/></a:ext></a:extLst></a:blip>`
    : `<a:blip r:${isFile ? "embed" : "link"}="${rel}"/>`;
};
