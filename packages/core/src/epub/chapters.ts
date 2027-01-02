/** A document as the chapters of a book, and the headings its table of contents goes to. */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { Attributes, type Block, Div, Header, inlinesToText } from "../schema/index.ts";
import { allowed } from "./xhtml.ts";
import { headingId } from "./conventions.ts";

/** The lowest level of heading in the table of contents. */
const LOWEST = 3;

/** An entry of the table of contents. */
export interface Entry {
  readonly level: number;
  readonly text: string;
  readonly chapter: number;
  readonly id: string;
}

const idOf = ({ attr }: Header): Option.Option<string> =>
  Option.filter(
    Option.flatMap(attr, ({ id }) => id),
    (id) => id.trim() !== "",
  );

/** The level of the heading that a block starts with. */
const startsAt = (block: Block): number => {
  if (Predicate.isTagged(block, "Div"))
    return Option.match(Array.head(block.content), { onNone: () => Infinity, onSome: startsAt });
  return Predicate.isTagged(block, "Header") ? block.level : Infinity;
};

/** The blocks of each chapter: one starts at every heading of `level` or above. */
const chaptersOf = (
  blocks: ReadonlyArray<Block>,
  level: number,
): ReadonlyArray<ReadonlyArray<Block>> => {
  const starts = blocks.flatMap((block, index) =>
    index > 0 && startsAt(block) <= level ? [index] : [],
  );
  return [0, ...starts].map((start, index) => blocks.slice(start, starts[index]));
};

/** The headings of a document that are not in a quote, a list or the like. */
const headingsIn = (blocks: ReadonlyArray<Block>): ReadonlyArray<Header> =>
  blocks.flatMap((block): ReadonlyArray<Header> => {
    if (Predicate.isTagged(block, "Div")) return headingsIn(block.content);
    return Predicate.isTagged(block, "Header") ? [block] : [];
  });

/** Gives each heading that the contents go to an id, and lists them. */
class Outline {
  readonly entries: Array<Entry> = [];
  private readonly used: ReadonlySet<string>;
  private count = 0;

  constructor(blocks: ReadonlyArray<Block>) {
    this.used = new Set(headingsIn(blocks).flatMap((heading) => Option.toArray(idOf(heading))));
  }

  /** An id that no heading has. */
  private free(): string {
    this.count += 1;
    while (this.used.has(headingId(this.count))) this.count += 1;
    return headingId(this.count);
  }

  private heading(heading: Header, chapter: number): Header {
    const { level, attr, content } = heading;
    const text = allowed(inlinesToText(content)).replaceAll(/\s+/g, " ").trim();
    if (text === "" || level > LOWEST) return heading;
    const own = idOf(heading);
    const id = Option.getOrElse(own, () => this.free());
    this.entries.push({ level, text, chapter, id });
    if (Option.isSome(own)) return heading;
    const given = Option.getOrElse(attr, () => Attributes.make({}));
    return new Header({
      level,
      attr: Option.some(Attributes.make({ ...given, id: Option.some(id) })),
      content,
    });
  }

  blocks(blocks: ReadonlyArray<Block>, chapter: number): ReadonlyArray<Block> {
    return blocks.map((block) =>
      Match.value(block).pipe(
        Match.tag("Header", (heading): Block => this.heading(heading, chapter)),
        Match.tag(
          "Div",
          ({ attr, content }) => new Div({ attr, content: this.blocks(content, chapter) }),
        ),
        Match.orElse((other) => other),
      ),
    );
  }
}

/** The chapters of a document, and its table of contents. */
export const outlineOf = (blocks: ReadonlyArray<Block>, level: number) => {
  const outline = new Outline(blocks);
  const chapters = Array.map(chaptersOf(blocks, level), (chapter, index) =>
    outline.blocks(chapter, index),
  );
  return { chapters, entries: outline.entries };
};
