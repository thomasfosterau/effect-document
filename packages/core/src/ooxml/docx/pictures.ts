/**
 * Drawings: DrawingML's (`w:drawing`), and the VML ones of older documents and
 * embedded objects (`w:pict`, `w:object`). A picture is read as an `Image`
 * where it is anchored, its file in the document's media bag; a text box's
 * content is found for the reader to convert.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { Image, type Inline, Link, type Resources, str } from "../../index.ts";
import { emuOf } from "../shared/lengths.ts";
import { filledAttr, MediaReader, sizeAttributes } from "../shared/media.ts";
import type { OpcReader } from "../shared/opc.ts";
import { findAll, findChild, getAttr, type XmlElement } from "../shared/xml.ts";
import { CONTENT } from "./tables.ts";

/** The elements of a run that may hold a picture or a text box. */
export const DRAWING_ELEMENTS: ReadonlyArray<string> = [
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

const childOf = (el: Option.Option<XmlElement>, name: string): Option.Option<XmlElement> =>
  Option.flatMapNullishOr(el, (e) => findChild(e, name));

/**
 * Every element of a drawing, in order. What is in a text box's content is
 * the box's, not the drawing's, so it is not looked into; of a part in several
 * forms, only the newest is.
 */
const partsOf = (drawing: XmlElement): ReadonlyArray<XmlElement> => {
  const stack: Array<XmlElement> = [drawing];
  return Arr.unfold(undefined, () => {
    const el = stack.pop();
    if (el === undefined) return Option.none();
    if (el.name !== "txbxContent")
      stack.push(
        ...(el.name === "AlternateContent" ? el.children.slice(0, 1) : el.children).toReversed(),
      );
    return Option.some([el, undefined] as const);
  });
};

const partsNamed = (el: XmlElement, name: string): ReadonlyArray<XmlElement> =>
  partsOf(el).filter((part) => part.name === name);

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
  const pictures = partsNamed(placed, "pic");
  return pictures.flatMap((pic) => {
    const blip = descendant(pic, "blip");
    const embedded = filledAttr(blip, "embed");
    const named = descendant(pic, "cNvPr");
    // what is said of a drawing is said of its picture when it holds one
    const alone = findAll(placed, "graphicData").some((data) => data.children.includes(pic));
    const said = (name: string) =>
      Option.orElse(alone ? filledAttr(about, name) : Option.none(), () => filledAttr(named, name));
    return Option.toArray(
      Option.map(
        Option.orElse(embedded, () => filledAttr(blip, "link")),
        (rel): Found => ({
          rel,
          linked: Option.isNone(embedded),
          alt: said("descr"),
          title: said("title"),
          size: Option.orElse(alone ? extentOf(childOf(own, "extent")) : Option.none(), () =>
            extentOf(Option.flatMap(descendant(pic, "xfrm"), (xfrm) => descendant(xfrm, "ext"))),
          ),
          link: Option.orElse(filledAttr(childOf(about, "hlinkClick"), "id"), () =>
            filledAttr(childOf(named, "hlinkClick"), "id"),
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
  partsNamed(el, "shape").flatMap((shape) => {
    const image = childOf(Option.some(shape), "imagedata");
    const style = getAttr(shape, "style") ?? "";
    return Option.toArray(
      Option.map(filledAttr(image, "id"), (rel): Found => ({
        rel,
        linked: false,
        alt: filledAttr(Option.some(shape), "alt"),
        title: filledAttr(image, "title"),
        size: Option.all([styled(style, "width"), styled(style, "height")]),
        link: Option.none(),
      })),
    );
  });

/** The pictures of a drawing, in order. */
const picturesIn = (drawing: XmlElement): ReadonlyArray<Found> =>
  drawing.name === "drawing" ? drawing.children.flatMap(drawn) : shaped(drawing);

/** The content of each text box of a drawing that says something, in order. */
const textBoxesIn = (drawing: XmlElement): ReadonlyArray<XmlElement> =>
  partsNamed(drawing, "txbxContent").filter((box) =>
    Arr.isReadonlyArrayNonEmpty(findAll(box, "r")),
  );

/** What a run's child holds that can be read. */
interface Contents {
  readonly pictures: ReadonlyArray<Found>;
  readonly textBoxes: ReadonlyArray<XmlElement>;
  /** Whether it is there in its newest form, not in what stands for a chart in older programs. */
  readonly newest: boolean;
}

const hasContents = ({ pictures, textBoxes }: Contents): boolean =>
  Arr.isReadonlyArrayNonEmpty(pictures) || Arr.isReadonlyArrayNonEmpty(textBoxes);

/** The contents of a run's child: of a drawing in several forms, those of the first that has any. */
const contentsOf = (el: XmlElement): Option.Option<Contents> => {
  const forms = el.name === "AlternateContent" ? el.children.map((form) => form.children) : [[el]];
  return Arr.findFirst(
    forms.map((drawings, i) => ({
      pictures: drawings.flatMap(picturesIn),
      textBoxes: drawings.flatMap(textBoxesIn),
      newest: i === 0,
    })),
    hasContents,
  );
};

/** What a run's child holds. */
interface Drawing {
  readonly images: ReadonlyArray<Inline>;
  /** The content of its text boxes. */
  readonly textBoxes: ReadonlyArray<XmlElement>;
}

/** The drawings of a document, and the files read for them. */
export class DocumentDrawings {
  /** The elements whose pictures and text boxes were all read, which are not reported as left out. */
  readonly read = new Set<XmlElement>();
  /** The text boxes read, by the element that holds them. */
  readonly textBoxes = new Map<XmlElement, ReadonlyArray<XmlElement>>();
  private readonly files: MediaReader;

  constructor(pkg: OpcReader) {
    this.files = new MediaReader(pkg);
  }

  /** The files read, by id. */
  get resources(): Resources {
    return this.files.resources;
  }

  /** The pictures and text boxes a run's child holds; `rels` are the relationships of the part it is in. */
  drawing(el: XmlElement, rels: ReadonlyMap<string, string>): Drawing {
    const contents = contentsOf(el);
    if (Option.isNone(contents)) return { images: [], textBoxes: [] };
    const { pictures: found, textBoxes, newest } = contents.value;
    const target = (rel: string) => Option.fromUndefinedOr(rels.get(rel));
    const images = found.flatMap(({ rel, linked, alt, title, size, link }) =>
      Option.toArray(
        Option.map(
          Option.flatMap(target(rel), (to) => (linked ? Option.some(to) : this.files.url(to))),
          (url): Inline => {
            const image = new Image({
              attr: Option.map(size, sizeAttributes),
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
    this.textBoxes.set(el, textBoxes);
    if (images.length === found.length && newest) this.read.add(el);
    return { images, textBoxes };
  }
}

/** Whether a paragraph holds a picture and no text. */
const isPictureParagraph = (p: XmlElement): boolean => {
  const stack = [p];
  let pictured = false;
  for (let el = stack.pop(); el !== undefined; el = stack.pop()) {
    if (el.name === "t" && el.text.trim() !== "") return false;
    pictured ||= DRAWING_ELEMENTS.includes(el.name);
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
