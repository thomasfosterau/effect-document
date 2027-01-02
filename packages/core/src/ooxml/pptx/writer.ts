/**
 * The PPTX Writer: a PPTX-profile document -> .pptx bytes.
 *
 * Renders the document's `SlideShow` (and any loose top-level prose, wrapped in
 * a slide) as PresentationML slides: each shape becomes a `<p:sp>` with a text
 * body of paragraphs/runs. Bundles the constant master/layout/theme parts so
 * the result is a structurally valid deck, with a notes master when a slide
 * has notes.
 */

import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type Block,
  type Header,
  type Inline,
  Para,
  type Picture,
  type Placeholder,
  type Plain,
  type Shape,
  ShapeGeometry,
  Str,
  type TableShape,
  Slide,
  TextBox,
} from "../../schema/index.ts";
import {
  type BlockOf,
  type Doc,
  type InlineOf,
  isNodeIn,
  type Diagnostic,
} from "../../profile/index.ts";
import {
  bytes,
  type Content,
  makeWriter,
  DocumentWriteError,
  logDiagnostics,
  type Writer,
  text as textContent,
} from "../../io/index.ts";
import { metadataDiagnostics } from "../../io/metaDates.ts";
import {
  NS_PKG_REL,
  NS_REL_DOC,
  propsParts,
  XML_DECL,
  escapeAttr,
  escapeXml,
  flatPackage,
} from "../shared/index.ts";
import { zipOf } from "../../zip/archive.ts";
import {
  NS_A,
  NS_P,
  REL_NOTES_MASTER,
  REL_SLIDE,
  REL_SLIDE_MASTER,
  contentTypesXml,
  notesMasterRelsXml,
  notesMasterXml,
  notesSlideRelsXml,
  notesSlideXml,
  rootRelsXml,
  slideLayoutRelsXml,
  slideLayoutXml,
  slideMasterRelsXml,
  slideMasterXml,
  slideRelsXml,
  textStyle,
  themeXml,
} from "./parts.ts";
import { equationXml } from "../shared/mathXml.ts";
import { type Box, boxOf, upright, xfrmXml } from "./boxes.ts";
import { bodyProperties, fittedHeights } from "./fit.ts";
import { type Frame, frameOf, isFrameSize } from "./frame.ts";
import {
  type DeckLayout,
  type DeckLayouts,
  inherits,
  isTitle,
  layoutFor,
  layoutList,
  layoutsOf,
  type Slot,
  slotsFor,
} from "./layouts.ts";
import { hasOtherAttributes } from "../../io/pictures.ts";
import { PictureFiles } from "../shared/media.ts";
import { PartRels } from "./links.ts";
import { writePicture } from "./pictures.ts";
import { sectionsXml } from "./sections.ts";
import { writeTable } from "./tables.ts";
import { Pptx, type PptxFeature } from "./profile.ts";
import { checked, setting, settingOr } from "../../io/settings.ts";

interface Fmt {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  /** The `a:hlinkClick` of the link the run is in. */
  link?: string;
}

const aRun = (text: string, fmt: Fmt, lang: string): string =>
  `<a:r><a:rPr${lang}${fmt.b ? ' b="1"' : ""}${fmt.i ? ' i="1"' : ""}${fmt.u ? ' u="sng"' : ""}${fmt.strike ? ' strike="sngStrike"' : ""}${fmt.link ? `>${fmt.link}</a:rPr>` : "/>"}<a:t>${escapeXml(text)}</a:t></a:r>`;

const inlineRuns = (ns: ReadonlyArray<Inline>, fmt: Fmt, links: PartRels): string =>
  ns.map((inline) => inlineToRuns(inline, fmt, links)).join("");

/** The font of an equation's runs, which PowerPoint needs to be told. */
const mathRun = (lang: string): string =>
  `<a:rPr${lang}><a:latin typeface="Cambria Math"/></a:rPr>`;

/**
 * An inline of the PPTX profile. The table is exhaustive over the profile's
 * inlines, so a feature added to the profile without a rendering here is a
 * compile error.
 */
const pptxInline = (inlineOf: InlineOf<PptxFeature>, fmt: Fmt, links: PartRels): string =>
  Match.valueTags(inlineOf, {
    Str: (str) => aRun(str.text, fmt, links.lang),
    Space: () => aRun(" ", fmt, links.lang),
    SoftBreak: () => aRun(" ", fmt, links.lang),
    LineBreak: () =>
      fmt.link ? `<a:br><a:rPr${links.lang}>${fmt.link}</a:rPr></a:br>` : "<a:br/>",
    Emph: (emph) => inlineRuns(emph.content, { ...fmt, i: true }, links),
    Strong: (strong) => inlineRuns(strong.content, { ...fmt, b: true }, links),
    Underline: (underline) => inlineRuns(underline.content, { ...fmt, u: true }, links),
    Strikeout: (strikeout) => inlineRuns(strikeout.content, { ...fmt, strike: true }, links),
    Math: (equation) =>
      links.equation(
        equationXml(equation, mathRun(links.lang)),
        aRun(equation.text, fmt, links.lang),
      ),
    // a link inside a link is text of the outer one
    Link: (link) =>
      inlineRuns(
        link.content,
        fmt.link === undefined ? { ...fmt, link: links.click(link.target) } : fmt,
        links,
      ),
  });

/** Inlines outside the profile (in a document handed over with `trustAs`) are dropped. */
const inlineToRuns = (inline: Inline, fmt: Fmt, links: PartRels): string =>
  isNodeIn(Pptx, inline) ? pptxInline(inline, fmt, links) : "";

/** A paragraph: its bullet element, runs, level and any further `a:pPr` attributes (`marL`, `indent`). */
const aPara = (bullet: string, runs: string, lvl = 0, attrs = ""): string =>
  `<a:p><a:pPr${lvl > 0 ? ` lvl="${lvl}"` : ""}${attrs}>${bullet}</a:pPr>${runs}</a:p>`;

/** What a part's paragraphs are written with: where its links go, and a list paragraph's hanging indent in EMU. */
interface PartText {
  readonly links: PartRels;
  readonly hanging: number;
}

/**
 * The left margin of list level `lvl`, in EMU. An item's paragraph hangs its
 * bullet in it, and the item's later paragraphs are written at the same
 * margin without a bullet, as PowerPoint writes them, so the reader can tell
 * them from paragraphs after the list.
 */
const levelMargin = (lvl: number, hanging: number): number => hanging * (lvl + 1);

/** An item's first block, when it is a paragraph: its bulleted paragraph. */
const isLead = (block?: Block): block is Para | Plain | Header =>
  block !== undefined &&
  (Predicate.isTagged(block, "Para") ||
    Predicate.isTagged(block, "Plain") ||
    Predicate.isTagged(block, "Header"));

const BULLET = '<a:buChar char="&#8226;"/>';
/** An auto-numbered paragraph; the first item of each list says where it starts. */
const autoNum = (startAt: Option.Option<number>): string =>
  `<a:buAutoNum type="arabicPeriod"${Option.match(startAt, { onNone: () => "", onSome: (count) => ` startAt="${count}"` })}/>`;
/** DrawingML paragraph levels run 0-8. */
const MAX_LVL = 8;

/**
 * Render a block as paragraphs. Nested lists inside a list item become
 * paragraphs one `lvl` deeper. `inTitle`: the shape is a title placeholder,
 * whose text the reader takes as headers, so headers there need no bold.
 */
const blockToParas = (block: Block, lvl: number, inTitle: boolean, part: PartText): string => {
  // outside the profile, in a document handed over with `trustAs`: dropped
  return isNodeIn(Pptx, block) ? pptxBlock(block, lvl, inTitle, part) : "";
};

/**
 * An item's block after its bulleted paragraph: a nested list one `lvl`
 * deeper, or a paragraph at the item's margin without a bullet.
 */
const itemBlock = (block: Block, lvl: number, inTitle: boolean, part: PartText): string =>
  Predicate.isTagged(block, "BulletList") || Predicate.isTagged(block, "OrderedList")
    ? blockToParas(block, Math.min(lvl + 1, MAX_LVL), inTitle, part)
    : isLead(block)
      ? aPara(
          "<a:buNone/>",
          inlineRuns(block.content, {}, part.links),
          lvl,
          ` marL="${levelMargin(lvl, part.hanging)}" indent="0"`,
        )
      : "";

/**
 * A list's items as paragraphs: each item's first paragraph bulleted (empty
 * when the item starts with a list), its other blocks after it. `bullet`
 * gives an item's bullet element from its index.
 */
const listParas = (
  items: ReadonlyArray<ReadonlyArray<Block>>,
  bullet: (index: number) => string,
  lvl: number,
  inTitle: boolean,
  part: PartText,
): string =>
  items
    .map((it, index) => {
      const [first, ...rest] = it;
      const lead = isLead(first) ? first.content : [];
      const attrs = ` marL="${levelMargin(lvl, part.hanging)}" indent="-${part.hanging}"`;
      return (
        aPara(bullet(index), inlineRuns(lead, {}, part.links), lvl, attrs) +
        (isLead(first) ? rest : it).map((block) => itemBlock(block, lvl, inTitle, part)).join("")
      );
    })
    .join("");

/** A block of the PPTX profile; exhaustive over the profile's blocks. */
const pptxBlock = (
  blockOf: BlockOf<PptxFeature>,
  lvl: number,
  inTitle: boolean,
  part: PartText,
): string =>
  Match.valueTags(blockOf, {
    Para: (para) => aPara("<a:buNone/>", inlineRuns(para.content, {}, part.links)),
    Plain: (plain) => aPara("<a:buNone/>", inlineRuns(plain.content, {}, part.links)),
    // A slide's title: plain title text, which the reader takes back as a
    // level-1 header. The profile allows a header nowhere else; one
    // outside a title placeholder, in a document that breaks the profile's
    // rules, is a bold paragraph, the nearest PPTX has.
    Header: (h) =>
      aPara("<a:buNone/>", inlineRuns(h.content, inTitle ? {} : { b: true }, part.links)),
    BulletList: (bulletList) => listParas(bulletList.items, () => BULLET, lvl, inTitle, part),
    // The first item's `startAt` starts a new list, so adjacent ordered lists
    // stay separate, and carries the list's start.
    OrderedList: (orderedList) =>
      listParas(
        orderedList.items,
        (index) =>
          autoNum(index === 0 ? Option.orElseSome(orderedList.start, () => 1) : Option.none()),
        lvl,
        inTitle,
        part,
      ),
    // a slide show isn't prose: its slides are written as slides
    SlideShow: () => "",
  });

/** What the writer changes in a deck's pictures and tables. */
interface Changes {
  readonly pictures: PictureFiles;
  /** How many pictures have attributes other than their size. */
  attributed: number;
  /** How many tables have more rows of head or foot than one of each. */
  tableRows: number;
  /** How many tables have a caption, which is written as a text box above it. */
  captions: number;
  /** How many slide shows have another size than the deck's. */
  resized: number;
}

/** Where the caption of a table goes: a line above it. */
const captionPlace = ({ x: xValue, y: yValue, width }: ShapeGeometry): ShapeGeometry =>
  new ShapeGeometry({ x: xValue, y: Math.max(0, yValue - CAPTION), width, height: CAPTION });
/** The height of a caption, in points. */
const CAPTION = 30;

/** The properties of a text shape in `box`. */
const shapeAt = (box: Box): string =>
  `${xfrmXml("a:xfrm", box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>`;

/** Writes one slide's shapes, each in its place, or below the last such without one. */
class ShapeWriter {
  private readonly rels: PartRels;
  private readonly changes: Changes;
  private readonly frame: Frame;
  private readonly part: PartText;
  private y: number;
  // id 1 is the group shape
  private id = 1;

  constructor(rels: PartRels, changes: Changes, frame: Frame) {
    this.rels = rels;
    this.changes = changes;
    this.frame = frame;
    this.part = { links: rels, hanging: frame.hanging };
    this.y = frame.top;
  }

  /**
   * The id and place of the next shape: its own, or below the last without
   * one, `width` by `height`.
   */
  private place(geometry: Shape["geometry"], width: number, height: number) {
    this.id += 1;
    const { id, y: yValue } = this;
    if (Option.isSome(geometry)) return { id, box: boxOf(geometry.value) };
    this.y = yValue + height + this.frame.gap;
    return { id, box: upright(this.leftOf(width), yValue, width, height) };
  }

  /** Where a shape as wide as `width` starts: where the text does, or centred when it is wider. */
  private leftOf(width: number): number {
    const { left, textWidth, width: slide } = this.frame;
    return width > textWidth ? Math.max(0, Math.round((slide - width) / 2)) : left;
  }

  /** A placeholder in its slot of the layout. */
  private inSlot(shape: Placeholder, slot: Slot): string {
    this.id += 1;
    const { box } = slot;
    return this.textShape(shape, this.id, box, inherits(shape, slot) ? "" : shapeAt(box));
  }

  private text(shape: TextBox | Placeholder, height: number): string {
    const { id, box } = this.place(shape.geometry, this.frame.textWidth, height);
    return this.textShape(shape, id, box, shapeAt(box));
  }

  /** A text shape in `box`, which `properties` says unless the layout does. */
  private textShape(
    shape: TextBox | Placeholder,
    id: number,
    box: Box,
    properties: string,
  ): string {
    const isPlaceholder = Predicate.isTagged(shape, "Placeholder");
    const ph = isPlaceholder
      ? `<p:ph type="${escapeAttr(shape.placeholderType)}"${Option.match(shape.idx, { onNone: () => "", onSome: (index) => ` idx="${index}"` })}/>`
      : "";
    const inTitle = isTitle(shape);
    const { fontSize, titleSize } = this.frame;
    const paras =
      shape.content.map((block) => blockToParas(block, 0, inTitle, this.part)).join("") ||
      "<a:p><a:pPr><a:buNone/></a:pPr></a:p>";
    return this.rels.withFallback(
      `<p:sp>` +
        `<p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr${isPlaceholder ? "" : ' txBox="1"'}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
        `<p:spPr>${properties}</p:spPr>` +
        `<p:txBody>${bodyProperties(shape.content, box, inTitle ? titleSize : fontSize)}<a:lstStyle/>${paras}</p:txBody>` +
        `</p:sp>`,
    );
  }

  private picture(shape: Picture, most: number): string {
    if (hasOtherAttributes(shape)) this.changes.attributed += 1;
    const { textWidth, width: widest } = this.frame;
    const written = writePicture(shape, this.changes.pictures, this.rels, textWidth, [
      widest,
      most,
    ]);
    if (Option.isNone(written)) {
      this.changes.pictures.missing += 1;
      const alt = Option.toArray(shape.alt).map((text) => new Str({ text }));
      return this.text(
        new TextBox({ geometry: shape.geometry, content: [new Para({ content: alt })] }),
        most,
      );
    }
    const { xml, width, height } = written.value;
    const { id, box } = this.place(shape.geometry, width, height);
    return xml(id, box);
  }

  private table({ geometry, table }: TableShape): string {
    if (table.head.length > 1 || table.foot.length > 1) this.changes.tableRows += 1;
    const caption = Option.match(table.caption, {
      onNone: () => "",
      onSome: (content) => {
        this.changes.captions += 1;
        return this.text(
          new TextBox({
            geometry: Option.map(geometry, captionPlace),
            content: [new Para({ content })],
          }),
          this.frame.textHeight,
        );
      },
    });
    const { xml, width, height } = writeTable(
      table,
      this.frame,
      Option.map(geometry, boxOf),
      (blocks) => blocks.map((block) => blockToParas(block, 0, false, this.part)).join(""),
    );
    const { id, box } = this.place(geometry, width, height);
    return (
      caption +
      this.rels.withFallback(
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/>` +
          `<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
          `${xfrmXml("p:xfrm", upright(box.x, box.y, width, height))}${xml}</p:graphicFrame>`,
      )
    );
  }

  /** A shape as XML, exhaustive over the shapes there are; `height` is for one without a place. */
  private shape(shape: Shape, height: number): string {
    return Match.valueTags(shape, {
      TextBox: (textBox) => this.text(textBox, height),
      Placeholder: (placeholder) => this.text(placeholder, height),
      Picture: (picture) => this.picture(picture, height),
      TableShape: (tableShape) => this.table(tableShape),
    });
  }

  /** A slide's shapes as XML. */
  shapes(shapes: ReadonlyArray<Shape>, layout: DeckLayout): string {
    const { frame } = this;
    const slots = slotsFor(shapes, layout);
    // a title in its place has the others below it
    if (slots.some(Option.isSome)) this.y = frame.top + frame.titleHeight + frame.gap;
    const heights = fittedHeights(shapes, slots, this.y, frame, this.changes.pictures);
    return Array.zipWith(shapes, Array.zip(slots, heights), (shape, [slot, height]) =>
      Option.isSome(slot) && Predicate.isTagged(shape, "Placeholder")
        ? this.inSlot(shape, slot.value)
        : this.shape(
            shape,
            Option.getOrElse(height, () => frame.height),
          ),
    ).join("");
  }
}

const isHidden = ({ hidden }: Slide): boolean => Option.getOrElse(hidden, () => false);

const slideXml = (slide: Slide, shapes: ShapeWriter, layout: DeckLayout): string =>
  XML_DECL +
  `<p:sld xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}"${isHidden(slide) ? ' show="0"' : ""}>` +
  `<p:cSld><p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
  shapes.shapes(slide.shapes, layout) +
  `</p:spTree></p:cSld>` +
  `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
  `</p:sld>`;

/** The id of the first slide in the presentation, the least there may be. */
const FIRST_ID = 256;

const presentationXml = (slides: ReadonlyArray<Slide>, notes: boolean, frame: Frame): string =>
  XML_DECL +
  `<p:presentation xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>` +
  (notes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotes"/></p:notesMasterIdLst>` : "") +
  `<p:sldIdLst>` +
  slides
    .map((_, index) => `<p:sldId id="${FIRST_ID + index}" r:id="rIdSlide${index + 1}"/>`)
    .join("") +
  `</p:sldIdLst>` +
  `<p:sldSz cx="${frame.width}" cy="${frame.height}"/><p:notesSz cx="6858000" cy="9144000"/>` +
  textStyle("p:defaultTextStyle", frame.fontSize) +
  sectionsXml(slides, FIRST_ID) +
  `</p:presentation>`;

const presentationRelsXml = (slideCount: number, notes: boolean): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rIdMaster" Type="${REL_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/>` +
  (notes
    ? `<Relationship Id="rIdNotes" Type="${REL_NOTES_MASTER}" Target="notesMasters/notesMaster1.xml"/>`
    : "") +
  globalThis.Array.from(
    { length: slideCount },
    (_, index) =>
      `<Relationship Id="rIdSlide${index + 1}" Type="${REL_SLIDE}" Target="slides/slide${index + 1}.xml"/>`,
  ).join("") +
  `</Relationships>`;

/** A part of the package: its path and content. */
type Part = readonly [path: string, xml: string];

/** What every slide of a deck is written with. */
interface Deck {
  /** How many slides it has. */
  readonly count: number;
  readonly frame: Frame;
  readonly layouts: DeckLayouts;
  /** The `lang` attribute of its text. */
  readonly lang: string;
}

/** A deck's `lang` attribute: its metadata's language, where that is a language tag. */
const langOf = ({ lang }: Doc<PptxFeature>["meta"]): string =>
  Predicate.isString(lang) && /^[a-z]{2,8}(?:-[a-z\d]{1,8})*$/i.test(lang) ? ` lang="${lang}"` : "";

/** A slide's parts: the slide, number `n` of the deck, and its notes if it has any. */
const slideParts = (
  slide: Slide,
  total: number,
  changes: Changes,
  deck: Deck,
): ReadonlyArray<Part> => {
  const { count, frame, layouts, lang } = deck;
  const links = new PartRels(count, "", lang);
  const layout = layoutFor(slide.shapes, layouts);
  const xml = slideXml(slide, new ShapeWriter(links, changes, frame), layout);
  const noted = Option.map(slide.notes, () => total);
  return [
    [`ppt/slides/slide${total}.xml`, xml],
    [`ppt/slides/_rels/slide${total}.xml.rels`, slideRelsXml(layout, noted, links.relationships)],
    ...Option.match(slide.notes, {
      onNone: () => [],
      onSome: (blocks) => notesParts(blocks, total, deck),
    }),
  ];
};

/** The hanging indent of a list in the notes, whose page is of one size. */
const NOTES_HANGING = 342_900;

/** The parts of slide `n`'s notes. */
const notesParts = (
  notes: ReadonlyArray<Block>,
  total: number,
  { count, lang }: Deck,
): ReadonlyArray<Part> => {
  const links = new PartRels(count, "../slides/", lang);
  const part = { links, hanging: NOTES_HANGING };
  const paras = notes.map((note) => blockToParas(note, 0, false, part)).join("") || "<a:p/>";
  return [
    [
      `ppt/notesSlides/notesSlide${total}.xml`,
      notesSlideXml(paras, (shape) => links.withFallback(shape)),
    ],
    [
      `ppt/notesSlides/_rels/notesSlide${total}.xml.rels`,
      notesSlideRelsXml(total, links.relationships),
    ],
  ];
};

/** The master of the notes pages, which a deck with notes needs, and its theme. */
const notesMasterParts = (): ReadonlyArray<Part> => [
  ["ppt/notesMasters/notesMaster1.xml", notesMasterXml()],
  ["ppt/notesMasters/_rels/notesMaster1.xml.rels", notesMasterRelsXml()],
  ["ppt/theme/theme2.xml", themeXml()],
];

/** One kind of change, with how many times it was made. */
const report = (
  count: number,
  code: string,
  severity: Diagnostic["severity"],
  detail: string,
): ReadonlyArray<Diagnostic> =>
  count === 0
    ? []
    : [
        {
          format: "pptx",
          stage: "write",
          code: `pptx.${code}`,
          severity,
          path: [],
          detail: `${count} ${detail}`,
        },
      ];
/** What the writer changed, a diagnostic for each kind. */
const changeDiagnostics = ({
  pictures: { missing },
  attributed,
  tableRows,
  captions,
  resized,
}: Changes): ReadonlyArray<Diagnostic> => {
  return [
    ...report(
      missing,
      "imageMissing",
      "dropped-content",
      "picture(s) written as their alternate text: the document has no file for them",
    ),
    ...report(
      attributed,
      "imageAttributesSkipped",
      "dropped-formatting",
      "picture(s) with attributes other than a width and height, which are not written",
    ),
    ...report(
      tableRows,
      "tableRowsFlattened",
      "converted",
      "table(s) with more than one row of head or foot: the others are written as body rows",
    ),
    ...report(
      captions,
      "tableCaption",
      "converted",
      "table caption(s) written as a text box above the table",
    ),
    ...report(
      resized,
      "slideSize",
      "converted",
      "slide show(s) of a size PPTX has no slides of, or unlike the first one's: a deck has one size, of 1 to 56 inches a side",
    ),
  ];
};

/** Options for the PPTX writer. */
export const PptxWriterOptions = Schema.Struct({
  /** Zip compression level 0-9 (defaults to 6). */
  compressionLevel: setting(Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])),
  /**
   * A presentation (`"pptx"`, the default), a show, which opens as it is
   * presented (`"ppsx"`), or a template (`"potx"`).
   */
  variant: setting(Schema.Literals(["pptx", "ppsx", "potx"])),
  /**
   * Write one XML file, PowerPoint's "XML Presentation", in place of a zip
   * (no by default). The output is text.
   */
  flat: setting(Schema.Boolean),
});
export type PptxWriterOptions = typeof PptxWriterOptions.Type;

/** Create a PPTX Writer. */
export const makePptxWriter = (given: PptxWriterOptions = {}): Writer<PptxFeature> => {
  const options = checked(PptxWriterOptions, given);
  const level = settingOr(options.compressionLevel, 6);
  const variant = settingOr(options.variant, "pptx");
  const isFlat = settingOr(options.flat, false);
  const write = (doc: Doc<PptxFeature>): Effect.Effect<Content, DocumentWriteError> => {
    const changes: Changes = {
      pictures: new PictureFiles(Option.getOrElse(doc.resources, () => ({}))),
      attributed: 0,
      tableRows: 0,
      captions: 0,
      resized: 0,
    };
    return Effect.try({
      try: () => {
        // Collect slides from any SlideShow blocks; wrap loose prose in a slide.
        const slides: Slide[] = [];
        const loose: Block[] = [];
        const sizes = doc.blocks.flatMap((block) =>
          Predicate.isTagged(block, "SlideShow") ? Option.toArray(block.size) : [],
        );
        const frame = frameOf(Array.head(sizes));
        changes.resized = sizes.filter((size) => !isFrameSize(size, frame)).length;
        for (const block of doc.blocks) {
          if (Predicate.isTagged(block, "SlideShow")) slides.push(...block.slides);
          else loose.push(block);
        }
        if (Array.isReadonlyArrayNonEmpty(loose))
          slides.push(new Slide({ shapes: [new TextBox({ content: loose })] }));
        if (Array.isReadonlyArrayEmpty(slides)) slides.push(new Slide({ shapes: [] }));

        const count = slides.length;
        const layouts = layoutsOf(frame);
        const noted = slides.flatMap((slide, index) =>
          Option.isSome(slide.notes) ? [index + 1] : [],
        );
        const hasNotes = Array.isReadonlyArrayNonEmpty(noted);
        const written = slides.flatMap((slide, index) =>
          slideParts(slide, index + 1, changes, { count, frame, layouts, lang: langOf(doc.meta) }),
        );
        const pictures = changes.pictures.written;
        const files = {
          "[Content_Types].xml": contentTypesXml(count, noted, layouts, pictures, variant),
          "_rels/.rels": rootRelsXml(),
          "ppt/presentation.xml": presentationXml(slides, hasNotes, frame),
          "ppt/_rels/presentation.xml.rels": presentationRelsXml(count, hasNotes),
          "ppt/slideMasters/slideMaster1.xml": slideMasterXml(frame, layouts),
          "ppt/slideMasters/_rels/slideMaster1.xml.rels": slideMasterRelsXml(layouts),
          "ppt/theme/theme1.xml": themeXml(),
          ...propsParts(doc.meta),
          ...Object.fromEntries([
            ...(hasNotes ? notesMasterParts() : []),
            ...layoutList(layouts).flatMap((layout): ReadonlyArray<Part> => [
              [`ppt/slideLayouts/slideLayout${layout.part}.xml`, slideLayoutXml(layout)],
              [`ppt/slideLayouts/_rels/slideLayout${layout.part}.xml.rels`, slideLayoutRelsXml()],
            ]),
            ...written,
            ...pictures.map(({ target, resource }) => [`ppt/${target}`, resource.bytes] as const),
          ]),
        };

        return isFlat
          ? textContent(flatPackage(files, "PowerPoint.Show"))
          : bytes(zipOf(files, level));
      },
      catch: (cause) =>
        new DocumentWriteError({
          format: "pptx",
          reason: `Failed to generate pptx: ${String(cause)}`,
          cause,
        }),
    }).pipe(
      Effect.tap(() =>
        logDiagnostics([...changeDiagnostics(changes), ...metadataDiagnostics("pptx", doc.meta)]),
      ),
    );
  };
  return makeWriter("pptx", Pptx, write);
};

/** A PPTX writer, as a service: a program that depends on it can have one provided. */
export class PptxWriter extends Context.Service<PptxWriter, Writer<PptxFeature>>()(
  "@thomasfosterau/effect-document/PptxWriter",
) {
  /** The PPTX writer with its default options. */
  static readonly layer = Layer.sync(PptxWriter, () => makePptxWriter());

  /** A PPTX writer with `options`. */
  static readonly layerWith = (options: PptxWriterOptions): Layer.Layer<PptxWriter> =>
    Layer.sync(PptxWriter, () => makePptxWriter(options));
}
