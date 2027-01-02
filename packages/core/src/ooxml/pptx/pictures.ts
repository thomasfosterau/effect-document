/** Pictures: `p:pic`, its file in the document's media bag, and a document's `Picture`. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { Picture } from "../../schema/index.ts";
import { findChild, getAttr, NS_REL_DOC, type XmlElement, escapeAttr } from "../shared/index.ts";
import { drawnSize, sizeAttributes } from "../../io/pictures.ts";
import {
  blipXml,
  filledAttr,
  type MediaReader,
  type PictureFiles,
  type PictureSource,
} from "../shared/media.ts";
import { intAttr } from "../shared/attributes.ts";
import { type Box, xfrmXml } from "./boxes.ts";
import type { LinkReader, PartRels } from "./links.ts";

const REL_IMAGE = NS_REL_DOC + "/image";

const childAt = (el: XmlElement, ...path: ReadonlyArray<string>): Option.Option<XmlElement> =>
  path.reduce(
    (at, name) => Option.flatMapNullishOr(at, (parent) => findChild(parent, name)),
    Option.some(el),
  );

/** What a `p:pic` has that a `Picture` doesn't. */
export const pictureExtras = (pic: XmlElement): ReadonlyArray<string> => {
  const nvPr = childAt(pic, "nvPicPr", "nvPr");
  const plays = Option.exists(nvPr, ({ children }) =>
    children.some(({ name }) => /^(?:video|audio|quickTime|wavAudio)File$|^audioCd$/.test(name)),
  );
  if (plays) return ["audio and video"];
  const click = childAt(pic, "nvPicPr", "cNvPr", "hlinkClick");
  return Option.exists(click, (el) => getAttr(el, "action") !== "ppaction://noaction")
    ? ["links on pictures"]
    : [];
};

/** A `p:pic` as a picture; none when the package lacks its file. Its size is its own only outside a group, which scales it. */
export const readPicture = (
  pic: XmlElement,
  links: LinkReader,
  media: MediaReader,
  geometry: Picture["geometry"],
  grouped: boolean,
): Option.Option<Picture> => {
  const blip = childAt(pic, "blipFill", "blip");
  const about = childAt(pic, "nvPicPr", "cNvPr");
  const file = Option.flatMap(filledAttr(blip, "r:embed"), (id) =>
    Option.flatMap(links.relationship(id), (rel) =>
      rel.external ? Option.some(rel.target) : media.url(rel.target),
    ),
  );
  const src = Option.orElse(file, () =>
    Option.map(
      Option.flatMap(filledAttr(blip, "r:link"), (id) => links.relationship(id)),
      ({ target }) => target,
    ),
  );
  const ext = grouped ? Option.none() : childAt(pic, "spPr", "xfrm", "ext");
  const size = Option.filter(
    Option.flatMap(ext, (el) => Option.all([intAttr("cx", el), intAttr("cy", el)])),
    ([width, height]) => width > 0 && height > 0,
  );
  return Option.map(
    src,
    (url) =>
      new Picture({
        geometry,
        src: url,
        alt: Option.orElse(filledAttr(about, "descr"), () => filledAttr(about, "title")),
        attr: Option.map(size, sizeAttributes),
      }),
  );
};

/** A picture as written: its `p:pic` for a place, and its width and height in EMU. */
export interface WrittenPicture {
  readonly xml: (id: number, box: Box) => string;
  readonly width: number;
  readonly height: number;
}

/** The relationship of a picture's file or address. */
const relate = (source: PictureSource, rels: PartRels): string =>
  Predicate.isTagged(source, "File")
    ? rels.add(REL_IMAGE, `../${source.target}`, false)
    : rels.add(REL_IMAGE, source.url, true);

const scaled = (emu: number, scale: number): number => Math.max(1, Math.round(emu * scale));

/** A picture, made to fit `most`, the size of a slide; none when the document lacks its file. */
export const writePicture = (
  picture: Picture,
  files: PictureFiles,
  rels: PartRels,
  textWidth: number,
  most: readonly [width: number, height: number],
): Option.Option<WrittenPicture> =>
  Option.map(files.source(picture.src), (source) => {
    const own = drawnSize(picture.attr, source, textWidth);
    const scale = Math.min(1, most[0] / own[0], most[1] / own[1]);
    const [width, height] = [scaled(own[0], scale), scaled(own[1], scale)];
    const descr = Option.match(picture.alt, {
      onNone: () => "",
      onSome: (alt) => ` descr="${escapeAttr(alt)}"`,
    });
    const blip = blipXml(source, relate(source, rels));
    return {
      width,
      height,
      xml: (id, box) =>
        `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"${descr}/>` +
        `<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
        `<p:blipFill>${blip}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
        `<p:spPr>${xfrmXml("a:xfrm", box)}` +
        `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`,
    };
  });
