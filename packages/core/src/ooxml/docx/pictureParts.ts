/**
 * Writing pictures: an `Image` as an inline drawing (`wp:inline`), its file as
 * a part of the package when the document's media bag (or a `data:` address)
 * holds it, and otherwise linked.
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  EMU_PER_INCH,
  emuExtent,
  type Image,
  imageInfo,
  inlinesToText,
  Resource,
  resourceIdOf,
  type Resources,
} from "../../index.ts";
import { escapeAttr } from "../shared/xml.ts";
import { emuOf } from "./lengths.ts";
import { extensionOf } from "./pictures.ts";

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const NS_SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";

/** The namespaces of a drawing, for the root of a part that holds one: Pandoc looks for them there. */
export const DRAWING_NAMESPACES = `xmlns:wp="${NS_WP}" xmlns:a="${NS_A}" xmlns:pic="${NS_PIC}"`;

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
    return Array.from(this.files.values()).flatMap((source) =>
      Option.toArray(source).flatMap((s) => (Predicate.isTagged(s, "File") ? [s] : [])),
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

/** The size an image is drawn at: its `width` and `height`, one of them giving the other, or its own size. */
const sizeOf = (
  image: Image,
  source: PictureSource,
  textWidth: number,
): readonly [number, number] => {
  const given = (name: string) =>
    Option.flatMap(image.attr, (attr) => attr.data).pipe(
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
      Option.match(own[0], { onNone: () => height, onSome: (w) => (w * height) / width }),
    ),
  ];
};

const isLength = Predicate.or(Predicate.isString, Predicate.isNumber);

/** Whether an image has attributes a drawing has no place for. */
export const hasOtherAttributes = (image: Image): boolean =>
  Option.exists(
    Option.flatMap(image.attr, (attr) => attr.data),
    (data) => Object.keys(data).some((key) => key !== "width" && key !== "height"),
  );

/** An image as a drawing; `rel` is the relationship of its file or address. */
export const drawingXml = (
  image: Image,
  source: PictureSource,
  rel: string,
  n: number,
  textWidth: number,
): string => {
  const [cx, cy] = sizeOf(image, source, textWidth).map((emu) => Math.max(1, Math.round(emu)));
  const extent = `cx="${cx}" cy="${cy}"`;
  const alt = inlinesToText(image.alt);
  const named =
    `id="${n}" name="Picture ${n}"` +
    (alt === "" ? "" : ` descr="${escapeAttr(alt)}"`) +
    Option.match(image.target.title, {
      onNone: () => "",
      onSome: (title) => ` title="${escapeAttr(title)}"`,
    });
  const isFile = Predicate.isTagged(source, "File");
  // Word draws an SVG only when its extension names it
  const blip =
    isFile && source.resource.mediaType === "image/svg+xml"
      ? `<a:blip r:embed="${rel}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
        `<asvg:svgBlip xmlns:asvg="${NS_SVG}" r:embed="${rel}"/></a:ext></a:extLst></a:blip>`
      : `<a:blip r:${isFile ? "embed" : "link"}="${rel}"/>`;
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent ${extent}/><wp:docPr ${named}/>` +
    `<a:graphic><a:graphicData uri="${NS_PIC}"><pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
};
