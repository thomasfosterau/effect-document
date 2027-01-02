/** The size of a deck's slides, and where the writer puts text on them. */

import * as Option from "effect/Option";
import { SlideSize } from "../../schema/index.ts";

/** The share of a slide's width its text has, the rest being margins. */
export const TEXT_SHARE = 0.9;

export const EMU_PER_POINT = 12_700;

/** PowerPoint's own size for a new deck, 16:9, in EMU. */
const WIDESCREEN = [12_192_000, 6_858_000] as const;
/** The shortest and longest side a slide may have, in EMU (`ST_SlideSizeCoordinate`). */
const SHORTEST = 914_400;
const LONGEST = 51_206_400;

/** A slide's size in EMU, and the lengths its text is laid out with, which grow with the slide. */
export interface Frame {
  readonly width: number;
  readonly height: number;
  /** The space above the first shape. */
  readonly top: number;
  /** The space to the left of the text. */
  readonly left: number;
  readonly textWidth: number;
  /** The height given to a text shape, and to a table's row. */
  readonly textHeight: number;
  readonly rowHeight: number;
  /** The space after a shape. */
  readonly gap: number;
  /** The hanging indent of a list paragraph: three eighths of an inch, on a slide 7.5 inches high. */
  readonly hanging: number;
  /** The size of text, in hundredths of a point: 18 points on a slide 7.5 inches high. */
  readonly fontSize: number;
  /** The size of a title: 32 points on a slide 7.5 inches high. */
  readonly titleSize: number;
  /** The height of a title's place: two lines of it. */
  readonly titleHeight: number;
}

/** A size in EMU within what a slide may have, keeping its proportions where they allow it. */
const allowed = (width: number, height: number): readonly [number, number] => {
  const scale =
    Math.max(1, SHORTEST / Math.min(width, height)) *
    Math.min(1, LONGEST / Math.max(width, height));
  const side = (length: number) =>
    Math.min(LONGEST, Math.max(SHORTEST, Math.round(length * scale)));
  return [side(width), side(height)];
};

/** The frame of slides of a size in points, or of PowerPoint's usual size without one. */
export const frameOf = (size: Option.Option<SlideSize>): Frame => {
  const [width, height] = Option.match(
    Option.filter(size, (slideSize) => slideSize.width > 0 && slideSize.height > 0),
    {
      onNone: () => WIDESCREEN,
      onSome: (slideSize) =>
        allowed(slideSize.width * EMU_PER_POINT, slideSize.height * EMU_PER_POINT),
    },
  );
  // the lengths are those of a slide of 10 by 7.5 inches
  const scale = Math.min(width / 9_144_000, height / 6_858_000);
  const scaled = (length: number) => Math.round(length * scale);
  const textWidth = Math.round(width * TEXT_SHARE);
  return {
    width,
    height,
    top: scaled(457_200),
    left: Math.round((width - textWidth) / 2),
    textWidth,
    textHeight: scaled(1_000_000),
    rowHeight: scaled(370_840),
    gap: scaled(100_000),
    hanging: scaled(342_900),
    fontSize: Math.max(100, scaled(18) * 100),
    titleSize: Math.max(100, scaled(32) * 100),
    titleHeight: scaled(1_143_000),
  };
};

/** Whether a deck's size is the frame's, to the EMU. */
export const isFrameSize = (size: SlideSize, { width, height }: Frame): boolean =>
  Math.round(size.width * EMU_PER_POINT) === width &&
  Math.round(size.height * EMU_PER_POINT) === height;

/** A slide's size in points, from EMU. */
export const slideSizeOf = (width: number, height: number): SlideSize =>
  new SlideSize({ width: width / EMU_PER_POINT, height: height / EMU_PER_POINT });
