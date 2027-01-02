/**
 * Page furniture: the running headers, footers and page numbers of an untagged
 * PDF. They are told by what repeats: the same text at the same height of
 * several pages, whose numbers stay or go up with the page, and which a gap
 * parts from the text. A table's repeated head has no such gap, and a slide's
 * title is larger than the text. What the file itself marks as an artifact
 * needs no repeats.
 */
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import type { PageText, TextGlyph } from "./extract.ts";

/** The share of a page's height at its top, and at its bottom, where furniture is looked for. */
const MARGIN = 0.12;
/** How much further in the text is looked for that may be too close, as a share of the height. */
const NEAR = 0.05;
/** The smallest gap between furniture and the text, in the size of the text. */
const GAP = 1.8;
/** How much larger than the text a title is. */
const LARGE = 1.12;
/** How many pages have to show furniture, in a file that has as many. */
const REPEATS = 3;
/** The most texts side by side that are furniture: at the left, in the middle and at the right. */
const ABREAST = 3;

/** A page number on its own, and the number of pages that may be with it. */
const PAGE_NUMBER =
  /^[^\p{L}\p{N}]*(?:(?:page|pg|p|seite|s|página|pagina|pág|pag)\.?\s*)?(\d+)(?:\s*(?:\/|of|von|de|di|sur)\s*(\d+))?[^\p{L}\p{N}]*$/iu;

/** Text of one row with no wide gap in it. */
interface Segment {
  readonly text: string;
  readonly glyphs: ReadonlyArray<TextGlyph>;
}

/** The segments at one height. */
interface Row {
  readonly y: number;
  readonly segments: ReadonlyArray<Segment>;
}

/** The glyphs of one row as segments, from left to right. */
const segmentsOf = (glyphs: ReadonlyArray<TextGlyph>): ReadonlyArray<Segment> => {
  const segments: Array<{ text: string; readonly glyphs: Array<TextGlyph> }> = [];
  let end = Number.NEGATIVE_INFINITY;
  for (const glyph of Array.sortWith(glyphs, (shown) => shown.x, Order.Number)) {
    const gap = (glyph.x - end) / glyph.size;
    const last = segments.at(-1);
    if (last === undefined || gap > 1) segments.push({ text: glyph.text, glyphs: [glyph] });
    else {
      last.text += gap > 0.15 ? ` ${glyph.text}` : glyph.text;
      last.glyphs.push(glyph);
    }
    end = glyph.x + glyph.width;
  }
  return segments.map(({ text, glyphs: own }) => ({
    text: text.replaceAll(/\s+/gu, " ").trim(),
    glyphs: own,
  }));
};

/** The rows of `glyphs`, from the edge of the page inwards: down from its top, or up from its bottom. */
const rowsOf = (glyphs: ReadonlyArray<TextGlyph>, isTop: boolean): ReadonlyArray<Row> => {
  const rows: Array<Array<TextGlyph>> = [];
  for (const glyph of Array.sortWith(
    glyphs,
    (shown) => (isTop ? -shown.y : shown.y),
    Order.Number,
  )) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row !== undefined && first !== undefined && Math.abs(first.y - glyph.y) < first.size / 2)
      row.push(glyph);
    else rows.push([glyph]);
  }
  return rows.map((row) => ({ y: row[0]?.y ?? 0, segments: segmentsOf(row) }));
};

/** The numbers of a text that may be its page's, each in turn by how far it is from `page`. */
const numbered = (text: string, page: number): ReadonlyArray<string> =>
  globalThis.Array.from(text.matchAll(/\d{1,5}/g), (match) =>
    [
      text.slice(0, match.index),
      `\0${Number(match[0]) - page}\0`,
      text.slice(match.index + match[0].length),
    ].join(""),
  );

/** A page's rows by edge. */
interface Edge {
  readonly page: number;
  readonly isTop: boolean;
  readonly height: number;
  readonly rows: ReadonlyArray<Row>;
}

const edgesOf = ({ glyphs, height }: PageText, page: number): ReadonlyArray<Edge> => {
  const upright = glyphs.filter(
    (glyph) => glyph.angle === 0 && glyph.size > 0 && glyph.text.trim() !== "",
  );
  const reach = height * (MARGIN + NEAR);
  return [
    {
      page,
      isTop: true,
      height,
      rows: rowsOf(
        upright.filter((glyph) => glyph.y > height - reach),
        true,
      ),
    },
    {
      page,
      isTop: false,
      height,
      rows: rowsOf(
        upright.filter((glyph) => glyph.y < reach),
        false,
      ),
    },
  ];
};

/** Where a row is: what repeats there is furniture. */
const placeOf = ({ isTop }: Edge, row: Row): string => `${isTop}:${Math.round(row.y / 2)}:`;

/** The size most of the text is set in. */
const bodySize = (pages: ReadonlyArray<PageText>): number => {
  const counts = new Map<number, number>();
  for (const { glyphs } of pages)
    for (const glyph of glyphs) {
      const key = Math.round(glyph.size * 2) / 2;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), [0, 0])[0];
};

/** Whether the file marks its furniture as artifacts, rather than most of its text, as some do. */
const marksFurniture = (pages: ReadonlyArray<PageText>): boolean => {
  const glyphs = pages.flatMap((page) => page.glyphs.filter(({ text }) => text.trim() !== ""));
  return glyphs.filter(({ artifact }) => artifact).length * 2 < glyphs.length;
};

/** On how many pages each text is shown at each place, its numbers as they are or by the page. */
const countForms = (edges: ReadonlyArray<Edge>): ((form: string) => number) => {
  const shown = edges.flatMap((edge) =>
    edge.rows.flatMap((row) =>
      row.segments.flatMap(({ text }) =>
        [text, ...numbered(text, edge.page)].map(
          (form) => [placeOf(edge, row) + form, edge.page] as const,
        ),
      ),
    ),
  );
  const pages = new Map<string, Set<number>>();
  for (const [key, page] of shown) {
    const on = pages.get(key);
    if (on === undefined) pages.set(key, new Set([page]));
    else on.add(page);
  }
  return (key) => pages.get(key)?.size ?? 0;
};

/** What tells furniture from text in one file. */
interface Signs {
  /** How many pages the file has. */
  readonly pages: number;
  /** The size most of its text is set in. */
  readonly body: number;
  readonly byArtifact: boolean;
  readonly count: (form: string) => number;
}

/** Whether `text` is the number of its page: it says so, or the number goes up with the page. */
const isPageNumber = (
  text: string,
  { page }: Edge,
  pages: number,
  repeats: (form: string) => number,
): boolean => {
  const number = PAGE_NUMBER.exec(text);
  return (
    number !== null &&
    // `1 of 1` says what it is
    ((Number(number[1]) === page + 1 && Number(number[2]) === pages) ||
      numbered(text, page).some((form) => repeats(form) > 1))
  );
};

const isFurniture = (edge: Edge, row: Row, { text, glyphs }: Segment, signs: Signs): boolean => {
  if (row.segments.length > ABREAST || !/[\p{L}\p{N}]/u.test(text)) return false;
  if (signs.byArtifact && glyphs.every(({ artifact }) => artifact)) return true;
  const repeats = (form: string): number => signs.count(placeOf(edge, row) + form);
  if (isPageNumber(text, edge, signs.pages, repeats)) return true;
  if (glyphs.some((glyph) => glyph.size >= signs.body * LARGE)) return false;
  return signs.pages < REPEATS
    ? repeats(text) > 1
    : [text, ...numbered(text, edge.page)].some((form) => repeats(form) >= REPEATS);
};

/** The furniture at an edge: of its outermost rows, as far in as a gap parts them from the next one. */
const furnitureAt = (edge: Edge, signs: Signs): ReadonlyArray<Segment> => {
  const depth = (row: Row): number => (edge.isTop ? edge.height - row.y : row.y);
  const found = Array.takeWhile(
    edge.rows
      .filter((row) => depth(row) <= edge.height * MARGIN)
      .map((row) => row.segments.filter((segment) => isFurniture(edge, row, segment, signs))),
    Array.isReadonlyArrayNonEmpty,
  );
  const last = Array.findLastIndex(found, (_, index) => {
    const row = edge.rows[index];
    const next = edge.rows[index + 1];
    return row === undefined || next === undefined || Math.abs(row.y - next.y) >= signs.body * GAP;
  });
  return found.slice(0, Option.getOrElse(last, () => -1) + 1).flat();
};

/** What an {@link withoutFurniture} call leaves, and the texts it took out, each once. */
export interface Unfurnished {
  readonly pages: ReadonlyArray<PageText>;
  readonly texts: ReadonlyArray<string>;
}

/** The pages without their running headers, footers and page numbers. */
export const withoutFurniture = (pages: ReadonlyArray<PageText>): Unfurnished => {
  const edges = pages.flatMap(edgesOf);
  const signs: Signs = {
    pages: pages.length,
    body: bodySize(pages),
    byArtifact: marksFurniture(pages),
    count: countForms(edges),
  };
  const furniture = edges.flatMap((edge) => furnitureAt(edge, signs));
  if (Array.isReadonlyArrayEmpty(furniture)) return { pages, texts: [] };
  const removed = new Set(furniture.flatMap((segment) => segment.glyphs));
  return {
    pages: pages.map((page) => ({
      ...page,
      glyphs: page.glyphs.filter((glyph) => !removed.has(glyph)),
    })),
    texts: Array.dedupe(furniture.map(({ text }) => text)),
  };
};
