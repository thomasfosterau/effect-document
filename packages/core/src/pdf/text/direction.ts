/**
 * Text that doesn't run left to right along the page: turned pages' tables,
 * the labels of an axis, vertical writing and text along a curve. Each run is
 * turned into a frame of its own, in which it does, so that layout analysis
 * has only one direction to know.
 */
import * as Array from "effect/Array";
import type { PageText, TextGlyph } from "./extract.ts";
import type { TextLines } from "./rules.ts";
import type { Script } from "./scripts.ts";

/** What a tagged file says of its text's look: that it is a script, or has lines. */
export interface TaggedLook extends TextLines {
  readonly script?: Script;
}

/** A glyph laid out for reading. */
export interface LaidGlyph extends TextGlyph {
  /** The glyph as the page shows it, when it was moved. */
  readonly from?: TextGlyph;
  /** What the file's tags say of its look. */
  readonly tagged?: TaggedLook;
}

/** A page's text, laid out for reading. */
export interface LaidPage extends PageText {
  readonly glyphs: ReadonlyArray<LaidGlyph>;
}

/** How far apart two directions may be and still be one, in degrees. */
const SAME = 1.5;
/** The sharpest turn between two letters of text along a curve, in degrees. */
const BEND = 45;

/** The angle between two directions, in degrees. */
const between = (left: number, right: number): number => {
  const turn = Math.abs(left - right) % 360;
  return turn > 180 ? 360 - turn : turn;
};

/**
 * The direction most of a page's text runs in, in whole degrees: along the
 * page on a tie. Artifacts don't count, unless the page has nothing else.
 */
const mainDirection = (page: PageText): number => {
  const visible = page.glyphs.filter((glyph) => glyph.text.trim() !== "");
  const content = visible.filter((glyph) => !glyph.artifact);
  const counts = new Map<number, number>();
  for (const glyph of Array.isReadonlyArrayEmpty(content) ? visible : content) {
    const angle = Math.round(glyph.angle);
    counts.set(angle, (counts.get(angle) ?? 0) + 1);
  }
  let main = 0;
  for (const [angle, count] of counts) if (count > (counts.get(main) ?? 0)) main = angle;
  return main;
};

const isPlain = (page: PageText): boolean => page.glyphs.every((glyph) => glyph.angle === 0);

/** A page without its rotated text. Vertical writing stays, as does what runs the way most of the page does. */
export const withoutRotatedText = (page: PageText): PageText => {
  if (isPlain(page)) return page;
  const main = mainDirection(page);
  return {
    ...page,
    glyphs: page.glyphs.filter(
      (glyph) => glyph.angle === 0 || glyph.vertical || between(glyph.angle, main) <= SAME,
    ),
  };
};

/** The last glyph placed: where it was on the page and where it is in its frame. */
interface Placed {
  readonly glyph: TextGlyph;
  readonly x: number;
  readonly y: number;
  readonly frame: number;
  /** Whether it was laid out after the letter before it, off a curve. */
  readonly unrolled: boolean;
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** A point of the page in the frame of text at `angle`, whose x axis is the text's baseline. */
const intoFrame = (across: number, up: number, angle: number): readonly [x: number, y: number] => {
  const cos = Math.cos(radians(angle));
  const sin = Math.sin(radians(angle));
  return [across * cos + up * sin, up * cos - across * sin];
};

/** The middle of a glyph, on the page. */
export const centreOf = (laid: LaidGlyph): readonly [x: number, y: number] => {
  const glyph = laid.from ?? laid;
  const along = glyph.width / 2;
  const above = glyph.size * 0.3;
  if (glyph.angle === 0) return [glyph.x + along, glyph.y + above];
  const [right, up] = intoFrame(along, above, -glyph.angle);
  return [glyph.x + right, glyph.y + up];
};

/** How far `glyph` starts from where the one before it ended. */
const distanceFrom = (last: TextGlyph, glyph: TextGlyph): number => {
  const angle = radians(last.angle);
  return Math.hypot(
    glyph.x - last.x - last.width * Math.cos(angle),
    glyph.y - last.y - last.width * Math.sin(angle),
  );
};

/** Where `glyph` goes after the one before it. */
const place = (last: Placed, glyph: TextGlyph): Placed => {
  const bend = between(glyph.angle, last.frame) > SAME || last.unrolled;
  if (bend && between(glyph.angle, last.glyph.angle) <= BEND) {
    const gap = distanceFrom(last.glyph, glyph);
    if (gap < glyph.size)
      return { ...last, glyph, x: last.x + last.glyph.width + gap, unrolled: true };
  }
  const frame = between(glyph.angle, last.frame) <= SAME ? last.frame : glyph.angle;
  const [along, above] = intoFrame(glyph.x, glyph.y, frame);
  return { glyph, x: along, y: above, frame, unrolled: false };
};

/**
 * A page whose glyphs are each placed in the frame of the text they belong to
 * (`angle` is that frame's), with `upright` for those that run the way most
 * of the page does. Rotated artifacts, such as watermarks, are left out.
 */
export const turned = (page: PageText): LaidPage => {
  const first = page.glyphs[0];
  if (first === undefined || isPlain(page)) return page;
  const main = mainDirection(page);
  const glyphs: LaidGlyph[] = [];
  // the first glyph has none before it: one too far off to matter stands in
  let last: Placed = {
    glyph: { ...first, x: Number.POSITIVE_INFINITY },
    x: 0,
    y: 0,
    frame: first.angle,
    unrolled: false,
  };
  for (const glyph of page.glyphs) {
    if (glyph.artifact && glyph.angle !== 0 && between(glyph.angle, main) > SAME) continue;
    last = place(last, glyph);
    glyphs.push({
      ...glyph,
      x: last.x,
      y: last.y,
      angle: last.frame,
      upright: between(last.frame, main) <= SAME,
      from: glyph,
    });
  }
  return { ...page, glyphs };
};
