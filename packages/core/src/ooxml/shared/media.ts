/**
 * Picture files, as DOCX and PPTX keep them: parts of the package, or
 * addresses outside it, which go to and from the document's media bag.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  addResource,
  Attributes,
  EMU_PER_INCH,
  emuExtent,
  type Image,
  imageInfo,
  Resource,
  resourceIdOf,
  type Resources,
  resourceUrl,
} from "../../schema/index.ts";
import { emuOf, inches } from "./lengths.ts";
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

/** A picture's size in EMU as the attributes a document keeps it in. */
export const sizeAttributes = ([width, height]: readonly [number, number]): Attributes =>
  Attributes.make({ data: Option.some({ width: inches(width), height: inches(height) }) });

/** Reads a package's picture files into a media bag, each once. */
export class MediaReader {
  /** The files read, by id. */
  resources: Resources = {};
  /** The address of each part's file, once read. */
  private readonly files = new Map<string, Option.Option<string>>();
  private readonly pkg: OpcReader;

  constructor(pkg: OpcReader) {
    this.pkg = pkg;
  }

  /** The address in the media bag of the file at `path`; none when the package lacks it. */
  url(path: string): Option.Option<string> {
    const known = this.files.get(path);
    if (known !== undefined) return known;
    const name = path.replace(/^\//, "");
    const extension = /[^.]*$/.exec(name)?.[0].toLowerCase() ?? "";
    const url = Option.map(this.pkg.bytes(path), (bytes) => {
      const { resources, id } = addResource(
        this.resources,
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
      );
      this.resources = resources;
      return resourceUrl(id);
    });
    this.files.set(path, url);
    return url;
  }
}

/** Where a picture's bytes are: a file in the package, or an address outside it. */
export type PictureSource =
  | { readonly _tag: "File"; readonly target: string; readonly resource: Resource }
  | { readonly _tag: "Address"; readonly url: string };

const decodeBase64 = Schema.decodeOption(Schema.Uint8ArrayFromBase64);

/** The file in a base64 `data:` address. */
const inlineFile = (url: string): Option.Option<Resource> => {
  const [, mediaType = "", data = ""] = /^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(url) ?? [];
  return mediaType === ""
    ? Option.none()
    : Option.map(decodeBase64(data), (bytes) => new Resource({ mediaType, bytes }));
};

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
    const id = resourceIdOf(url);
    const resource = Option.isSome(id)
      ? Option.fromUndefinedOr(this.bag[id.value])
      : inlineFile(url);
    const source = Option.match(resource, {
      onNone: () =>
        Option.isSome(id) || url === "" || url.startsWith("data:")
          ? Option.none<PictureSource>()
          : Option.some<PictureSource>({ _tag: "Address", url }),
      onSome: (file) =>
        Option.some<PictureSource>({
          _tag: "File",
          target: `media/image${this.written.length + 1}.${extensionOf(file.mediaType)}`,
          resource: file,
        }),
    });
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

/** The size of a picture that gives none, in EMU. */
const UNKNOWN = [3 * EMU_PER_INCH, 2 * EMU_PER_INCH] as const;

/** A picture's own size, made to fit `textWidth`. */
const naturalSize = (source: PictureSource, textWidth: number): readonly [number, number] => {
  const info = Predicate.isTagged(source, "File")
    ? imageInfo(source.resource.bytes)
    : Option.none();
  const [width, height] = Option.match(info, {
    onNone: () => UNKNOWN,
    onSome: (known) => {
      const { cx, cy } = emuExtent(known);
      return [cx, cy] as const;
    },
  });
  const scale = Math.min(1, textWidth / width);
  return [width * scale, height * scale];
};

/** The size in EMU a picture is drawn at: its attributes' `width` and `height`, one of them giving the other, or its own size. */
export const drawnSize = (
  attr: Image["attr"],
  source: PictureSource,
  textWidth: number,
): readonly [number, number] => {
  const given = (name: string) =>
    Option.flatMap(attr, ({ data }) => data).pipe(
      Option.flatMap((data) => Option.liftPredicate(data[name], isLength)),
      Option.flatMap((length) => emuOf(String(length), textWidth)),
    );
  const [width, height] = naturalSize(source, textWidth);
  const own = [given("width"), given("height")] as const;
  return [
    Option.getOrElse(own[0], () =>
      Option.match(own[1], { onNone: () => width, onSome: (h) => (h * width) / height }),
    ),
    Option.getOrElse(own[1], () =>
      Option.match(own[0], { onNone: () => height, onSome: (weight) => (weight * height) / width }),
    ),
  ];
};

/** An attribute that is there and not blank. */
export const filledAttr = (el: Option.Option<XmlElement>, name: string): Option.Option<string> =>
  Option.filter(
    Option.flatMapNullishOr(el, (xmlElement) => getAttr(xmlElement, name)),
    (value) => value.trim() !== "",
  );

/** Whether an image has attributes a drawing has no place for. */
export const hasOtherAttributes = ({ attr }: Pick<Image, "attr">): boolean =>
  Option.exists(
    Option.flatMap(attr, (value) => value.data),
    (data) => Object.keys(data).some((key) => key !== "width" && key !== "height"),
  );

const isLength = Predicate.or(Predicate.isString, Predicate.isNumber);

/** A picture's `a:blip`; `rel` is the relationship of its file or address. */
export const blipXml = (source: PictureSource, rel: string): string => {
  const isFile = Predicate.isTagged(source, "File");
  // Office draws an SVG only when its extension names it
  return isFile && source.resource.mediaType === "image/svg+xml"
    ? `<a:blip r:embed="${rel}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
        `<asvg:svgBlip xmlns:asvg="${NS_SVG}" r:embed="${rel}"/></a:ext></a:extLst></a:blip>`
    : `<a:blip r:${isFile ? "embed" : "link"}="${rel}"/>`;
};
