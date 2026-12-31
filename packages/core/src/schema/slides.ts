/**
 * Slides from prose: a document's headings become slide titles, and what
 * follows each its slide, by the rules of Pandoc's slide writers.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Block,
  Header,
  type Inline,
  Para,
  Picture,
  Placeholder,
  type Shape,
  Slide,
  SlideShow,
  type SlideSize,
  Str,
  TableShape,
  TextBox,
} from "./ast.ts";
import { Document, inlinesToText, type Meta } from "./document.ts";

/** How {@link toSlides} makes a deck. */
export interface ToSlidesOptions {
  /**
   * The heading level that starts a slide. Without one it is the highest level
   * whose heading is followed by something other than a heading.
   */
  readonly level?: Option.Option<number>;
  /**
   * Whether the title, subtitle, author and date in the document's metadata
   * make a first slide; they do unless this is false. Paragraphs the document
   * opens with that only repeat them are left out.
   */
  readonly titleSlide?: Option.Option<boolean>;
  /** The size of the slides; that of the first deck in the document, if it has one, without it. */
  readonly size?: Option.Option<SlideSize>;
}

/** The highest heading level with content of its own, or 1. */
const slideLevel = (blocks: ReadonlyArray<Block>): number =>
  blocks.reduce((level, block, index) => {
    const next = blocks[index + 1];
    return Predicate.isTagged(block, "Header") &&
      next !== undefined &&
      !Predicate.isTagged(next, "Header")
      ? Math.min(level, block.level)
      : level;
  }, Number.POSITIVE_INFINITY);

const placeholder = (placeholderType: string, content: ReadonlyArray<Block>, idx?: number) =>
  new Placeholder({ placeholderType, idx: Option.fromUndefinedOr(idx), content });

const titleOf = (type: string, content: ReadonlyArray<Inline>): Placeholder =>
  placeholder(type, [new Header({ level: 1, content })]);

/** The picture a paragraph is, when it holds nothing else. */
const pictureOf = (block: Block): Option.Option<Picture> => {
  if (!Predicate.isTagged(block, "Para") && !Predicate.isTagged(block, "Plain"))
    return Option.none();
  const [image, ...others] = block.content.filter(
    (inline) => !Predicate.isTagged(inline, "Space") && !Predicate.isTagged(inline, "SoftBreak"),
  );
  if (
    image === undefined ||
    !Predicate.isTagged(image, "Image") ||
    Array.isReadonlyArrayNonEmpty(others)
  )
    return Option.none();
  return Option.some(
    new Picture({
      attr: image.attr,
      src: image.target.url,
      alt: Option.liftPredicate(inlinesToText(image.alt), (alt) => alt !== ""),
    }),
  );
};

/** The shapes a block is by itself: a table, a picture, or a figure of one picture and its caption. */
const ownShapes = (block: Block): Option.Option<ReadonlyArray<Shape>> => {
  if (Predicate.isTagged(block, "Table")) return Option.some([new TableShape({ table: block })]);
  if (!Predicate.isTagged(block, "Figure")) return Option.map(pictureOf(block), Array.of);
  const [only, ...others] = block.content;
  return only === undefined || Array.isReadonlyArrayNonEmpty(others)
    ? Option.none()
    : Option.map(pictureOf(only), (picture) => [
        picture,
        ...(Array.isReadonlyArrayEmpty(block.caption)
          ? []
          : [new TextBox({ content: block.caption })]),
      ]);
};

/** Whether a block holds speaker notes, as Pandoc marks them: a `Div` of class `notes`. */
const isNotes = (block: Block): block is Extract<Block, { readonly _tag: "Div" }> =>
  Predicate.isTagged(block, "Div") &&
  Option.exists(block.attr, ({ classes }) =>
    Option.exists(classes, (names) => names.includes("notes")),
  );

/** One slide, as its blocks are met. */
class Draft {
  private readonly shapes: Array<Shape>;
  private readonly notes: Array<Block> = [];
  private text: Array<Block> = [];
  private hasBody = false;

  constructor(title: ReadonlyArray<Shape>) {
    this.shapes = [...title];
  }

  /** Whether nothing has been added to it. */
  get isEmpty(): boolean {
    return this.shapes.length + this.notes.length + this.text.length === 0;
  }

  add(block: Block): void {
    if (isNotes(block)) {
      this.notes.push(...block.content);
      return;
    }
    const own = ownShapes(block);
    if (Option.isNone(own)) {
      this.text.push(block);
      return;
    }
    this.endText();
    this.shapes.push(...own.value);
  }

  /** The text so far as a shape: the slide's body the first time, and a text box after that. */
  private endText(): void {
    if (Array.isReadonlyArrayEmpty(this.text)) return;
    this.shapes.push(
      this.hasBody ? new TextBox({ content: this.text }) : placeholder("body", this.text, 1),
    );
    this.hasBody = true;
    this.text = [];
  }

  finish(): Slide {
    this.endText();
    return new Slide({
      shapes: this.shapes,
      notes: Option.liftPredicate(this.notes, Array.isReadonlyArrayNonEmpty),
    });
  }
}

/** The texts the metadata has under `key`, if it has any. */
const textsOf = (meta: Meta, key: string): ReadonlyArray<string> =>
  Array.ensure(meta[key]).filter(
    (text): text is string => Predicate.isString(text) && text.trim() !== "",
  );

/** What a document's metadata puts on a title slide, if it has a title. */
interface TitleText {
  readonly title: string;
  /** The subtitle, authors and date, a line each. */
  readonly under: ReadonlyArray<string>;
  /** Each text by itself. */
  readonly parts: ReadonlySet<string>;
}

const titleTextOf = (meta: Meta): Option.Option<TitleText> =>
  Option.map(Array.head(textsOf(meta, "title")), (title) => {
    const [subtitles, authors, dates] = [
      textsOf(meta, "subtitle"),
      textsOf(meta, "author"),
      textsOf(meta, "date"),
    ];
    return {
      title,
      under: [...subtitles, authors.join(", "), ...dates].filter((text) => text !== ""),
      parts: new Set(
        [
          title,
          ...subtitles,
          ...authors,
          ...authors.flatMap((author) => author.split(";")),
          ...dates,
        ].map((text) => text.trim()),
      ),
    };
  });

const titleSlide = ({ title, under }: TitleText): Slide =>
  new Slide({
    shapes: [
      titleOf("ctrTitle", [new Str({ text: title })]),
      ...(Array.isReadonlyArrayEmpty(under)
        ? []
        : [
            placeholder(
              "subTitle",
              under.map((text) => new Para({ content: [new Str({ text })] })),
              1,
            ),
          ]),
    ],
  });

/** The blocks after a title page's own lines, which a Word document has in its text as well as its metadata. */
const withoutTitle = (blocks: ReadonlyArray<Block>, { parts }: TitleText): ReadonlyArray<Block> =>
  Array.dropWhile(
    blocks,
    (block) =>
      (Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain")) &&
      parts.has(inlinesToText(block.content).trim()),
  );

/**
 * A document as a deck: each heading of the slide level starts a slide and is
 * its title, a heading above that level makes a slide of its own, and a
 * horizontal rule starts a slide without a title. A table, a picture alone in
 * its paragraph and a figure of one picture become shapes, other text the
 * slide's body, and a `Div` of class `notes` its speaker notes. A deck already
 * in the document keeps its slides.
 */
export const toSlides = (document: Document, options: ToSlidesOptions = {}): Document => {
  const { meta, resources, font } = document;
  const title = Option.filter(titleTextOf(meta), () =>
    Option.getOrElse(options.titleSlide ?? Option.none(), () => true),
  );
  const blocks = Option.match(title, {
    onNone: () => document.blocks,
    onSome: (text) => withoutTitle(document.blocks, text),
  });
  const level = Option.getOrElse(options.level ?? Option.none(), () => slideLevel(blocks));
  const slides: Array<Slide> = Option.toArray(Option.map(title, titleSlide));
  let draft = new Draft([]);
  const start = (shapes: ReadonlyArray<Shape>): void => {
    if (!draft.isEmpty) slides.push(draft.finish());
    draft = new Draft(shapes);
  };
  for (const block of blocks) {
    if (Predicate.isTagged(block, "HorizontalRule")) start([]);
    else if (Predicate.isTagged(block, "SlideShow")) {
      start([]);
      slides.push(...block.slides);
    } else if (Predicate.isTagged(block, "Header") && block.level <= level)
      start([titleOf("title", block.content)]);
    else draft.add(block);
  }
  start([]);
  const size = Option.orElse(options.size ?? Option.none(), () =>
    Array.head(
      blocks.flatMap((block) =>
        Predicate.isTagged(block, "SlideShow") ? Option.toArray(block.size) : [],
      ),
    ),
  );
  return new Document({ meta, blocks: [new SlideShow({ size, slides })], resources, font });
};
