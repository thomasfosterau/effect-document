/**
 * The heights of shapes that have no place of their own, so that they fit the
 * slide one below another, and the scale at which text fits its box. Text is
 * measured by its length, as the writer has no fonts.
 */

import * as Arr from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { type Block, blocksToText, type Shape, tableGrid } from "../../index.ts";
import { drawnSize, type PictureFiles } from "../shared/media.ts";
import { EMU_PER_POINT, type Frame } from "./frame.ts";
import { TITLE_PLACEHOLDER_TYPES } from "./profile.ts";

/** A text box's margins, those of both sides together, in EMU. */
const INSET_X = 182_880;
const INSET_Y = 91_440;
/** The usual width of a character and height of a line, for text one unit high. */
const CHARACTER = 0.52;
const LINE = 1.2;

/** The height of text in a box `width` wide, in EMU, its size being in hundredths of a point. */
const textHeight = (content: ReadonlyArray<Block>, width: number, fontSize: number): number => {
  const size = (fontSize / 100) * EMU_PER_POINT;
  const perLine = Math.max(1, Math.floor((width - INSET_X) / (size * CHARACTER)));
  const lines = blocksToText(content)
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.ceil(lines * size * LINE + INSET_Y);
};

/** The scales tried for text that is too long for its box, in hundredths; PowerPoint goes no lower than a quarter. */
const SCALES = [90, 80, 70, 60, 50, 40, 30, 25];

/** An `a:bodyPr`, which makes text smaller when there is too much of it for a box of this size. */
export const bodyProperties = (
  content: ReadonlyArray<Block>,
  { width, height }: { readonly width: number; readonly height: number },
  fontSize: number,
): string => {
  if (textHeight(content, width, fontSize) <= height) return "<a:bodyPr/>";
  const scale = Option.getOrElse(
    Arr.findFirst(SCALES, (s) => textHeight(content, width, (fontSize * s) / 100) <= height),
    () => 25,
  );
  return `<a:bodyPr><a:normAutofit fontScale="${scale * 1000}"/></a:bodyPr>`;
};

/** Whether a shape is a slide's title. */
export const isTitle = (shape: Shape): boolean =>
  Predicate.isTagged(shape, "Placeholder") &&
  TITLE_PLACEHOLDER_TYPES.includes(shape.placeholderType);

/** What a shape takes: `usual` where there is room, `least` where there isn't, and what can take less. */
interface Need {
  readonly usual: number;
  readonly least: number;
  readonly gives: "nothing" | "text" | "picture";
}

const needOf = (shape: Shape, frame: Frame, files: PictureFiles): Need => {
  const ofText = (content: ReadonlyArray<Block>): Need => {
    const title = isTitle(shape);
    const least = textHeight(content, frame.textWidth, title ? frame.titleSize : frame.fontSize);
    return { usual: Math.max(frame.textHeight, least), least, gives: title ? "nothing" : "text" };
  };
  return Match.valueTags(shape, {
    TextBox: ({ content }) => ofText(content),
    Placeholder: ({ content }) => ofText(content),
    TableShape: ({ table }): Need => {
      const caption = Option.isSome(table.caption) ? frame.textHeight + frame.gap : 0;
      const height = caption + tableGrid(table).length * frame.rowHeight;
      return { usual: height, least: height, gives: "nothing" };
    },
    Picture: ({ attr, src }) =>
      Option.match(files.source(src), {
        onNone: () => ofText([]),
        onSome: (source): Need => {
          const [width, height] = drawnSize(attr, source, frame.textWidth);
          const shown = Math.round(
            height * Math.min(1, frame.width / width, frame.height / height),
          );
          return { usual: shown, least: shown, gives: "picture" };
        },
      }),
  });
};

/** How much of `wanted` there is room for, from `least` to all of it. */
const shareOf = (room: number, wanted: number, least: number): number =>
  Math.min(1, Math.max(least, room / Math.max(1, wanted)));

/**
 * The height of each of a slide's shapes, `None` for one that has a place:
 * what each usually takes, and less when that is more than the slide has.
 */
export const fittedHeights = (
  shapes: ReadonlyArray<Shape>,
  frame: Frame,
  files: PictureFiles,
): ReadonlyArray<Option.Option<number>> => {
  const needs = shapes.map((shape) =>
    Option.isSome(shape.geometry) ? Option.none<Need>() : Option.some(needOf(shape, frame, files)),
  );
  const known = Arr.getSomes(needs);
  const room = frame.height - 2 * frame.top - frame.gap * Math.max(0, known.length - 1);
  const total = (of: (need: Need) => number) => known.reduce((sum, need) => sum + of(need), 0);
  if (total(({ usual }) => usual) <= room)
    return needs.map((need) => Option.map(need, ({ usual }) => usual));
  const sum = (kind: Need["gives"]) => total(({ least, gives }) => (gives === kind ? least : 0));
  const [fixed, text, pictures] = [sum("nothing"), sum("text"), sum("picture")];
  // pictures give way first, down to a third; tables can't, so where they fill
  // the slide the text keeps a tenth and the slide overflows
  const ofPictures = shareOf(room - fixed - text, pictures, 1 / 3);
  const share = {
    nothing: 1,
    picture: ofPictures,
    text: shareOf(room - fixed - pictures * ofPictures, text, 0.1),
  };
  return needs.map((need) =>
    Option.map(need, ({ least, gives }) => Math.floor(least * share[gives])),
  );
};
