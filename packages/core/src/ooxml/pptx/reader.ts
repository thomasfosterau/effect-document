/**
 * The PPTX Reader: .pptx bytes -> a presentation document in the PPTX read profile.
 *
 * Walks `ppt/presentation.xml` for the ordered slide list, then each slide's
 * shape tree: every `<p:sp>` (including those inside `<p:grpSp>` groups, which
 * are flattened in document order) becomes a TextBox (or a Placeholder, if it
 * carries a `<p:ph>`), whose text body is read back into paragraphs/lists with
 * bold/italic/underline/strike runs. Paragraph `lvl` nests bullet lists, an
 * unbulleted paragraph at an open list's `marL` continues its last item, and
 * the paragraphs of title placeholders become level-1 headers. A slide whose
 * relationship or part is missing fails the read, as in XLSX.
 *
 * Bullets, margins and run marks a paragraph does not state are inherited
 * (`inheritance.ts`): from the shape's own list style, its layout and
 * master placeholders, the master's text styles and the presentation's
 * defaults. A slide's `layout` is its layout part's name, and its `section` the
 * one the presentation lists it in.
 *
 * Pictures and tables become shapes among the others, in document order.
 * Linked runs become links, a link on a whole shape covering the text in it.
 * A diagram is a text box listing its text (`diagrams.ts`).
 * Speaker notes are the text of the notes slide's body placeholder.
 */

import { sniffOpc } from "../shared/sniff.ts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import {
  type Block,
  type Content,
  contentToBytes,
  type Diagnostic,
  type Doc,
  document,
  Emph,
  Header,
  type Inline,
  LineBreak,
  Link,
  logDiagnostics,
  makeReaderTag,
  Para,
  ParseError,
  Placeholder,
  Plain,
  type Reader,
  type Shape,
  Slide,
  SlideShow,
  type SlideSize,
  str,
  Strikeout,
  Strong,
  TableShape,
  type Target,
  TextBox,
  trustAs,
  Underline,
  type Sniffer,
} from "../../index.ts";
import {
  OpcError,
  requiredXml,
  type OpcLimits,
  OpcReader,
  readPackageMeta,
  type Relationship,
  relsPartOf,
  type XmlElement,
  findChild,
  findChildren,
  getAttr,
  type ListEntry,
  ListStack,
  ooxmlParseError,
} from "../shared/index.ts";
import {
  buOf,
  EMPTY_LEVEL,
  type Fmt,
  Inheritance,
  type ResolvedLevel,
  type ResolvedLevels,
  type SlideStyles,
} from "./inheritance.ts";
import { EMU_PER_POINT, slideSizeOf } from "./frame.ts";
import { intAttr, isOff } from "./attributes.ts";
import { type Box, geometryOf, readBox, treeElements, type TreeElement } from "./boxes.ts";
import { readDiagram } from "./diagrams.ts";
import { LinkReader } from "./links.ts";
import { readSections } from "./sections.ts";
import { pictureExtras, readPicture } from "./pictures.ts";
import { readTable, tableSize } from "./tables.ts";
import { MediaReader } from "../shared/media.ts";
import { PptxRead, type PptxReadFeature, TITLE_PLACEHOLDER_TYPES } from "./profile.ts";
import { settingOr } from "../../io/settings.ts";
import { skippedContent } from "../../io/skipped.ts";

/** Options for the PPTX reader: zip resource limits. */
export interface PptxReaderOptions {
  /** Zip-bomb limits (entry count, entry size, total size); see `OpcLimits`. */
  readonly limits?: Option.Option<OpcLimits>;
}

/** The width in EMU of a deck's slides when it doesn't say: 10 inches. */
const DEFAULT_SLIDE_WIDTH = 9_144_000;

/** The size of a deck's slides, in points. */
const sizeOf = (presentation: XmlElement): Option.Option<SlideSize> => {
  const size = findChild(presentation, "sldSz");
  return Option.all([intAttr("cx", size), intAttr("cy", size)]).pipe(
    Option.filter((sides) => sides.every((side) => side > 0)),
    Option.map(([width, height]) => slideSizeOf(width, height)),
  );
};

/** Main-part content types this reader accepts. */
const MAIN_CONTENT_TYPES = [
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
  "application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
  "application/vnd.ms-powerpoint.template.macroEnabled.main+xml",
];

const wrap = (node: Inline, f: Fmt): Inline => {
  let x = node;
  if (f.i) x = new Emph({ content: [x] });
  if (f.b) x = new Strong({ content: [x] });
  if (f.u) x = new Underline({ content: [x] });
  if (f.strike) x = new Strikeout({ content: [x] });
  return x;
};

/** An `xsd:boolean` attribute: "true"/"1" or "false"/"0". */
const isTrue = (v: string): boolean => v === "1" || v === "true";

/** A run's marks: its own `a:rPr` attributes, then the level's (`base`) for any it does not set. */
const runFmt = (r: XmlElement, base: Fmt): Fmt => {
  const rPr = findChild(r, "rPr");
  if (rPr === undefined) return base;
  const b = getAttr(rPr, "b");
  const i = getAttr(rPr, "i");
  const u = getAttr(rPr, "u");
  const strike = getAttr(rPr, "strike");
  if (b === undefined && i === undefined && u === undefined && strike === undefined) return base;
  return {
    b: b === undefined ? base.b : isTrue(b),
    i: i === undefined ? base.i : isTrue(i),
    u: u === undefined ? base.u : u !== "none",
    strike: strike === undefined ? base.strike : strike !== "noStrike",
  };
};

/** The links a text body's runs may have: their own, or that of the shape around them. */
interface TextLinks {
  readonly links: LinkReader;
  readonly shape: Option.Option<Target>;
}

const sameTarget = (a: Target, b: Target): boolean =>
  a.url === b.url && Option.getOrElse(a.title, () => "") === Option.getOrElse(b.title, () => "");

/** Adds `node` to a paragraph; a link goes on through runs next to each other that link to the same place. */
const pushLinked = (out: Array<Inline>, node: Inline, link: Option.Option<Target>): void => {
  if (Option.isNone(link)) {
    out.push(node);
    return;
  }
  const last = out.at(-1);
  if (last !== undefined && Predicate.isTagged(last, "Link") && sameTarget(last.target, link.value))
    out[out.length - 1] = new Link({ content: [...last.content, node], target: last.target });
  else out.push(new Link({ content: [node], target: link.value }));
};

const paragraphInlines = (p: XmlElement, base: Fmt, { links, shape }: TextLinks): Inline[] => {
  const out: Inline[] = [];
  const linkOf = (run: XmlElement): Option.Option<Target> => {
    const rPr = findChild(run, "rPr");
    const click = rPr === undefined ? undefined : findChild(rPr, "hlinkClick");
    return click === undefined ? shape : links.target(click);
  };
  for (const child of p.children) {
    // Fields (slide numbers, dates) carry their current text like a run.
    if (child.name === "r" || child.name === "fld") {
      const t = findChild(child, "t");
      if (t !== undefined) pushLinked(out, wrap(str(t.text), runFmt(child, base)), linkOf(child));
    } else if (child.name === "br") {
      pushLinked(out, new LineBreak(), linkOf(child));
    }
  }
  return out;
};

const ZERO = () => 0;
const ONE = () => 1;

/** The paragraph's indent level, `a:pPr@lvl` (0-8). */
const paragraphLevel = (pPr?: XmlElement): number =>
  Math.min(Math.max(Option.getOrElse(intAttr("lvl", pPr), ZERO), 0), 8);

/** A paragraph that starts a list item. */
interface Item extends ListEntry {
  /** Whether the paragraph is no item after all. */
  readonly skip: boolean;
}

/** The list item a paragraph is, or `None` when it is not one. */
const itemOf = (
  level: ResolvedLevel,
  lvl: number,
  marL: Option.Option<number>,
  empty: boolean,
  pPr?: XmlElement,
): Option.Option<Item> => {
  const own = buOf(pPr);
  const bu = Option.isSome(own) ? own : level.bu;
  if (Option.isNone(bu) || bu.value.kind === "none") return Option.none();
  const ordered = bu.value.kind === "ordered";
  return Option.some({
    kind: ordered ? "ordered" : "bullet",
    level: lvl,
    key: "",
    // an ordered item that says where it restarts begins a new list;
    // a start inherited from a list style only starts the list
    restart: ordered && Option.isSome(own) && Option.isSome(own.value.startAt),
    start: ordered ? Option.getOrElse(bu.value.startAt, ONE) : 1,
    indent: marL,
    // an empty paragraph that only inherits its bullet shows none, so it is no item
    skip: Option.isNone(own) && empty,
  });
};

/**
 * A shape's paragraphs as blocks. `levels` is the shape's resolved list style
 * (see `inheritance.ts`): a paragraph's own bullet, margin and marks win, and
 * what it does not say comes from its level.
 */
const txBodyToBlocks = (
  txBody: XmlElement,
  asHeaders: boolean,
  levels: ResolvedLevels,
  links: TextLinks,
): Block[] => {
  const lists = new ListStack();
  findChildren(txBody, "p").forEach((p) => {
    const pPr = findChild(p, "pPr");
    const lvl = paragraphLevel(pPr);
    const level = levels[lvl] ?? EMPTY_LEVEL;
    const inlines = paragraphInlines(p, level.fmt, links);
    const own = intAttr("marL", pPr);
    const marL = Option.isSome(own) ? own : level.marL;
    const item = itemOf(level, lvl, marL, Arr.isReadonlyArrayEmpty(inlines), pPr);
    if (Option.isNone(item))
      // an unbulleted paragraph at an open list's margin continues its last item
      // (in a title placeholder, a paragraph outside the lists is a heading)
      lists.place(marL, (continued) => [
        asHeaders && !continued
          ? new Header({ level: 1, content: inlines })
          : new Para({ content: inlines }),
      ]);
    else if (!item.value.skip) lists.item(item.value, new Plain({ content: inlines }));
  });
  return lists.closeAll();
};

/** The place a shape or picture gives itself. */
const ownBox = (el: XmlElement): Option.Option<Box> => {
  const spPr = findChild(el, "spPr");
  return readBox(spPr === undefined ? undefined : findChild(spPr, "xfrm"));
};

/** The link of a whole shape. */
const shapeLink = (sp: XmlElement, links: LinkReader): Option.Option<Target> => {
  const nvSpPr = findChild(sp, "nvSpPr");
  const cNvPr = nvSpPr === undefined ? undefined : findChild(nvSpPr, "cNvPr");
  return links.target(cNvPr === undefined ? undefined : findChild(cNvPr, "hlinkClick"));
};

/** The `p:ph` of a shape or picture, when it is a placeholder. */
const placeholderOf = (el: XmlElement): Option.Option<XmlElement> => {
  const about = findChild(el, "nvSpPr") ?? findChild(el, "nvPicPr");
  const nvPr = about === undefined ? undefined : findChild(about, "nvPr");
  return Option.fromUndefinedOr(nvPr === undefined ? undefined : findChild(nvPr, "ph"));
};

/** A `p:ph`'s type, "obj" when it gives none (ST_PlaceholderType's default), and `idx`. */
const placeholderKey = (ph: XmlElement) => ({
  type: getAttr(ph, "type") ?? "obj",
  idx: intAttr("idx", ph),
});

/** Where a shape or picture is on the slide: its own place, or that of the placeholder it fills. */
const placeOf = ({ el, onSlide }: TreeElement, styles: SlideStyles): Shape["geometry"] =>
  Option.map(
    Option.orElse(ownBox(el), () =>
      Option.flatMap(placeholderOf(el), (ph) => {
        const { type, idx } = placeholderKey(ph);
        return styles.boxFor(type, idx);
      }),
    ),
    (box) => geometryOf(onSlide(box)),
  );

const shapeOf = (element: TreeElement, styles: SlideStyles, links: LinkReader): Shape => {
  const { el: sp } = element;
  const ph = Option.map(placeholderOf(sp), placeholderKey);
  const type = Option.map(ph, (key) => key.type);
  const idx = Option.flatMap(ph, (key) => key.idx);
  const txBody = findChild(sp, "txBody");
  const asHeaders = Option.exists(type, (t) => TITLE_PLACEHOLDER_TYPES.includes(t));
  const lstStyle = txBody === undefined ? undefined : findChild(txBody, "lstStyle");
  const content =
    txBody === undefined
      ? []
      : txBodyToBlocks(
          txBody,
          asHeaders,
          styles.levelsFor(type, idx, Option.fromUndefinedOr(lstStyle)),
          { links, shape: shapeLink(sp, links) },
        );
  const geometry = placeOf(element, styles);
  return Option.match(type, {
    onNone: () => new TextBox({ geometry, content }),
    onSome: (placeholderType) => new Placeholder({ geometry, placeholderType, idx, content }),
  });
};

/** What a `p:graphicFrame` holds. */
const graphicOf = (frame: XmlElement): Option.Option<XmlElement> => {
  const graphic = findChild(frame, "graphic");
  const data = graphic === undefined ? undefined : findChild(graphic, "graphicData");
  return Option.fromUndefinedOr(data?.children[0]);
};

/** Whether a `p:graphicFrame` holds a table, or a diagram, whose text is read. */
const isReadGraphic = (frame: XmlElement): boolean =>
  Option.exists(graphicOf(frame), ({ name }) => name === "tbl" || name === "relIds");

/** The kind of content a `p:graphicFrame` holds, when that is no table. */
const graphicKind = (frame: XmlElement): string =>
  Option.exists(graphicOf(frame), ({ name }) => name === "chart") ? "charts" : OBJECTS;
const OBJECTS = "diagrams and embedded objects";

/** A part's relationships, none when they can't be read. */
const relsOf = (pkg: OpcReader, part: string): ReadonlyArray<Relationship> =>
  Result.getOrElse(
    Result.try(() => pkg.rels(part)),
    () => [],
  );

/** Whether blocks are only the empty paragraph a text body can't do without. */
const isBlank = (blocks: ReadonlyArray<Block>): boolean =>
  blocks.every((b) => Predicate.isTagged(b, "Para") && Arr.isReadonlyArrayEmpty(b.content));

/** The shapes of one slide, and what it leaves out of them. */
class ShapeReader {
  /** What it leaves out: pictures without a file, diagrams without text. */
  readonly missing: Array<string> = [];
  /** How many diagrams are read as lists. */
  diagrams = 0;
  private readonly styles: SlideStyles;
  private readonly links: LinkReader;
  private readonly media: MediaReader;
  private readonly slideWidth: number;
  private readonly pkg: OpcReader;

  constructor(
    styles: SlideStyles,
    links: LinkReader,
    media: MediaReader,
    slideWidth: number,
    pkg: OpcReader,
  ) {
    this.pkg = pkg;
    this.styles = styles;
    this.links = links;
    this.media = media;
    this.slideWidth = slideWidth;
  }

  private table(tbl: XmlElement, { el, onSlide }: TreeElement): Shape {
    const table = readTable(tbl, this.slideWidth, (txBody) => {
      const lstStyle = Option.fromUndefinedOr(findChild(txBody, "lstStyle"));
      const levels = this.styles.levelsFor(Option.none(), Option.none(), lstStyle);
      const blocks = txBodyToBlocks(txBody, false, levels, {
        links: this.links,
        shape: Option.none(),
      });
      return isBlank(blocks) ? [] : blocks;
    });
    const [width, height] = tableSize(tbl);
    const geometry = Option.map(readBox(findChild(el, "xfrm")), (box) =>
      geometryOf(onSlide({ ...box, width, height })),
    );
    return new TableShape({ geometry, table });
  }

  /** A diagram, whose `dgm:relIds` is `ids`, as a text box listing its text. */
  private diagram(ids: XmlElement, { el, onSlide }: TreeElement): ReadonlyArray<Shape> {
    const data = this.links.relationship(getAttr(ids, "r:dm") ?? "");
    const read = Option.flatMap(data, ({ target }) => {
      const rels = relsOf(this.pkg, target);
      const links = this.links.of(rels);
      const text = Result.getOrElse(
        Result.try(() =>
          Option.flatMap(this.pkg.xml(target), (model) =>
            readDiagram(model, (t) =>
              txBodyToBlocks(t, false, [], { links, shape: Option.none() }),
            ),
          ),
        ),
        () => Option.none(),
      );
      if (Option.isSome(text)) {
        if (rels.some(({ type }) => type.endsWith("/image")))
          this.missing.push("diagrams' pictures");
        if (text.value.labelled) this.missing.push("text on diagrams' arrows");
        this.missing.push(...links.skipped);
      }
      return text;
    });
    if (Option.isNone(read)) {
      this.missing.push(OBJECTS);
      return [];
    }
    this.diagrams += 1;
    const geometry = Option.map(readBox(findChild(el, "xfrm")), (box) => geometryOf(onSlide(box)));
    return [new TextBox({ geometry, content: [read.value.list] })];
  }

  private graphic(element: TreeElement): ReadonlyArray<Shape> {
    return Option.match(graphicOf(element.el), {
      onNone: () => [],
      onSome: (held) =>
        held.name === "tbl"
          ? [this.table(held, element)]
          : held.name === "relIds"
            ? this.diagram(held, element)
            : [],
    });
  }

  /** An element of the shape tree as a shape, if it is read as one. */
  shape(element: TreeElement): ReadonlyArray<Shape> {
    const { el, grouped } = element;
    if (el.name === "sp") return [shapeOf(element, this.styles, this.links)];
    if (el.name === "graphicFrame") return this.graphic(element);
    if (el.name !== "pic") return [];
    const geometry = placeOf(element, this.styles);
    const picture = readPicture(el, this.links, this.media, geometry, grouped);
    if (Option.isNone(picture)) this.missing.push("pictures without a file");
    return Option.toArray(picture);
  }
}

/** The kind of content a shape-tree element is that the reader leaves out, if it is one. Connectors hold none. */
const skippedKind = (el: XmlElement): ReadonlyArray<string> =>
  el.name === "pic"
    ? pictureExtras(el)
    : el.name === "graphicFrame"
      ? isReadGraphic(el)
        ? []
        : [graphicKind(el)]
      : // content newer than the format, with a fallback for older readers
        el.name === "AlternateContent" || el.name === "contentPart"
        ? [OBJECTS]
        : [];

/** A notes slide's notes: the text of its body placeholder, which apps leave empty on slides without any. */
const notesBlocks = (notes: XmlElement, links: LinkReader): ReadonlyArray<Block> => {
  const cSld = findChild(notes, "cSld");
  const spTree = cSld === undefined ? undefined : findChild(cSld, "spTree");
  const blocks = (spTree === undefined ? [] : treeElements(spTree)).flatMap(({ el: sp }) => {
    const txBody = findChild(sp, "txBody");
    return Option.exists(placeholderOf(sp), (ph) => getAttr(ph, "type") === "body") &&
      txBody !== undefined
      ? txBodyToBlocks(txBody, false, [], { links, shape: shapeLink(sp, links) })
      : [];
  });
  return isBlank(blocks) ? [] : blocks;
};

/** What a slide's related parts hold. */
interface SlideParts {
  readonly links: LinkReader;
  readonly notes: Option.Option<ReadonlyArray<Block>>;
  /** The kinds of content left out. */
  readonly skipped: ReadonlyArray<string>;
}

/**
 * A slide's links and notes, and whether it has comments, which are left out.
 * A part that can't be read never fails the read: unreadable notes are
 * reported as left out.
 */
const slideParts = (
  pkg: OpcReader,
  slide: string,
  slides: ReadonlyMap<string, number>,
): SlideParts => {
  const rels = relsOf(pkg, slide);
  const skipped = rels.some((rel) => rel.type.endsWith("/comments")) ? ["comments"] : [];
  const notes: Array<Block> = [];
  for (const { target } of rels.filter((rel) => rel.type.endsWith("/notesSlide"))) {
    const links = new LinkReader(relsOf(pkg, target), slides);
    const read = Result.try(() =>
      Option.match(pkg.xml(target), {
        onNone: () => [],
        onSome: (root) => notesBlocks(root, links),
      }),
    );
    if (Result.isSuccess(read)) notes.push(...read.success);
    else skipped.push("speaker notes");
    skipped.push(...links.skipped);
  }
  return {
    links: new LinkReader(rels, slides),
    notes: Arr.isReadonlyArrayNonEmpty(notes) ? Option.some(notes) : Option.none(),
    skipped,
  };
};

/** The report of `count` diagrams read as lists. */
const diagramsRead = (count: number): ReadonlyArray<Diagnostic> =>
  count === 0
    ? []
    : [
        {
          format: "pptx",
          stage: "read",
          code: "pptx.diagramText",
          severity: "converted",
          path: [],
          detail: `${count} diagram(s) read as a list of their text`,
        },
      ];

/** Create a PPTX Reader. */
export const makePptxReader = (options: PptxReaderOptions = {}): Reader<PptxReadFeature> => {
  const read = (input: Content): Effect.Effect<Doc<PptxReadFeature>, ParseError> =>
    Effect.try({
      try: () => {
        const pkg = new OpcReader(contentToBytes(input), settingOr(options.limits, {}));
        const presPath = pkg.rootTarget("/officeDocument", "ppt/presentation.xml");
        pkg.expectMainPart(presPath, "pptx", MAIN_CONTENT_TYPES);
        const pres = requiredXml(pkg, presPath, "presentation");

        const rels = new Map<string, string>();
        for (const r of pkg.rels(presPath)) rels.set(r.id, r.target);

        const sldIdLst = findChild(pres, "sldIdLst");
        const slideEls = sldIdLst === undefined ? [] : findChildren(sldIdLst, "sldId");

        // inflate every slide and its relationships in one pass over the zip directory
        pkg.prefetch(
          slideEls.flatMap((sldId) => {
            const rid = getAttr(sldId, "r:id");
            const target = rid === undefined ? undefined : rels.get(rid);
            return target === undefined ? [] : [target, relsPartOf(target)];
          }),
        );
        const inheritance = new Inheritance(pkg, pres);
        const media = new MediaReader(pkg);
        const size = sizeOf(pres);
        const slideWidth = Option.match(size, {
          onNone: () => DEFAULT_SLIDE_WIDTH,
          onSome: ({ width }) => width * EMU_PER_POINT,
        });
        const places = new Map(
          slideEls.map((sldId, i) => [rels.get(getAttr(sldId, "r:id") ?? "") ?? "", i + 1]),
        );
        const sections = readSections(pres);
        const slides: Slide[] = [];
        const skipped: Array<string> = [];
        let diagrams = 0;
        for (const sldId of slideEls) {
          // use the relationship id (r:id), not the numeric slide id attribute
          const rid = getAttr(sldId, "r:id");
          const target = rid === undefined ? undefined : rels.get(rid);
          if (target === undefined)
            throw new OpcError("MissingPart", `cannot resolve slide relationship "${rid}"`);
          const slideRoot = requiredXml(pkg, target, "slide");
          const cSld = findChild(slideRoot, "cSld");
          const spTree = cSld === undefined ? undefined : findChild(cSld, "spTree");
          const styles = inheritance.forSlide(target);
          const elements = spTree === undefined ? [] : treeElements(spTree);
          const parts = slideParts(pkg, target, places);
          const reader = new ShapeReader(styles, parts.links, media, slideWidth, pkg);
          const shapes = elements.flatMap((element) => reader.shape(element));
          skipped.push(
            ...elements.flatMap(({ el }) => skippedKind(el)),
            ...parts.skipped,
            ...parts.links.skipped,
            ...reader.missing,
          );
          diagrams += reader.diagrams;
          slides.push(
            new Slide({
              shapes,
              layout: styles.layoutName,
              hidden: isOff("show", slideRoot) ? Option.some(true) : Option.none(),
              section: Option.fromUndefinedOr(sections.get(getAttr(sldId, "id") ?? "")),
              notes: parts.notes,
            }),
          );
        }

        const { meta, diagnostics } = readPackageMeta(pkg, "pptx");
        return {
          doc: trustAs<PptxReadFeature>(
            document([new SlideShow({ size, slides })], meta, media.resources),
          ),
          diagnostics: [
            ...inheritance.diagnostics,
            ...skippedContent("pptx", skipped),
            ...diagramsRead(diagrams),
            ...diagnostics,
          ],
        };
      },
      catch: (cause) => ooxmlParseError("pptx", cause),
    }).pipe(Effect.flatMap(({ doc, diagnostics }) => Effect.as(logDiagnostics(diagnostics), doc)));
  return { format: "pptx", profile: PptxRead, read, readStream: Option.none() };
};

/** The Context tag for the PPTX reader, so a program can depend on a PPTX reader and have one provided. */
export const PptxReaderTag = makeReaderTag<PptxReadFeature>("pptx");
/** A Layer providing the default PPTX reader for {@link PptxReaderTag}. */
export const PptxReaderLive = Layer.succeed(PptxReaderTag, makePptxReader());

/**
 * The PPTX sniffer, for `detect`: a zip whose main part (found as
 * the reader finds it) is declared a PresentationML main part, which is what
 * the reader requires.
 */
export const sniffPptx: Sniffer = (content) =>
  sniffOpc(content, {
    name: "PresentationML",
    fallback: "ppt/presentation.xml",
    contentTypes: MAIN_CONTENT_TYPES,
  });
