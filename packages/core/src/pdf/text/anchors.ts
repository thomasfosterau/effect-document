/** Which text the links of a document lead to. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import type { PdfFile } from "../cos/file.ts";
import { isAnnotationMcid } from "./annotations.ts";
import type { PageText, TextGlyph } from "./extract.ts";
import { type Anchor, type LinkTarget, LinkTargets } from "./linkTargets.ts";
import type { Picture } from "./pictures.ts";

/** How many targets of one page are found. */
const MAX_TARGETS = 5000;

/**
 * How far from a target's left a glyph is, in points of height: text to the
 * right of it is most often its own, as a heading in the middle of the column
 * is, and text to the left is not, being of another column.
 */
const sideways = (distance: number): number => (distance < 0 ? -2 : 0.1) * distance;

const isContent = ({ text, artifact, mcid }: TextGlyph): boolean =>
  !artifact && text.trim() !== "" && !Option.exists(mcid, isAnnotationMcid);

/** Text or a picture that a target may begin at. */
interface Candidate {
  readonly item: TextGlyph | Picture;
  readonly left: number;
  /** The baseline of text. */
  readonly height: number;
}

/** From the top of the page to its bottom, and otherwise as the page shows them. */
const byHeight: Order.Order<Candidate> = Order.mapInput(
  Order.flip(Order.Number),
  ({ height }) => height,
);

/** How far below its top a picture counts as being, in points, as a line of text has its baseline. */
const PICTURE_DROP = 8;

/** How far apart the baselines of a line's parts may be, in the size of the text: the lines of a paragraph are further. */
const SAME_LINE = 0.8;

/** Whether a glyph goes on in the line of the one before it, if perhaps as a superscript or a subscript. */
const goesOn = (glyph: TextGlyph, before: TextGlyph): boolean =>
  glyph.x >= before.x &&
  Math.abs(glyph.y - before.y) < Math.max(glyph.size, before.size) * SAME_LINE;

/** A line that a target may begin in: its glyphs, and the baseline of the largest. */
interface TargetLine {
  readonly glyphs: Array.NonEmptyReadonlyArray<TextGlyph>;
  readonly height: number;
  readonly size: number;
}

const linesOf = (glyphs: ReadonlyArray<TextGlyph>): ReadonlyArray<TargetLine> => {
  const lines: Array<Array.NonEmptyArray<TextGlyph>> = [];
  for (const glyph of glyphs) {
    const line = lines.at(-1);
    if (line !== undefined && goesOn(glyph, Array.lastNonEmpty(line))) line.push(glyph);
    else lines.push([glyph]);
  }
  return lines.map((line) => {
    const { y: height, size } = line.reduce((found, glyph) =>
      glyph.size > found.size ? glyph : found,
    );
    return { glyphs: line, height, size };
  });
};

/** Whether a picture stands in a line, beside its text. */
const standsIn =
  ({ rect: [left, bottom, right] }: Picture) =>
  ({ glyphs, height, size }: TargetLine): boolean =>
    Math.abs(bottom - height) < size * SAME_LINE &&
    left < Array.lastNonEmpty(glyphs).x + size * 3 &&
    right > glyphs[0].x - size * 2;

/** What a page shows, each part as high as its line, so that the first is the nearest to a place at its start. */
const candidatesOf = (
  glyphs: ReadonlyArray<TextGlyph>,
  pictures: ReadonlyArray<Picture>,
): ReadonlyArray<Candidate> => {
  const lines = linesOf(glyphs.filter(isContent));
  return [
    ...lines.flatMap((line) =>
      line.glyphs.map((glyph) => ({ item: glyph, left: glyph.x, height: line.height })),
    ),
    ...pictures.map((picture) => {
      const [left, bottom, , top] = picture.rect;
      const height = Option.match(Array.findFirst(lines, standsIn(picture)), {
        onNone: () => Math.max(bottom, top - PICTURE_DROP),
        onSome: (line) => line.height,
      });
      return { item: picture, left, height };
    }),
  ];
};

/**
 * What finds the start of a target: the text or the picture nearest to it of
 * those below its top. A place is given to the left and above what it means,
 * and often to the left of the whole column.
 */
const finderOf = (
  candidates: ReadonlyArray<Candidate>,
): ((at: LinkTarget["at"]) => Option.Option<Candidate["item"]>) => {
  const sorted = Array.sort(candidates, byHeight);
  return ([left, top]) => {
    // the first that is not above the target, give or take a point
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.height > top + 1) low = middle + 1;
      else high = middle;
    }
    let nearest = Option.none<Candidate["item"]>();
    let least = Number.POSITIVE_INFINITY;
    for (let at = low; at < sorted.length; at++) {
      const candidate = sorted[at]!;
      const below = top - candidate.height;
      if (below >= least) break;
      const distance = below + sideways(candidate.left - left);
      if (distance < least) [nearest, least] = [Option.some(candidate.item), distance];
    }
    return nearest;
  };
};

/** The targets of links on each page, and then the other places the file has names for. */
const targetsByPage = (
  file: PdfFile,
  pages: ReadonlyArray<PageText>,
): ReadonlyMap<number, ReadonlyArray<readonly [target: LinkTarget, isLinked: boolean]>> => {
  const linked = new Map(
    pages.flatMap(({ links }) =>
      links.flatMap(({ target }) =>
        Option.toArray(Option.map(target, (found) => [found.id, found] as const)),
      ),
    ),
  );
  const named = new LinkTargets(file).named().filter(({ id }) => !linked.has(id));
  const onPage = new Map<number, Array<readonly [LinkTarget, boolean]>>();
  for (const target of [...linked.values(), ...named]) {
    const entry = [target, linked.has(target.id)] as const;
    const own = onPage.get(target.page);
    if (own === undefined) onPage.set(target.page, [entry]);
    else if (own.length < MAX_TARGETS) own.push(entry);
  }
  return onPage;
};

/** What a document shows: the text of its pages, and its pictures. */
interface Shown {
  readonly pages: ReadonlyArray<PageText>;
  readonly pictures: ReadonlyArray<Picture>;
}

/** The pages and the pictures, those that links lead to, or that the file has names for, marked. */
export const withAnchors = (file: PdfFile, { pages, pictures }: Shown): Shown => {
  const anchors = new Map<Candidate["item"], Array<Anchor>>();
  targetsByPage(file, pages).forEach((targets, index) => {
    const find = finderOf(
      candidatesOf(
        pages[index]?.glyphs ?? [],
        pictures.filter(({ page }) => page === index),
      ),
    );
    for (const [{ id, at }, isLinked] of targets)
      Option.map(find(at), (item) => {
        const own = anchors.get(item);
        if (own === undefined) anchors.set(item, [{ id, isLinked }]);
        else own.push({ id, isLinked });
      });
  });
  if (anchors.size === 0) return { pages, pictures };
  const marked = <A extends Candidate["item"]>(item: A): A => {
    const own = anchors.get(item);
    return own === undefined ? item : { ...item, anchors: own };
  };
  return {
    pages: pages.map((page) =>
      page.glyphs.some((glyph) => anchors.has(glyph))
        ? { ...page, glyphs: page.glyphs.map(marked) }
        : page,
    ),
    pictures: pictures.map(marked),
  };
};
