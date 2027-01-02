/**
 * Right-to-left text. A PDF places glyphs and says nothing of their order:
 * some producers show a Hebrew line from its left edge, last letter first,
 * others from its right. So a line's text is read from where its glyphs are,
 * by undoing the reordering the Unicode Bidirectional Algorithm does for
 * display, and is then mirrored, to run left to right as layout analysis has it.
 */
import * as Array from "effect/Array";
import * as Order from "effect/Order";
import type { LaidGlyph, LaidPage } from "./direction.ts";

/** The scripts written from right to left, in Unicode's blocks for them, and their presentation forms. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const DIGIT = /^[\d\u0660-\u0669\u06F0-\u06F9]/;
const MARK = /^\p{M}+$/u;
/** Ligatures and contextual shapes of Hebrew and Arabic letters, which stand for the letters themselves. */
const PRESENTATION_FORMS = /[\uFB1D-\uFDFC\uFE70-\uFEFC]/;
const BRACKETS = "()[]{}«»<>";

type Kind = "right" | "left" | "number" | "neutral";

const kindOf = (text: string): Kind => {
  if (DIGIT.test(text)) return "number";
  if (RIGHT_TO_LEFT.test(text)) return "right";
  return /\p{L}/u.test(text) ? "left" : "neutral";
};

/** A glyph with the marks set on it, where the line is being put in order. */
interface Cluster {
  readonly glyphs: ReadonlyArray<LaidGlyph>;
  readonly kind: Kind;
  readonly blank: boolean;
  readonly width: number;
  readonly x: number;
  readonly level: number;
}

const byPlace = Order.mapInput(Order.Number, (glyph: LaidGlyph) => glyph.x);

const isMark = (glyph: LaidGlyph): boolean => MARK.test(glyph.text);

/** The line's glyphs from left to right, each with the marks over it. */
const clustersOf = (line: ReadonlyArray<LaidGlyph>): Cluster[] => {
  const marks: LaidGlyph[] = [];
  const clusters: Array<Cluster & { readonly glyphs: LaidGlyph[] }> = [];
  for (const glyph of Array.sort(line, byPlace)) {
    if (isMark(glyph)) marks.push(glyph);
    else
      clusters.push({
        glyphs: [glyph],
        kind: kindOf(glyph.text),
        blank: glyph.text.trim() === "",
        width: glyph.width,
        x: glyph.x,
        level: 0,
      });
  }
  // both are in order, so one pass finds each mark the letter its centre is over
  let index = 0;
  for (const mark of marks) {
    const centre = mark.x + mark.width / 2;
    while ((clusters[index + 1]?.x ?? Number.POSITIVE_INFINITY) <= centre) index++;
    clusters[index]?.glyphs.push(mark);
  }
  return clusters;
};

const isLetter = (kind: Kind): boolean => kind === "left" || kind === "right";

/** Whether the neutral at `index` of `run` joins a number to what is before it: a separator, as in 1,024, or a Latin word. */
const joins = (run: ReadonlyArray<Cluster>, index: number, before: Kind): boolean =>
  run[index + 1]?.kind === "number" &&
  (before === "left" || (run[index - 1]?.kind === "number" && run[index]?.blank === false));

/** The embedding levels (UAX #9) of the numbers and neutral characters of `run`, by the letters on each side. */
const levelsBetween = (
  run: ReadonlyArray<Cluster>,
  before: Kind,
  after: Kind,
  rightToLeft: boolean,
): ReadonlyArray<number> => {
  if (before === "left" && after === "left") return run.map(() => (rightToLeft ? 2 : 0));
  // in a left-to-right line, only what is inside right-to-left text goes with it
  if (!rightToLeft && !(before === "right" && after === "right")) return run.map(() => 0);
  return run.map((cluster, index) =>
    cluster.kind === "number" || joins(run, index, before) ? 2 : 1,
  );
};

/** The clusters with the embedding level of each, in a line whose base direction is `rightToLeft` or not. */
const withLevels = (clusters: ReadonlyArray<Cluster>, rightToLeft: boolean): Cluster[] => {
  const out: Cluster[] = [];
  let before: Kind = "neutral";
  let run: Cluster[] = [];
  const finish = (after: Kind): void => {
    const levels = levelsBetween(run, before, after, rightToLeft);
    run.forEach((cluster, index) => out.push({ ...cluster, level: levels[index] ?? 0 }));
    run = [];
  };
  for (const cluster of clusters) {
    if (!isLetter(cluster.kind)) {
      run.push(cluster);
      continue;
    }
    finish(cluster.kind);
    before = cluster.kind;
    out.push({ ...cluster, level: before === "right" ? 1 : rightToLeft ? 2 : 0 });
  }
  finish("neutral");
  return out;
};

const smallest = (values: ReadonlyArray<number>): number =>
  values.reduce((least, value) => Math.min(least, value), Number.POSITIVE_INFINITY);

const largest = (values: ReadonlyArray<number>): number =>
  values.reduce((most, value) => Math.max(most, value), Number.NEGATIVE_INFINITY);

/** The left and right edges of some clusters. */
const spanOf = (clusters: ReadonlyArray<Cluster>): readonly [left: number, right: number] => [
  smallest(clusters.map((cluster) => cluster.x)),
  largest(clusters.map((cluster) => cluster.x + cluster.width)),
];

/** Reverse and mirror each run of clusters at `level` or deeper, within its own span. */
const reverseFrom = (clusters: ReadonlyArray<Cluster>, level: number): Cluster[] => {
  const out: Cluster[] = [];
  let index = 0;
  while (index < clusters.length) {
    const first = clusters[index]!;
    if (first.level < level) {
      out.push(first);
      index++;
      continue;
    }
    const run: Cluster[] = [];
    for (let next = clusters[index]; next !== undefined && next.level >= level;) {
      run.push(next);
      next = clusters[++index];
    }
    const [left, right] = spanOf(run);
    for (const cluster of run.toReversed())
      out.push({ ...cluster, x: left + right - cluster.x - cluster.width });
  }
  return out;
};

/** A glyph's text as the letters it stands for, with a bracket turned round if `swap`. */
const lettersOf = (text: string, swap: boolean): string => {
  const bracket = swap && text.length === 1 ? BRACKETS.indexOf(text) : -1;
  if (bracket >= 0) return BRACKETS.charAt(bracket % 2 === 0 ? bracket + 1 : bracket - 1);
  return PRESENTATION_FORMS.test(text) ? text.normalize("NFKC") : text;
};

/**
 * Whether the line's right-to-left brackets were mapped by their shape, so
 * that the one that opens is a `)`: a closing one then comes first.
 */
const hasMirroredBrackets = (clusters: ReadonlyArray<Cluster>): boolean => {
  const first = clusters.find(
    (cluster) => cluster.level === 1 && BRACKETS.includes(cluster.glyphs[0]?.text || " "),
  );
  return first !== undefined && BRACKETS.indexOf(first.glyphs[0]?.text ?? "") % 2 === 1;
};

/** A line's glyphs in the order they are read, mirrored for a page that runs from right to left. */
const readLine = (line: ReadonlyArray<LaidGlyph>, pageRuns: boolean): ReadonlyArray<LaidGlyph> => {
  const clusters = clustersOf(line);
  const count = (kind: Kind): number => clusters.filter((cluster) => cluster.kind === kind).length;
  const right = count("right");
  if (right === 0 && !pageRuns) return line;
  const left = count("left");
  const rightToLeft = right === left ? pageRuns : right > left;
  const logical = [2, 1].reduce(reverseFrom, withLevels(clusters, rightToLeft));
  const swap = hasMirroredBrackets(logical);
  const [start, end] = spanOf(clusters);
  const shift = pageRuns ? -start - end : 0;
  return logical.flatMap(({ glyphs, x: edge, width, level }) =>
    glyphs.map((glyph, index) => ({
      ...glyph,
      text: lettersOf(glyph.text, swap && level === 1),
      // a mark takes no room of its own
      x: edge + shift + (index === 0 ? 0 : width),
      width: index === 0 ? width : 0,
      from: glyph.from ?? glyph,
    })),
  );
};

/** Runs of glyphs shown one after another on one baseline. */
const baselines = (glyphs: ReadonlyArray<LaidGlyph>): ReadonlyArray<ReadonlyArray<LaidGlyph>> =>
  Array.isReadonlyArrayNonEmpty(glyphs)
    ? Array.groupWith(
        glyphs,
        (left, right) =>
          left.angle === right.angle &&
          Math.abs(left.y - right.y) <= Math.max(left.size, right.size) * 0.5,
      )
    : [];

/**
 * A page whose right-to-left text, if it has any, is in reading order and
 * runs from left to right.
 */
export const inReadingOrder = (page: LaidPage): LaidPage => {
  if (!page.glyphs.some((glyph) => RIGHT_TO_LEFT.test(glyph.text))) return page;
  const kinds = page.glyphs.map((glyph) => kindOf(glyph.text));
  const count = (kind: Kind): number => kinds.filter((other) => other === kind).length;
  const rightToLeft = count("right") > count("left");
  return {
    ...page,
    glyphs: baselines(page.glyphs).flatMap((line) => readLine(line, rightToLeft)),
  };
};
