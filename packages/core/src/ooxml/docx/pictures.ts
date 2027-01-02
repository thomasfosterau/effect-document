/**
 * Drawings: DrawingML's (`w:drawing`), and the VML ones of older documents and
 * embedded objects (`w:pict`, `w:object`). A picture is read as an `Image`
 * where it is anchored, its file in the document's media bag; a text box's
 * content is found for the reader to convert, and a diagram read as a list.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import {
  Image,
  type Inline,
  Link,
  Para,
  type Resources,
  str,
  type Target,
} from "../../schema/index.ts";
import { type Diagram, readDiagram, relsOf } from "../shared/diagrams.ts";
import { NO_MARKS, paragraphInlines } from "../shared/drawingText.ts";
import { emuOf } from "../../io/lengths.ts";
import { sizeAttributes } from "../../io/pictures.ts";
import { filledAttr, MediaReader } from "../shared/media.ts";
import type { OpcReader } from "../shared/opc.ts";
import { findAll, findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";
import { CONTENT } from "./tables.ts";

/** The elements of a run that may hold a picture, a text box or a diagram. */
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
  Option.flatMapNullishOr(el, (xmlElement) => findChild(xmlElement, name));

/**
 * Every element of a drawing, in order. What is in a text box's content is
 * the box's, not the drawing's, so it is not looked into; of a part in several
 * forms, only the newest is.
 */
const partsOf = (drawing: XmlElement): ReadonlyArray<XmlElement> => {
  const stack: Array<XmlElement> = [drawing];
  return Array.unfold(undefined, () => {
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
  Array.head(findAll(el, name));

/** A size from an element's `cx` and `cy`. */
const extentOf = (el: Option.Option<XmlElement>): Option.Option<readonly [number, number]> =>
  Option.filter(
    Option.map(
      el,
      (xmlElement) =>
        [Number(getAttr(xmlElement, "cx")), Number(getAttr(xmlElement, "cy"))] as const,
    ),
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
    Array.isReadonlyArrayNonEmpty(findAll(box, "r")),
  );

/** What a run's child holds that can be read. */
interface Contents {
  readonly pictures: ReadonlyArray<Found>;
  /** What goes after the paragraph: the content of text boxes, and diagrams. */
  readonly anchored: ReadonlyArray<XmlElement>;
  /** Whether it is there in its newest form, not in what stands for a chart in older programs. */
  readonly newest: boolean;
}

/** What a run's child holds. */
interface Drawing {
  readonly images: ReadonlyArray<Inline>;
  /** The content of its text boxes, and its diagrams, which `diagrams` has. */
  readonly anchored: ReadonlyArray<XmlElement>;
}

/** The drawings of a document, and the files read for them. */
export class DocumentDrawings {
  /** The elements whose contents were all read, which are not reported as left out. */
  readonly read = new Set<XmlElement>();
  /** The text boxes and diagrams read, by the element that holds them. */
  readonly anchored = new Map<XmlElement, ReadonlyArray<XmlElement>>();
  /** The diagrams read, by their `dgm:relIds`. */
  readonly diagrams = new Map<XmlElement, Diagram>();
  private readonly files: MediaReader;
  private readonly pkg: OpcReader;

  constructor(pkg: OpcReader) {
    this.files = new MediaReader(pkg);
    this.pkg = pkg;
  }

  /** The files read, by id. */
  get resources(): Resources {
    return this.files.resources;
  }

  /** Whether the diagram of a `dgm:relIds` has text, which is then in `diagrams`. */
  private readDiagram(ids: XmlElement, rels: ReadonlyMap<string, string>): boolean {
    const diagram = Option.flatMapNullishOr(filledAttr(Option.some(ids), "dm"), (id) =>
      rels.get(id),
    ).pipe(
      Option.flatMap((part) => {
        const own = relsOf(this.pkg, part);
        const links = new Map(own.map(({ id, target }) => [id, target]));
        const linkOf = (click?: XmlElement): Option.Option<Target> =>
          Option.map(
            Option.flatMapNullishOr(filledAttr(Option.fromUndefinedOr(click), "id"), (id) =>
              links.get(id),
            ),
            (url) => ({ url, title: Option.none() }),
          );
        return readDiagram(this.pkg, part, own, (text) =>
          findChildren(text, "p").map(
            (child) => new Para({ content: paragraphInlines(child, NO_MARKS, linkOf) }),
          ),
        );
      }),
    );
    if (Option.isSome(diagram)) this.diagrams.set(ids, diagram.value);
    return Option.isSome(diagram);
  }

  /** The contents of a run's child: of a drawing in several forms, those of the first that has any. */
  private contentsOf(el: XmlElement, rels: ReadonlyMap<string, string>): Option.Option<Contents> {
    const forms =
      el.name === "AlternateContent" ? el.children.map((form) => form.children) : [[el]];
    return Array.findFirst(
      forms.map((drawings, index) => ({
        pictures: drawings.flatMap(picturesIn),
        anchored: [
          ...drawings.flatMap(textBoxesIn),
          ...drawings
            .flatMap((drawing) => partsNamed(drawing, "relIds"))
            .filter((ids) => this.readDiagram(ids, rels)),
        ],
        newest: index === 0,
      })),
      ({ pictures, anchored }) =>
        Array.isReadonlyArrayNonEmpty(pictures) || Array.isReadonlyArrayNonEmpty(anchored),
    );
  }

  /** What a run's child holds; `rels` are the relationships of the part it is in. */
  drawing(el: XmlElement, rels: ReadonlyMap<string, string>): Drawing {
    const contents = this.contentsOf(el, rels);
    if (Option.isNone(contents)) return { images: [], anchored: [] };
    const { pictures: found, anchored, newest } = contents.value;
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
    this.anchored.set(el, anchored);
    if (images.length === found.length && newest) this.read.add(el);
    return { images, anchored };
  }
}

/** Whether a paragraph holds a picture and no text. */
const isPictureParagraph = (xmlElement: XmlElement): boolean => {
  const stack = [xmlElement];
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
  content.forEach((el, index) => {
    if (el.name !== "p" || !isPictureParagraph(el) || !mayHold(el)) return;
    const caption = [content[index - 1], content[index + 1]].find(
      (xmlElement) => xmlElement?.name === "p" && !used.has(xmlElement) && isCaption(xmlElement),
    );
    if (caption === undefined) return;
    used.add(caption);
    captions.set(el, caption);
  });
  return captions;
};
