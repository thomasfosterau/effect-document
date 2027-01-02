/**
 * Static PresentationML parts that every deck needs but that carry no document
 * content: one slide master, its slide layouts, and a theme. They vary only
 * with the size of the slides.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { identity } from "effect/Function";
import type { Frame } from "./frame.ts";
import { type DeckLayout, type DeckLayouts, layoutList, slotShapes } from "./layouts.ts";
import type { PictureFiles } from "../shared/media.ts";
import {
  escapeAttr,
  NS_CONTENT_TYPES,
  NS_PKG_REL,
  NS_REL_DOC,
  PROPS_CONTENT_TYPES,
  propsRelationships,
  XML_DECL,
} from "../shared/index.ts";

export const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
export const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";

const CT_PRESENTATION =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const CT_SLIDE = "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
const CT_SLIDE_MASTER =
  "application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml";
const CT_SLIDE_LAYOUT =
  "application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml";
const CT_NOTES_MASTER =
  "application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml";
const CT_NOTES_SLIDE =
  "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml";
const CT_THEME = "application/vnd.openxmlformats-officedocument.theme+xml";
const CT_RELS = "application/vnd.openxmlformats-package.relationships+xml";

const REL_OFFICE_DOCUMENT = NS_REL_DOC + "/officeDocument";
export const REL_SLIDE = NS_REL_DOC + "/slide";
export const REL_SLIDE_MASTER = NS_REL_DOC + "/slideMaster";
const REL_SLIDE_LAYOUT = NS_REL_DOC + "/slideLayout";
const REL_THEME = NS_REL_DOC + "/theme";
export const REL_NOTES_MASTER = NS_REL_DOC + "/notesMaster";
const REL_NOTES_SLIDE = NS_REL_DOC + "/notesSlide";

const COLOR_MAP = `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`;

export const themeXml = (): string => {
  const accents = ["4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47"]
    .map(
      (character, index) =>
        `<a:accent${index + 1}><a:srgbClr val="${character}"/></a:accent${index + 1}>`,
    )
    .join("");
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  const line = `<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>`;
  return (
    XML_DECL +
    `<a:theme xmlns:a="${NS_A}" name="Office Theme">` +
    `<a:themeElements>` +
    `<a:clrScheme name="Office">` +
    `<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>` +
    `<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="44546A"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>` +
    accents +
    `<a:hlink><a:srgbClr val="0563C1"/></a:hlink>` +
    `<a:folHlink><a:srgbClr val="954F72"/></a:folHlink>` +
    `</a:clrScheme>` +
    `<a:fontScheme name="Office">` +
    `<a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>` +
    `</a:fontScheme>` +
    `<a:fmtScheme name="Office">` +
    `<a:fillStyleLst>${fill}${fill}${fill}</a:fillStyleLst>` +
    `<a:lnStyleLst>${line}${line}${line}</a:lnStyleLst>` +
    `<a:effectStyleLst>` +
    `<a:effectStyle><a:effectLst/></a:effectStyle>` +
    `<a:effectStyle><a:effectLst/></a:effectStyle>` +
    `<a:effectStyle><a:effectLst/></a:effectStyle>` +
    `</a:effectStyleLst>` +
    `<a:bgFillStyleLst>${fill}${fill}${fill}</a:bgFillStyleLst>` +
    `</a:fmtScheme>` +
    `</a:themeElements>` +
    `</a:theme>`
  );
};

/** A list style, named `element`, whose every level has text of a size in hundredths of a point. */
export const textStyle = (element: string, size: number): string =>
  `<${element}>${Array.makeBy(9, (index) => `<a:lvl${index + 1}pPr><a:defRPr sz="${size}"/></a:lvl${index + 1}pPr>`).join("")}</${element}>`;

/** A shape tree holding `shapes`. */
const spTree = (shapes: string): string =>
  `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr/>${shapes}</p:spTree>`;

/** The master, which says the size of titles and other text, and where they go. */
export const slideMasterXml = ({ fontSize, titleSize }: Frame, layouts: DeckLayouts): string =>
  XML_DECL +
  `<p:sldMaster xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  `<p:cSld>${spTree(slotShapes(layouts.titleAndText.slots))}</p:cSld>` +
  COLOR_MAP +
  `<p:sldLayoutIdLst>${layoutList(layouts)
    .map(({ part }) => `<p:sldLayoutId id="${2147483648 + part}" r:id="rId${part}"/>`)
    .join("")}</p:sldLayoutIdLst>` +
  `<p:txStyles>${textStyle("p:titleStyle", titleSize)}${textStyle("p:bodyStyle", fontSize)}${textStyle("p:otherStyle", fontSize)}</p:txStyles>` +
  `</p:sldMaster>`;

export const slideLayoutXml = ({ name, type, slots }: DeckLayout): string =>
  XML_DECL +
  `<p:sldLayout xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}" type="${type}" preserve="1">` +
  `<p:cSld name="${name}">${spTree(slotShapes(slots))}</p:cSld>` +
  `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
  `</p:sldLayout>`;

export const slideMasterRelsXml = (layouts: DeckLayouts): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  layoutList(layouts)
    .map(
      ({ part }) =>
        `<Relationship Id="rId${part}" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout${part}.xml"/>`,
    )
    .join("") +
  `<Relationship Id="rIdTheme" Type="${REL_THEME}" Target="../theme/theme1.xml"/>` +
  `</Relationships>`;

export const slideLayoutRelsXml = (): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_SLIDE_MASTER}" Target="../slideMasters/slideMaster1.xml"/>` +
  `</Relationships>`;

/** A slide's relationships: its layout, its notes slide's number if it has one, and its links'. */
export const slideRelsXml = (
  { part }: DeckLayout,
  notes: Option.Option<number>,
  links: string,
): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_SLIDE_LAYOUT}" Target="../slideLayouts/slideLayout${part}.xml"/>` +
  Option.match(notes, {
    onNone: () => "",
    onSome: (count) =>
      `<Relationship Id="rId2" Type="${REL_NOTES_SLIDE}" Target="../notesSlides/notesSlide${count}.xml"/>`,
  }) +
  links +
  `</Relationships>`;

/** A shape of the notes page: a picture of the slide, or its notes in `txBody`. */
const notesShape = (
  id: number,
  name: string,
  placeholder: string,
  [yValue, height]: readonly [number, number],
  txBody: string,
): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/>` +
  `<p:cNvSpPr>${txBody === "" ? `<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>` : `<a:spLocks noGrp="1"/>`}</p:cNvSpPr>` +
  `<p:nvPr><p:ph ${placeholder}/></p:nvPr></p:nvSpPr>` +
  `<p:spPr><a:xfrm><a:off x="685800" y="${yValue}"/><a:ext cx="5486400" cy="${height}"/></a:xfrm>` +
  `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${txBody}</p:sp>`;

/** The notes page's shapes, its notes being the paragraphs `paras`. */
const notesTree = (paras: string, withFallback: (shape: string) => string): string =>
  `<p:cSld><p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
  notesShape(2, "Slide Image", `type="sldImg"`, [1143000, 4114800], "") +
  withFallback(
    notesShape(
      3,
      "Notes",
      `type="body" idx="1"`,
      [5486400, 3200400],
      `<p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody>`,
    ),
  ) +
  `</p:spTree></p:cSld>`;

export const notesMasterXml = (): string =>
  XML_DECL +
  `<p:notesMaster xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  notesTree(`<a:p><a:endParaRPr/></a:p>`, identity) +
  // PowerPoint's size for notes, whatever that of the slides' text
  `${COLOR_MAP}${textStyle("p:notesStyle", 1200)}</p:notesMaster>`;

export const notesMasterRelsXml = (): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_THEME}" Target="../theme/theme2.xml"/>` +
  `</Relationships>`;

/** A notes slide of `paras`, whose shape `withFallback` gives a form without what apps may not know. */
export const notesSlideXml = (paras: string, withFallback: (shape: string) => string): string =>
  XML_DECL +
  `<p:notes xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  `${notesTree(paras, withFallback)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;

/** The relationships of slide `count`'s notes slide. */
export const notesSlideRelsXml = (count: number, links: string): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_NOTES_MASTER}" Target="../notesMasters/notesMaster1.xml"/>` +
  `<Relationship Id="rId2" Type="${REL_SLIDE}" Target="../slides/slide${count}.xml"/>` +
  `${links}</Relationships>`;

export const rootRelsXml = (): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="ppt/presentation.xml"/>` +
  propsRelationships("rId2", "rId3") +
  `</Relationships>`;

/** The content types of a deck of `slideCount` slides, those numbered in `notes` having notes, and its picture `files`. */
export const contentTypesXml = (
  slideCount: number,
  notes: ReadonlyArray<number>,
  layouts: DeckLayouts,
  files: PictureFiles["written"],
): string => {
  const slides = globalThis.Array.from(
    { length: slideCount },
    (_, index) =>
      `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="${CT_SLIDE}"/>`,
  ).join("");
  return (
    XML_DECL +
    `<Types xmlns="${NS_CONTENT_TYPES}">` +
    `<Default Extension="rels" ContentType="${CT_RELS}"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/ppt/presentation.xml" ContentType="${CT_PRESENTATION}"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT_SLIDE_MASTER}"/>` +
    layoutList(layouts)
      .map(
        ({ part }) =>
          `<Override PartName="/ppt/slideLayouts/slideLayout${part}.xml" ContentType="${CT_SLIDE_LAYOUT}"/>`,
      )
      .join("") +
    `<Override PartName="/ppt/theme/theme1.xml" ContentType="${CT_THEME}"/>` +
    slides +
    (Array.isReadonlyArrayEmpty(notes)
      ? ""
      : `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${CT_NOTES_MASTER}"/>` +
        `<Override PartName="/ppt/theme/theme2.xml" ContentType="${CT_THEME}"/>`) +
    notes
      .map(
        (note) =>
          `<Override PartName="/ppt/notesSlides/notesSlide${note}.xml" ContentType="${CT_NOTES_SLIDE}"/>`,
      )
      .join("") +
    files
      .map(
        ({ target, resource }) =>
          `<Override PartName="/ppt/${target}" ContentType="${escapeAttr(resource.mediaType)}"/>`,
      )
      .join("") +
    PROPS_CONTENT_TYPES +
    `</Types>`
  );
};
