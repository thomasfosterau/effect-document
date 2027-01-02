/** Pictures among the text: where each goes, and what it is in the document. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import { Attributes, Image, type Inline, Link, Para, Span, str } from "../../schema/index.ts";
import { sizeAttributes } from "../../io/pictures.ts";
import type { PageImage, TextGlyph } from "./extract.ts";
import type { Anchor } from "./linkTargets.ts";

/** English Metric Units in a point. */
const EMU_PER_POINT = 12_700;

/** A picture of a page that is read. */
export interface Picture {
  /** The page's index in the document. */
  readonly page: number;
  /** `[x0, y0, x1, y1]`, what it covers of the page. */
  readonly rect: readonly [number, number, number, number];
  /** Its width and height in points, as it is drawn. */
  readonly size: readonly [number, number];
  /** Where its file is: an address in the document's media bag. */
  readonly url: string;
  /** What a link over it opens. */
  readonly link: Option.Option<string>;
  readonly mcid: PageImage["mcid"];
  /** The targets of links that begin at it, once they are found. */
  readonly anchors?: ReadonlyArray<Anchor>;
}

/** What an image covers of its page. */
export const rectOfImage = ({ matrix }: Pick<PageImage, "matrix">): Picture["rect"] => {
  const [ax, ay, bx, by, left, bottom] = matrix;
  return [
    left + Math.min(0, ax) + Math.min(0, bx),
    bottom + Math.min(0, ay) + Math.min(0, by),
    left + Math.max(0, ax) + Math.max(0, bx),
    bottom + Math.max(0, ay) + Math.max(0, by),
  ];
};

/** How large an image is drawn, in points. */
export const sizeOfImage = ({ matrix }: Pick<PageImage, "matrix">): Picture["size"] => [
  Math.hypot(matrix[0], matrix[1]),
  Math.hypot(matrix[2], matrix[3]),
];

/** The ids of the places that links lead to, before what is there. */
export const anchorSpans = (anchors: ReadonlyArray<Anchor> = []): ReadonlyArray<Inline> =>
  anchors
    .filter(({ isLinked }) => isLinked)
    .map(
      ({ id }) =>
        new Span({ attr: Option.some(Attributes.make({ id: Option.some(id) })), content: [] }),
    );

/** A picture with its alternate text, in its link if it has one, after the ids of its place. */
const pictureInlines = (picture: Picture, alt = ""): ReadonlyArray<Inline> => {
  const image = new Image({
    attr: Option.some(
      sizeAttributes([picture.size[0] * EMU_PER_POINT, picture.size[1] * EMU_PER_POINT]),
    ),
    alt: alt === "" ? [] : [str(alt)],
    target: { url: picture.url },
  });
  return [
    ...anchorSpans(picture.anchors),
    Option.match(picture.link, {
      onNone: () => image,
      onSome: (url) => new Link({ content: [image], target: { url } }),
    }),
  ];
};

/** Where something in a line starts or ends, and how high it is there. */
interface Edge {
  readonly page: number;
  readonly x: number;
  readonly bottom: number;
  readonly top: number;
  /** How far from it something else is that has a space before it. */
  readonly space: number;
}

/** Text or a picture within a paragraph. */
export interface Part {
  readonly inlines: ReadonlyArray<Inline>;
  readonly start: Edge;
  readonly end: Edge;
}

/** The start of a glyph, or its end, which is its width away. */
export const edgeOfGlyph = (
  page: number,
  glyph: Pick<TextGlyph, "x" | "y" | "size">,
  away: number,
): Edge => ({
  page,
  x: glyph.x + away,
  bottom: glyph.y,
  top: glyph.y + glyph.size * 0.7,
  space: glyph.size * 0.15,
});

/** A picture, with its alternate text, as a part of a paragraph. */
export const picturePart = (picture: Picture, alt?: string): Part => {
  const [left, bottom, right, top] = picture.rect;
  const edge = { page: picture.page, bottom, top, space: Number.POSITIVE_INFINITY };
  return {
    inlines: pictureInlines(picture, alt),
    start: { ...edge, x: left },
    end: { ...edge, x: right },
  };
};

/** The space between two pictures, in points, when there is one. */
const PICTURE_SPACE = 1.5;

/** Whether what starts at `start` goes on right where `end` is, without a space or a new line between. */
export const meets = (end: Edge, start: Edge): boolean => {
  const gap = start.x - end.x;
  const space = Math.min(end.space, start.space);
  return (
    end.page === start.page &&
    start.bottom <= end.top &&
    end.bottom <= start.top &&
    Math.abs(gap) < (Number.isFinite(space) ? space : PICTURE_SPACE)
  );
};

/** Top to bottom, and left to right. */
const byPlace: Order.Order<Picture> = Order.combineAll([
  Order.mapInput(Order.Number, ({ page }: Picture) => page),
  Order.mapInput(Order.flip(Order.Number), ({ rect }: Picture) => rect[3]),
  Order.mapInput(Order.Number, ({ rect }: Picture) => rect[0]),
]);

/** Whether a picture is beside another: its middle is no higher or lower than it. */
const isBeside = (first: Picture, { page, rect }: Picture): boolean => {
  const middle = (rect[1] + rect[3]) / 2;
  return first.page === page && middle >= first.rect[1] && middle <= first.rect[3];
};

/** Pictures as paragraphs, those beside each other in one. */
export const pictureBlocks = (pictures: ReadonlyArray<Picture>): ReadonlyArray<Para> => {
  const rows: Array<Array.NonEmptyArray<Picture>> = [];
  for (const picture of Array.sort(pictures, byPlace)) {
    const row = rows.at(-1);
    if (row !== undefined && isBeside(row[0], picture)) row.push(picture);
    else rows.push([picture]);
  }
  return rows.map(
    (row) =>
      new Para({
        content: Array.sortWith(row, ({ rect }) => rect[0], Order.Number).flatMap((picture) =>
          pictureInlines(picture),
        ),
      }),
  );
};

/** A line of text, as far as placing a picture needs it. */
interface PlacedLine {
  readonly page: number;
  readonly angle: number;
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly size: number;
}

/** The element of `items` that `measure` is least for. */
const least = <A>(items: ReadonlyArray<A>, measure: (item: A) => number): Option.Option<A> =>
  Array.isReadonlyArrayNonEmpty(items)
    ? Option.some(Array.min(items, Order.mapInput(Order.Number, measure)))
    : Option.none();

/**
 * Before which run of lines each picture goes, after the last for the number
 * of runs: a run is the lines of one paragraph, heading, list or code block,
 * which no picture parts. That is before the text right below it in its
 * column, or else after the text above it.
 */
export const placePictures = (
  runs: ReadonlyArray<ReadonlyArray<PlacedLine>>,
  pictures: ReadonlyArray<Picture>,
): ReadonlyMap<number, ReadonlyArray<Picture>> => {
  const lines = new Map<number, Array<{ readonly line: PlacedLine; readonly run: number }>>();
  runs.forEach((run, index) =>
    run.forEach((line) => {
      const own = lines.get(line.page);
      if (own === undefined) lines.set(line.page, [{ line, run: index }]);
      else own.push({ line, run: index });
    }),
  );
  const placeOf = ({ page, rect: [left, bottom, right, top] }: Picture): number => {
    const own = lines.get(page) ?? [];
    const column = own.filter(({ line }) => line.angle === 0 && line.x0 < right && line.x1 > left);
    const below = least(
      column.filter(({ line }) => line.y + line.size / 2 < bottom + line.size / 4),
      ({ line }) => -line.y,
    );
    if (Option.isSome(below)) {
      const { line, run } = below.value;
      return runs[run]?.[0] === line ? run : run + 1;
    }
    const above = least(
      column.filter(({ line }) => line.y > top),
      ({ line }) => line.y,
    );
    if (Option.isSome(above)) return above.value.run + 1;
    const last = own.at(-1);
    if (last !== undefined) return last.run + 1;
    const next = runs.findIndex((run) => run.some((line) => line.page > page));
    return next === -1 ? runs.length : next;
  };
  const placed = new Map<number, Array<Picture>>();
  for (const picture of pictures) {
    const place = placeOf(picture);
    const own = placed.get(place);
    if (own === undefined) placed.set(place, [picture]);
    else own.push(picture);
  }
  return placed;
};
