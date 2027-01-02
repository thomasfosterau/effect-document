/** The inlines of a paragraph as they are read, with the link and the bookmarks around them. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { Attributes, Image, type Inline, Link, Span, type Target } from "../schema/index.ts";

interface Bookmark {
  readonly name: string;
  /** Where its content starts among the inlines. */
  readonly start: number;
}

interface OpenLink {
  readonly target: Target;
  /** How many groups deep its text is. */
  readonly depth: number;
  /** Whether the text around it is underlined. */
  readonly underlined: boolean;
  start: number;
}

/** A picture that is not in the document, whose text is what stands for it. */
interface LinkedPicture {
  readonly url: string;
  readonly depth: number;
  readonly start: number;
}

/** Whether there is an image in `inlines`, or in a link or span there. */
const hasImage = (inlines: ReadonlyArray<Inline>): boolean =>
  inlines.some(
    (inline) =>
      Predicate.isTagged(inline, "Image") ||
      ((Predicate.isTagged(inline, "Link") || Predicate.isTagged(inline, "Span")) &&
        hasImage(inline.content)),
  );

/** How many bookmarks may be around one another, well below the nesting a document may have. */
const MAX_OPEN_BOOKMARKS = 32;

export class ParagraphInlines {
  private inlines: Array<Inline> = [];
  private link = Option.none<OpenLink>();
  private picture = Option.none<LinkedPicture>();
  private readonly bookmarks: Array<Bookmark> = [];

  get isEmpty(): boolean {
    return Array.isReadonlyArrayEmpty(this.inlines);
  }

  push(inline: Inline): void {
    this.inlines.push(inline);
  }

  /** Whether underlining here is the look of a link, and not of the text. */
  get isLinkLook(): boolean {
    return Option.exists(this.link, ({ underlined }) => !underlined);
  }

  /** What follows is the text of a link, until the group at `depth` ends; one in another is part of that. */
  startLink(target: Target, depth: number, underlined: boolean): void {
    if (Option.isNone(this.link))
      this.link = Option.some({ target, depth, underlined, start: this.inlines.length });
  }

  /** What follows, until the group at `depth` ends, stands for the picture at `url`. */
  startPicture(url: string, depth: number): void {
    if (Option.isNone(this.picture))
      this.picture = Option.some({ url, depth, start: this.inlines.length });
  }

  /** What stands for a linked picture has ended: it is the picture itself, or its alternate text. */
  private endPicture({ url, start }: LinkedPicture): void {
    this.picture = Option.none();
    const shown = this.inlines.splice(start);
    if (hasImage(shown)) for (const inline of shown) this.inlines.push(inline);
    else this.inlines.push(new Image({ alt: shown, target: { url, title: Option.none() } }));
  }

  /** The groups deeper than `depth` have ended, and with them a link or linked picture in one. */
  endGroups(depth: number): void {
    if (Option.isSome(this.picture) && this.picture.value.depth > depth)
      this.endPicture(this.picture.value);
    if (!Option.exists(this.link, (link) => link.depth > depth)) return;
    this.wrapLink();
    this.link = Option.none();
  }

  startBookmark(name: string): void {
    if (this.bookmarks.length < MAX_OPEN_BOOKMARKS)
      this.bookmarks.push({ name, start: this.inlines.length });
  }

  /** The bookmark `name` ends: its content becomes a span. One that overlaps another, or a link, is dropped. */
  endBookmark(name: string): void {
    const index = this.bookmarks.findLastIndex((bookmark) => bookmark.name === name);
    const bookmark = this.bookmarks[index];
    if (bookmark === undefined) return;
    this.bookmarks.splice(index);
    if (Option.exists(this.link, ({ start }) => start > bookmark.start)) return;
    const content = this.inlines.splice(bookmark.start);
    this.inlines.push(
      new Span({ attr: Option.some(Attributes.make({ id: Option.some(name) })), content }),
    );
  }

  /** The paragraph's inlines, which are then empty: its bookmarks end with it, and a link goes on in the next. */
  take(): ReadonlyArray<Inline> {
    if (Option.isSome(this.picture)) this.endPicture(this.picture.value);
    this.wrapLink();
    for (const { name } of this.bookmarks.toReversed()) this.endBookmark(name);
    const inlines = this.inlines;
    this.inlines = [];
    if (Option.isSome(this.link)) this.link.value.start = 0;
    return inlines;
  }

  private wrapLink(): void {
    if (Option.isNone(this.link)) return;
    const { start, target } = this.link.value;
    // a bookmark still open in the link would end outside it
    this.bookmarks.splice(
      0,
      this.bookmarks.length,
      ...this.bookmarks.filter((bookmark) => bookmark.start <= start),
    );
    const content = this.inlines.splice(start);
    if (Array.isReadonlyArrayNonEmpty(content)) this.inlines.push(new Link({ content, target }));
    this.link.value.start = this.inlines.length;
  }
}

/** A heading's content, and its id: a bookmark around the whole of it. */
export const headingParts = (content: ReadonlyArray<Inline>) => {
  const [first, ...others] = content;
  return first !== undefined &&
    Array.isReadonlyArrayEmpty(others) &&
    Predicate.isTagged(first, "Span")
    ? { attr: first.attr, content: first.content }
    : { content };
};
