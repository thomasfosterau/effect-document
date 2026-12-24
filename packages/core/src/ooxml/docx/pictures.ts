/**
 * Pictures: DrawingML's (`w:drawing`), and the VML ones of older documents and
 * embedded objects (`w:pict`, `w:object`). A picture is read as an `Image`
 * where it is anchored, its file in the document's media bag.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  addResource,
  Attributes,
  Image,
  type Inline,
  Link,
  Resource,
  type Resources,
  resourceUrl,
  str,
} from "../../index.ts";
import type { OpcReader } from "../shared/opc.ts";
import { findAll, findChild, getAttr, type XmlElement } from "../shared/xml.ts";
import { emuOf, inches } from "./lengths.ts";
import { CONTENT } from "./tables.ts";

/** The elements of a run that may hold a picture. */
export const PICTURE_ELEMENTS: ReadonlyArray<string> = [
  "drawing",
  "pict",
  "object",
  "AlternateContent",
];

/** What the markup says of a picture. */
interface Found {
  /** The relationship of its file, or of its address when it is `linked`. */
  readonly rel: string;
  readonly linked: boolean;
  readonly alt: Option.Option<string>;
  readonly title: Option.Option<string>;
  /** Its width and height in EMU. */
  readonly size: Option.Option<readonly [number, number]>;
  /** The relationship of the link it is under. */
  readonly link: Option.Option<string>;
}

const attrOf = (el: Option.Option<XmlElement>, name: string): Option.Option<string> =>
  Option.filter(
    Option.flatMapNullishOr(el, (e) => getAttr(e, name)),
    (value) => value.trim() !== "",
  );

const childOf = (el: Option.Option<XmlElement>, name: string): Option.Option<XmlElement> =>
  Option.flatMapNullishOr(el, (e) => findChild(e, name));

const descendant = (el: XmlElement, name: string): Option.Option<XmlElement> =>
  Arr.head(findAll(el, name));

/** A size from an element's `cx` and `cy`. */
const extentOf = (el: Option.Option<XmlElement>): Option.Option<readonly [number, number]> =>
  Option.filter(
    Option.map(el, (e) => [Number(getAttr(e, "cx")), Number(getAttr(e, "cy"))] as const),
    ([width, height]) => width > 0 && height > 0,
  );

/** The pictures of an inline or anchored drawing: one, or those of a group. */
const drawn = (placed: XmlElement): ReadonlyArray<Found> => {
  const own = Option.some(placed);
  const about = childOf(own, "docPr");
  const pictures = findAll(placed, "pic");
  return pictures.flatMap((pic) => {
    const blip = descendant(pic, "blip");
    const embedded = attrOf(blip, "embed");
    const named = descendant(pic, "cNvPr");
    // what is said of a drawing is said of its picture when it holds one
    const alone = findAll(placed, "graphicData").some((data) => data.children.includes(pic));
    const said = (name: string) =>
      Option.orElse(alone ? attrOf(about, name) : Option.none(), () => attrOf(named, name));
    return Option.toArray(
      Option.map(
        Option.orElse(embedded, () => attrOf(blip, "link")),
        (rel): Found => ({
          rel,
          linked: Option.isNone(embedded),
          alt: said("descr"),
          title: said("title"),
          size: Option.orElse(alone ? extentOf(childOf(own, "extent")) : Option.none(), () =>
            extentOf(Option.flatMap(descendant(pic, "xfrm"), (xfrm) => descendant(xfrm, "ext"))),
          ),
          link: Option.orElse(attrOf(childOf(about, "hlinkClick"), "id"), () =>
            attrOf(childOf(named, "hlinkClick"), "id"),
          ),
        }),
      ),
    );
  });
};

/** A length of a VML shape's style, in EMU. */
const styled = (style: string, name: string): Option.Option<number> =>
  Option.flatMap(
    Option.fromUndefinedOr(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(style)?.[1]),
    (length) => emuOf(length, 0),
  );

/** The pictures of a VML drawing: the image of each shape. */
const shaped = (el: XmlElement): ReadonlyArray<Found> =>
  findAll(el, "shape").flatMap((shape) => {
    const image = childOf(Option.some(shape), "imagedata");
    const style = getAttr(shape, "style") ?? "";
    return Option.toArray(
      Option.map(attrOf(image, "id"), (rel): Found => ({
        rel,
        linked: false,
        alt: attrOf(Option.some(shape), "alt"),
        title: attrOf(image, "title"),
        size: Option.all([styled(style, "width"), styled(style, "height")]),
        link: Option.none(),
      })),
    );
  });

/** The pictures of a run's child, in order. */
const picturesIn = (el: XmlElement): ReadonlyArray<Found> => {
  if (el.name === "drawing") return el.children.flatMap(drawn);
  if (el.name !== "AlternateContent") return shaped(el);
  // the first form with a picture: newer markup, then what older programs show
  return Option.getOrElse(
    Arr.findFirst(
      el.children.map((form) => form.children.flatMap(picturesIn)),
      (found) => Arr.isReadonlyArrayNonEmpty(found),
    ),
    () => [],
  );
};

/** Whether a run's child is pictures and nothing else: not what stands for a chart, nor with a text box. */
const isPictureOnly = (el: XmlElement): boolean => {
  const drawings = el.name === "AlternateContent" ? (el.children[0]?.children ?? []) : [el];
  return (
    Arr.isReadonlyArrayNonEmpty(drawings.flatMap(picturesIn)) &&
    drawings.every((drawing) => Arr.isReadonlyArrayEmpty(findAll(drawing, "txbxContent")))
  );
};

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
export const extensionOf = (mediaType: string): string =>
  Option.getOrElse(
    Option.map(
      Arr.findFirst(EXTENSIONS, ([, type]) => type === mediaType),
      ([extension]) => (extension === "jpg" ? "jpeg" : extension),
    ),
    () => "bin",
  );

/** The pictures of a document, and the files read for them. */
export class DocumentPictures {
  /** The files read, by id. */
  resources: Resources = {};
  /** The elements whose pictures were all read, which are not reported as left out. */
  readonly read = new Set<XmlElement>();
  /** The address of each part's file, once read. */
  private readonly files = new Map<string, Option.Option<string>>();
  private readonly pkg: OpcReader;

  constructor(pkg: OpcReader) {
    this.pkg = pkg;
  }

  private fileUrl(path: string): Option.Option<string> {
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

  /** The images a run's child holds; `rels` are the relationships of the part it is in. */
  images(el: XmlElement, rels: ReadonlyMap<string, string>): ReadonlyArray<Inline> {
    const target = (rel: string) => Option.fromUndefinedOr(rels.get(rel));
    const found = picturesIn(el);
    const images = found.flatMap(({ rel, linked, alt, title, size, link }) =>
      Option.toArray(
        Option.map(
          Option.flatMap(target(rel), (to) => (linked ? Option.some(to) : this.fileUrl(to))),
          (url): Inline => {
            const image = new Image({
              attr: Option.map(size, ([width, height]) =>
                Attributes.make({
                  data: Option.some({ width: inches(width), height: inches(height) }),
                }),
              ),
              alt: Option.toArray(alt).map((text) => str(text)),
              target: { url, title },
            });
            return Option.match(Option.flatMap(link, target), {
              onNone: () => image,
              onSome: (to) => new Link({ content: [image], target: { url: to } }),
            });
          },
        ),
      ),
    );
    if (images.length === found.length && Arr.isReadonlyArrayNonEmpty(images) && isPictureOnly(el))
      this.read.add(el);
    return images;
  }
}

/** Whether a paragraph holds a picture and no text. */
const isPictureParagraph = (p: XmlElement): boolean => {
  const stack = [p];
  let pictured = false;
  for (let el = stack.pop(); el !== undefined; el = stack.pop()) {
    if (el.name === "t" && el.text.trim() !== "") return false;
    pictured ||= PICTURE_ELEMENTS.includes(el.name);
    stack.push(...el.children);
  }
  return pictured;
};

/**
 * The caption paragraph of each picture's paragraph among `siblings` that has
 * one and `mayHold` it: the one before it that is no other's (`taken`), or else the one after.
 */
export const figureCaptions = (
  siblings: ReadonlyArray<XmlElement>,
  taken: ReadonlySet<XmlElement>,
  mayHold: (p: XmlElement) => boolean,
  isCaption: (p: XmlElement) => boolean,
): ReadonlyMap<XmlElement, XmlElement> => {
  const captions = new Map<XmlElement, XmlElement>();
  const used = new Set(taken);
  const content = siblings.filter((el) => CONTENT.includes(el.name));
  content.forEach((el, i) => {
    if (el.name !== "p" || !isPictureParagraph(el) || !mayHold(el)) return;
    const caption = [content[i - 1], content[i + 1]].find(
      (p) => p?.name === "p" && !used.has(p) && isCaption(p),
    );
    if (caption === undefined) return;
    used.add(caption);
    captions.set(el, caption);
  });
  return captions;
};
