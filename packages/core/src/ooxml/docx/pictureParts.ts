/**
 * Writing pictures: an `Image` as an inline drawing (`wp:inline`), its file as
 * a part of the package when the document's media bag (or a `data:` address)
 * holds it, and otherwise linked.
 */

import * as Option from "effect/Option";
import { type Image, inlinesToText } from "../../schema/index.ts";
import { drawnSize } from "../../io/pictures.ts";
import { blipXml, type PictureSource } from "../shared/media.ts";
import { escapeAttr } from "../shared/xml.ts";

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";

/** The namespaces of a drawing, for the root of a part that holds one: Pandoc looks for them there. */
export const DRAWING_NAMESPACES = `xmlns:wp="${NS_WP}" xmlns:a="${NS_A}" xmlns:pic="${NS_PIC}"`;

/** An image as a drawing; `rel` is the relationship of its file or address. */
export const drawingXml = (
  image: Image,
  source: PictureSource,
  rel: string,
  count: number,
  textWidth: number,
): string => {
  const [cx, cy] = drawnSize(image.attr, source, textWidth).map((emu) =>
    Math.max(1, Math.round(emu)),
  );
  const extent = `cx="${cx}" cy="${cy}"`;
  const alt = inlinesToText(image.alt);
  const named =
    `id="${count}" name="Picture ${count}"` +
    (alt === "" ? "" : ` descr="${escapeAttr(alt)}"`) +
    Option.match(image.target.title, {
      onNone: () => "",
      onSome: (title) => ` title="${escapeAttr(title)}"`,
    });
  return (
    `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent ${extent}/><wp:docPr ${named}/>` +
    `<a:graphic><a:graphicData uri="${NS_PIC}"><pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${count}" name="Picture ${count}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill>${blipXml(source, rel)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
};
