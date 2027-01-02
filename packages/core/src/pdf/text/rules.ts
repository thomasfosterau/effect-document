/**
 * Lines drawn on a page, and the text they are under or through. A PDF has no
 * underlined text: it only has text, and a line or a thin box near it.
 */

import * as Array from "effect/Array";
import * as Order from "effect/Order";
import type { PageText, TextGlyph } from "./extract.ts";
import { apply, type Matrix } from "./matrix.ts";

/** A line that is drawn along the page, in the same space as its glyphs. */
export interface PageRule {
  readonly left: number;
  readonly right: number;
  /** Its middle. */
  readonly up: number;
  readonly thickness: number;
}

/** How a path is painted. */
export interface Paint {
  readonly isFilled: boolean;
  readonly isStroked: boolean;
}

/** The thickest a line is, in points: a taller box is a box. */
const MAX_THICKNESS = 6;
/** How many points a box has, if it goes back to its first. */
const BOX_POINTS = 5;
/** How many lines are read from a page: more are a drawing. */
const MAX_RULES = 5000;

type Point = readonly [across: number, up: number];

/** A part of a path: its corners, unless it has a curve. */
interface Subpath {
  readonly points: Array<Point>;
  isCurved: boolean;
}

/** What finds the lines among the paths that a page's content draws. */
export class RulePen {
  readonly rules: PageRule[] = [];
  private path: Subpath[] = [];

  move(point: Point, ctm: Matrix): void {
    this.path.push({ points: [apply(ctm, ...point)], isCurved: false });
  }

  line(point: Point, ctm: Matrix): void {
    const points = this.path.at(-1)?.points;
    // a box has no more corners than it can close with, and a drawing may have thousands
    if (points !== undefined && points.length <= BOX_POINTS) points.push(apply(ctm, ...point));
  }

  curve(): void {
    const last = this.path.at(-1);
    if (last !== undefined) last.isCurved = true;
  }

  box([left, bottom]: Point, width: number, height: number, ctm: Matrix): void {
    this.move([left, bottom], ctm);
    this.line([left + width, bottom], ctm);
    this.line([left + width, bottom + height], ctm);
    this.line([left, bottom + height], ctm);
  }

  /** Ends the path, which is painted with lines `lineWidth` thick, or not at all. */
  paint({ isFilled, isStroked }: Paint, lineWidth: number): void {
    const { path } = this;
    this.path = [];
    if (this.rules.length >= MAX_RULES) return;
    for (const { points, isCurved } of path) {
      const [first, second] = points;
      if (isCurved || first === undefined || second === undefined) continue;
      if (isStroked && points.length === 2) this.stroke(first, second, lineWidth);
      else if (isFilled) this.fill(points);
    }
  }

  private stroke(from: Point, to: Point, thickness: number): void {
    if (Math.abs(from[1] - to[1]) > 0.5 || thickness > MAX_THICKNESS) return;
    this.add(Math.min(from[0], to[0]), Math.max(from[0], to[0]), (from[1] + to[1]) / 2, thickness);
  }

  /** A box that is as thin as a line. */
  private fill(points: ReadonlyArray<Point>): void {
    if (points.length !== 4 && points.length !== BOX_POINTS) return;
    const across = points.map(([left]) => left);
    const heights = points.map(([, up]) => up);
    const [left, right] = [Math.min(...across), Math.max(...across)];
    const [bottom, top] = [Math.min(...heights), Math.max(...heights)];
    const isBox = points.every(
      ([side, height]) =>
        Math.min(side - left, right - side) < 0.1 && Math.min(height - bottom, top - height) < 0.1,
    );
    if (isBox && top - bottom <= MAX_THICKNESS)
      this.add(left, right, (bottom + top) / 2, top - bottom);
  }

  private add(left: number, right: number, up: number, thickness: number): void {
    if (right - left > thickness * 2) this.rules.push({ left, right, up, thickness });
  }
}

// ============================================================================
// Underlined and struck out text
// ============================================================================

/** The lines that text has: one drawn with it, or one that the file's tags say. */
export interface TextLines {
  readonly underline?: boolean;
  readonly strike?: boolean;
}

/** How far apart two lines may be and still be one, which a letter's tail breaks. */
const MAX_GAP = 3;

const byPlace = Order.combine(
  Order.mapInput(Order.Number, ({ up }: PageRule) => Math.round(up * 2)),
  Order.mapInput(Order.Number, ({ left }: PageRule) => left),
);

/** Lines with those that go on from each other as one. */
const joined = (rules: ReadonlyArray<PageRule>): ReadonlyArray<PageRule> => {
  const whole: PageRule[] = [];
  for (const rule of Array.sort(rules, byPlace)) {
    const last = whole.at(-1);
    if (
      last !== undefined &&
      Math.abs(last.up - rule.up) < 0.5 &&
      Math.abs(last.thickness - rule.thickness) < 0.5 &&
      rule.left - last.right < MAX_GAP
    )
      whole[whole.length - 1] = { ...last, right: Math.max(last.right, rule.right) };
    else whole.push(rule);
  }
  return whole;
};

/** Where a line is on the text beside it, in the size of the text, if it is a line of that text. */
const lineOn = (glyph: TextGlyph, rule: PageRule): keyof TextLines | "none" => {
  if (rule.thickness > glyph.size * 0.15) return "none";
  const above = (rule.up - glyph.y) / glyph.size;
  if (above > -0.35 && above < -0.01) return "underline";
  return above > 0.15 && above < 0.45 ? "strike" : "none";
};

const endOf = (glyph: TextGlyph): number => glyph.x + glyph.width;

const middleOf = (glyph: TextGlyph): number => glyph.x + glyph.width / 2;

const isInk = ({ text }: TextGlyph): boolean => text.trim() !== "";

/**
 * Whether a line is as long as the text it is on, which starts and ends where
 * the line does. The edge of a table's cell, or a line to write on, is longer.
 */
const fits = (glyphs: Array.NonEmptyReadonlyArray<TextGlyph>, rule: PageRule): boolean => {
  const ink = glyphs.filter(isInk);
  if (!Array.isReadonlyArrayNonEmpty(ink)) return false;
  const near = Math.max(...ink.map(({ size }) => size)) * 0.35;
  const start = ink[0].x;
  const isWhole = ink.every((glyph, index) => {
    const before = ink[index - 1];
    return before === undefined || glyph.x - endOf(before) < glyph.size * 2;
  });
  return (
    isWhole &&
    rule.left > glyphs[0].x - near &&
    rule.left < start + near &&
    rule.right > endOf(Array.lastNonEmpty(ink)) - near &&
    rule.right < endOf(Array.lastNonEmpty(glyphs)) + near
  );
};

/** A page whose text has the lines that are drawn under it and through it. */
export const withDrawnLines = (page: PageText): PageText => {
  if (Array.isReadonlyArrayEmpty(page.rules)) return page;
  const level = Array.sortWith(
    page.glyphs.filter(({ angle }) => angle === 0),
    (glyph) => glyph.y,
    Order.Number,
  );
  const largest = level.reduce((size, glyph) => Math.max(size, glyph.size), 0);
  const firstAbove = (height: number): number => {
    let low = 0;
    let high = level.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (level[middle]!.y < height) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const found = new Map<TextGlyph, TextLines>();
  for (const rule of joined(page.rules)) {
    const near = level
      .slice(firstAbove(rule.up - largest * 0.45), firstAbove(rule.up + largest * 0.35))
      .filter((glyph) => middleOf(glyph) > rule.left && middleOf(glyph) < rule.right);
    for (const kind of ["underline", "strike"] as const) {
      const glyphs = Array.sortWith(
        near.filter((glyph) => lineOn(glyph, rule) === kind),
        (glyph) => glyph.x,
        Order.Number,
      );
      if (Array.isReadonlyArrayNonEmpty(glyphs) && fits(glyphs, rule))
        glyphs.forEach((glyph) => found.set(glyph, { ...found.get(glyph), [kind]: true }));
    }
  }
  if (found.size === 0) return page;
  return {
    ...page,
    glyphs: page.glyphs.map((glyph) => {
      const lines = found.get(glyph);
      return lines === undefined ? glyph : { ...glyph, lines };
    }),
  };
};
