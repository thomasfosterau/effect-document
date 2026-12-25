/**
 * The PPTX Writer: a PPTX-profile document -> .pptx bytes.
 *
 * Renders the document's `SlideShow` (and any loose top-level prose, wrapped in
 * a slide) as PresentationML slides: each shape becomes a `<p:sp>` with a text
 * body of paragraphs/runs. Bundles the constant master/layout/theme parts so
 * the result is a structurally valid deck, with a notes master when a slide
 * has notes.
 */

import * as Option from "effect/Option";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type Block,
  type BlockOf,
  bytes,
  type Content,
  type Doc,
  type Header,
  type Inline,
  type InlineOf,
  isNodeIn,
  makeWriter,
  makeWriterTag,
  type Diagnostic,
  Para,
  type Picture,
  type Placeholder,
  type Plain,
  type Shape,
  Str,
  type TableShape,
  Slide,
  TextBox,
  WriteError,
  logDiagnostics,
  type Writer,
} from "../../index.ts";
import {
  metadataDiagnostics,
  NS_PKG_REL,
  NS_REL_DOC,
  propsParts,
  XML_DECL,
  escapeAttr,
  escapeXml,
  zipParts,
} from "../shared/index.ts";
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
  TEXT_SHARE,
  themeXml,
} from "./parts.ts";
import { hasOtherAttributes, PictureFiles } from "../shared/media.ts";
import { PartRels } from "./links.ts";
import { writePicture } from "./pictures.ts";
import { writeTable } from "./tables.ts";
import { Pptx, type PptxFeature, TITLE_PLACEHOLDER_TYPES } from "./profile.ts";
import { settingOr } from "../../io/settings.ts";

interface Fmt {
  b?: boolean;
  i?: boolean;
  u?: boolean;
  strike?: boolean;
  /** The `a:hlinkClick` of the link the run is in. */
  link?: string;
}

const aRun = (text: string, f: Fmt): string =>
  `<a:r><a:rPr lang="en-US"${f.b ? ' b="1"' : ""}${f.i ? ' i="1"' : ""}${f.u ? ' u="sng"' : ""}${f.strike ? ' strike="sngStrike"' : ""}${f.link ? `>${f.link}</a:rPr>` : "/>"}<a:t>${escapeXml(text)}</a:t></a:r>`;

const inlineRuns = (ns: ReadonlyArray<Inline>, f: Fmt, links: PartRels): string =>
  ns.map((n) => inlineToRuns(n, f, links)).join("");

/**
 * An inline of the PPTX profile. The table is exhaustive over the profile's
 * inlines, so a feature added to the profile without a rendering here is a
 * compile error.
 */
const pptxInline = (n: InlineOf<PptxFeature>, f: Fmt, links: PartRels): string =>
  Match.valueTags(n, {
    Str: (s) => aRun(s.text, f),
    Space: () => aRun(" ", f),
    SoftBreak: () => aRun(" ", f),
    LineBreak: () => (f.link ? `<a:br><a:rPr lang="en-US">${f.link}</a:rPr></a:br>` : "<a:br/>"),
    Emph: (m) => inlineRuns(m.content, { ...f, i: true }, links),
    Strong: (m) => inlineRuns(m.content, { ...f, b: true }, links),
    Underline: (m) => inlineRuns(m.content, { ...f, u: true }, links),
    Strikeout: (m) => inlineRuns(m.content, { ...f, strike: true }, links),
    // a link inside a link is text of the outer one
    Link: (l) =>
      inlineRuns(
        l.content,
        f.link === undefined ? { ...f, link: links.click(l.target) } : f,
        links,
      ),
  });

/** Inlines outside the profile (in a document handed over with `trustAs`) are dropped. */
const inlineToRuns = (n: Inline, f: Fmt, links: PartRels): string =>
  isNodeIn(Pptx, n) ? pptxInline(n, f, links) : "";

/** A paragraph: its bullet element, runs, level and any further `a:pPr` attributes (`marL`, `indent`). */
const aPara = (bullet: string, runs: string, lvl = 0, attrs = ""): string =>
  `<a:p><a:pPr${lvl > 0 ? ` lvl="${lvl}"` : ""}${attrs}>${bullet}</a:pPr>${runs}</a:p>`;

/** The hanging indent of a list paragraph, in EMU (a quarter inch is PowerPoint's default). */
const HANGING = 342900;

/**
 * The left margin of list level `lvl`, in EMU. An item's paragraph hangs its
 * bullet in it, and the item's later paragraphs are written at the same
 * margin without a bullet, as PowerPoint writes them, so the reader can tell
 * them from paragraphs after the list.
 */
const levelMargin = (lvl: number): number => HANGING * (lvl + 1);

/** An item's first block, when it is a paragraph: its bulleted paragraph. */
const isLead = (b?: Block): b is Para | Plain | Header =>
  b !== undefined &&
  (Predicate.isTagged(b, "Para") ||
    Predicate.isTagged(b, "Plain") ||
    Predicate.isTagged(b, "Header"));

const BULLET = '<a:buChar char="&#8226;"/>';
/** An auto-numbered paragraph; the first item of each list says where it starts. */
const autoNum = (startAt: Option.Option<number>): string =>
  `<a:buAutoNum type="arabicPeriod"${Option.match(startAt, { onNone: () => "", onSome: (n) => ` startAt="${n}"` })}/>`;
/** DrawingML paragraph levels run 0-8. */
const MAX_LVL = 8;

/**
 * Render a block as paragraphs. Nested lists inside a list item become
 * paragraphs one `lvl` deeper. `inTitle`: the shape is a title placeholder,
 * whose text the reader takes as headers, so headers there need no bold.
 */
const blockToParas = (b: Block, lvl: number, inTitle: boolean, links: PartRels): string => {
  // outside the profile, in a document handed over with `trustAs`: dropped
  return isNodeIn(Pptx, b) ? pptxBlock(b, lvl, inTitle, links) : "";
};

/**
 * An item's block after its bulleted paragraph: a nested list one `lvl`
 * deeper, or a paragraph at the item's margin without a bullet.
 */
const itemBlock = (b: Block, lvl: number, inTitle: boolean, links: PartRels): string =>
  Predicate.isTagged(b, "BulletList") || Predicate.isTagged(b, "OrderedList")
    ? blockToParas(b, Math.min(lvl + 1, MAX_LVL), inTitle, links)
    : isLead(b)
      ? aPara(
          "<a:buNone/>",
          inlineRuns(b.content, {}, links),
          lvl,
          ` marL="${levelMargin(lvl)}" indent="0"`,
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
  links: PartRels,
): string =>
  items
    .map((it, index) => {
      const [first, ...rest] = it;
      const lead = isLead(first) ? first.content : [];
      const attrs = ` marL="${levelMargin(lvl)}" indent="-${HANGING}"`;
      return (
        aPara(bullet(index), inlineRuns(lead, {}, links), lvl, attrs) +
        (isLead(first) ? rest : it).map((x) => itemBlock(x, lvl, inTitle, links)).join("")
      );
    })
    .join("");

/** A block of the PPTX profile; exhaustive over the profile's blocks. */
const pptxBlock = (
  b: BlockOf<PptxFeature>,
  lvl: number,
  inTitle: boolean,
  links: PartRels,
): string =>
  Match.valueTags(b, {
    Para: (p) => aPara("<a:buNone/>", inlineRuns(p.content, {}, links)),
    Plain: (p) => aPara("<a:buNone/>", inlineRuns(p.content, {}, links)),
    // A slide's title: plain title text, which the reader takes back as a
    // level-1 header. The profile allows a header nowhere else; one
    // outside a title placeholder, in a document that breaks the profile's
    // rules, is a bold paragraph, the nearest PPTX has.
    Header: (h) => aPara("<a:buNone/>", inlineRuns(h.content, inTitle ? {} : { b: true }, links)),
    BulletList: (l) => listParas(l.items, () => BULLET, lvl, inTitle, links),
    // The first item's `startAt` starts a new list, so adjacent ordered lists
    // stay separate, and carries the list's start.
    OrderedList: (l) =>
      listParas(
        l.items,
        (i) => autoNum(i === 0 ? Option.orElseSome(l.start, () => 1) : Option.none()),
        lvl,
        inTitle,
        links,
      ),
    // a slide show isn't prose: its slides are written as slides
    SlideShow: () => "",
  });

/** The margin around a slide's shapes, and the width between them, in EMU. */
const MARGIN = 457_200;
const SLIDE = [9_144_000, 6_858_000] as const;
const TEXT_WIDTH = SLIDE[0] * TEXT_SHARE;
/** The height each text shape is given, and the space after a shape. */
const TEXT_HEIGHT = 1_000_000;
const GAP = 100_000;

/** Where a shape as wide as `width` starts: at the margin, or centred when it is wider than the text. */
const leftOf = (width: number): number =>
  width > TEXT_WIDTH ? Math.max(0, Math.round((SLIDE[0] - width) / 2)) : MARGIN;

/** What the writer changes in a deck's pictures and tables. */
interface Changes {
  readonly pictures: PictureFiles;
  /** How many pictures have attributes other than their size. */
  attributed: number;
  /** How many tables have more rows of head or foot than one of each. */
  tableRows: number;
  /** How many tables have a caption, which is written as a text box above it. */
  captions: number;
}

/** Writes one slide's shapes, each below the last. */
class ShapeWriter {
  private readonly rels: PartRels;
  private readonly changes: Changes;
  private y = MARGIN;
  // id 1 is the group shape
  private id = 1;

  constructor(rels: PartRels, changes: Changes) {
    this.rels = rels;
    this.changes = changes;
  }

  /** The id and position of the next shape, `height` high. */
  private place(height: number) {
    const { y } = this;
    this.id += 1;
    this.y = y + height + GAP;
    return { id: this.id, y };
  }

  private text(shape: TextBox | Placeholder): string {
    const { id, y } = this.place(TEXT_HEIGHT);
    const isPlaceholder = Predicate.isTagged(shape, "Placeholder");
    const ph = isPlaceholder
      ? `<p:ph type="${escapeAttr(shape.placeholderType)}"${Option.match(shape.idx, { onNone: () => "", onSome: (i) => ` idx="${i}"` })}/>`
      : "";
    const inTitle = isPlaceholder && TITLE_PLACEHOLDER_TYPES.includes(shape.placeholderType);
    const paras =
      shape.content.map((b) => blockToParas(b, 0, inTitle, this.rels)).join("") ||
      "<a:p><a:pPr><a:buNone/></a:pPr></a:p>";
    return (
      `<p:sp>` +
      `<p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr${isPlaceholder ? "" : ' txBox="1"'}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>` +
      `<p:spPr><a:xfrm><a:off x="${MARGIN}" y="${y}"/><a:ext cx="${TEXT_WIDTH}" cy="${TEXT_HEIGHT}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
      `<p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody>` +
      `</p:sp>`
    );
  }

  private picture(shape: Picture): string {
    if (hasOtherAttributes(shape)) this.changes.attributed += 1;
    const written = writePicture(shape, this.changes.pictures, this.rels, TEXT_WIDTH, SLIDE);
    if (Option.isNone(written)) {
      this.changes.pictures.missing += 1;
      const alt = Option.toArray(shape.alt).map((text) => new Str({ text }));
      return this.text(new TextBox({ content: [new Para({ content: alt })] }));
    }
    const { xml, width, height } = written.value;
    const { id, y } = this.place(height);
    return xml(id, leftOf(width), Math.max(0, Math.min(y, SLIDE[1] - height)));
  }

  private table({ table }: TableShape): string {
    if (table.head.length > 1 || table.foot.length > 1) this.changes.tableRows += 1;
    const caption = Option.match(table.caption, {
      onNone: () => "",
      onSome: (content) => {
        this.changes.captions += 1;
        return this.text(new TextBox({ content: [new Para({ content })] }));
      },
    });
    const { xml, width, height } = writeTable(table, TEXT_WIDTH, (blocks) =>
      blocks.map((b) => blockToParas(b, 0, false, this.rels)).join(""),
    );
    const { id, y } = this.place(height);
    return (
      `${caption}<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/>` +
      `<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
      `<p:xfrm><a:off x="${leftOf(width)}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></p:xfrm>` +
      `${xml}</p:graphicFrame>`
    );
  }

  /** A shape as XML, exhaustive over the shapes there are. */
  shape(shape: Shape): string {
    return Match.valueTags(shape, {
      TextBox: (s) => this.text(s),
      Placeholder: (s) => this.text(s),
      Picture: (s) => this.picture(s),
      TableShape: (s) => this.table(s),
    });
  }
}

const slideXml = (slide: Slide, shapes: ShapeWriter): string =>
  XML_DECL +
  `<p:sld xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  `<p:cSld><p:spTree>` +
  `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
  slide.shapes.map((sp) => shapes.shape(sp)).join("") +
  `</p:spTree></p:cSld>` +
  `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
  `</p:sld>`;

const presentationXml = (slideCount: number, notes: boolean): string =>
  XML_DECL +
  `<p:presentation xmlns:p="${NS_P}" xmlns:r="${NS_REL_DOC}" xmlns:a="${NS_A}">` +
  `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst>` +
  (notes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rIdNotes"/></p:notesMasterIdLst>` : "") +
  `<p:sldIdLst>` +
  Array.from(
    { length: slideCount },
    (_, i) => `<p:sldId id="${256 + i}" r:id="rIdSlide${i + 1}"/>`,
  ).join("") +
  `</p:sldIdLst>` +
  `<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/>` +
  `</p:presentation>`;

const presentationRelsXml = (slideCount: number, notes: boolean): string =>
  XML_DECL +
  `<Relationships xmlns="${NS_PKG_REL}">` +
  `<Relationship Id="rIdMaster" Type="${REL_SLIDE_MASTER}" Target="slideMasters/slideMaster1.xml"/>` +
  (notes
    ? `<Relationship Id="rIdNotes" Type="${REL_NOTES_MASTER}" Target="notesMasters/notesMaster1.xml"/>`
    : "") +
  Array.from(
    { length: slideCount },
    (_, i) =>
      `<Relationship Id="rIdSlide${i + 1}" Type="${REL_SLIDE}" Target="slides/slide${i + 1}.xml"/>`,
  ).join("") +
  `</Relationships>`;

/** A part of the package: its path and content. */
type Part = readonly [path: string, xml: string];

/** A slide's parts: the slide, number `n` of `count`, and its notes if it has any. */
const slideParts = (
  slide: Slide,
  n: number,
  count: number,
  changes: Changes,
): ReadonlyArray<Part> => {
  const links = new PartRels(count, "");
  const xml = slideXml(slide, new ShapeWriter(links, changes));
  const noted = Option.map(slide.notes, () => n);
  return [
    [`ppt/slides/slide${n}.xml`, xml],
    [`ppt/slides/_rels/slide${n}.xml.rels`, slideRelsXml(noted, links.relationships)],
    ...Option.match(slide.notes, { onNone: () => [], onSome: (b) => notesParts(b, n, count) }),
  ];
};

/** The parts of slide `n`'s notes. */
const notesParts = (notes: ReadonlyArray<Block>, n: number, count: number): ReadonlyArray<Part> => {
  const links = new PartRels(count, "../slides/");
  const paras = notes.map((b) => blockToParas(b, 0, false, links)).join("") || "<a:p/>";
  return [
    [`ppt/notesSlides/notesSlide${n}.xml`, notesSlideXml(paras)],
    [`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, notesSlideRelsXml(n, links.relationships)],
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
  ];
};

/** Options for the PPTX writer. */
export interface PptxWriterOptions {
  readonly compressionLevel?: Option.Option<0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9>;
}

/** Create a PPTX Writer. */
export const makePptxWriter = (options: PptxWriterOptions = {}): Writer<PptxFeature> => {
  const level = settingOr(options.compressionLevel, 6);
  const write = (doc: Doc<PptxFeature>): Effect.Effect<Content, WriteError> => {
    const changes: Changes = {
      pictures: new PictureFiles(Option.getOrElse(doc.resources, () => ({}))),
      attributed: 0,
      tableRows: 0,
      captions: 0,
    };
    return Effect.try({
      try: () => {
        // Collect slides from any SlideShow blocks; wrap loose prose in a slide.
        const slides: Slide[] = [];
        const loose: Block[] = [];
        for (const b of doc.blocks) {
          if (Predicate.isTagged(b, "SlideShow")) slides.push(...b.slides);
          else loose.push(b);
        }
        if (Arr.isReadonlyArrayNonEmpty(loose))
          slides.push(new Slide({ shapes: [new TextBox({ content: loose })] }));
        if (Arr.isReadonlyArrayEmpty(slides)) slides.push(new Slide({ shapes: [] }));

        const count = slides.length;
        const noted = slides.flatMap((slide, i) => (Option.isSome(slide.notes) ? [i + 1] : []));
        const hasNotes = Arr.isReadonlyArrayNonEmpty(noted);
        const written = slides.flatMap((slide, i) => slideParts(slide, i + 1, count, changes));
        const pictures = changes.pictures.written;
        const files = {
          "[Content_Types].xml": contentTypesXml(count, noted, pictures),
          "_rels/.rels": rootRelsXml(),
          "ppt/presentation.xml": presentationXml(count, hasNotes),
          "ppt/_rels/presentation.xml.rels": presentationRelsXml(count, hasNotes),
          "ppt/slideMasters/slideMaster1.xml": slideMasterXml(),
          "ppt/slideMasters/_rels/slideMaster1.xml.rels": slideMasterRelsXml(),
          "ppt/slideLayouts/slideLayout1.xml": slideLayoutXml(),
          "ppt/slideLayouts/_rels/slideLayout1.xml.rels": slideLayoutRelsXml(),
          "ppt/theme/theme1.xml": themeXml(),
          ...propsParts(doc.meta),
          ...Object.fromEntries([
            ...(hasNotes ? notesMasterParts() : []),
            ...written,
            ...pictures.map(({ target, resource }) => [`ppt/${target}`, resource.bytes] as const),
          ]),
        };

        return bytes(zipParts(files, level));
      },
      catch: (cause) =>
        new WriteError({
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

/** The Context tag for the PPTX writer, so a program can depend on a PPTX writer and have one provided. */
export const PptxWriterTag = makeWriterTag<PptxFeature>("pptx");
/** A Layer providing the default PPTX writer for {@link PptxWriterTag}. */
export const PptxWriterLive = Layer.succeed(PptxWriterTag, makePptxWriter());
