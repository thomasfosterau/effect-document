/**
 * Cell borders (`<border>`). SpreadsheetML names a line and its weight in one
 * word (`mediumDashed`), where a `Border` has a kind of line and a width in
 * points: each word reads as the width Excel draws it at, and a border is
 * written as the word of its kind nearest its width.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { Border, type BorderLine, Borders } from "../../schema/index.ts";
import { findChild, type XmlElement } from "../shared/xml.ts";
import { argbOf, colorOf, type Palette } from "./colors.ts";

/** Each kind of line's words, with the width of each in points, narrowest first. */
const WORDS = {
  solid: [
    ["hair", 0.25],
    ["thin", 0.75],
    ["medium", 1.5],
    ["thick", 2.25],
  ],
  dashed: [
    ["dashed", 0.75],
    ["mediumDashed", 1.5],
  ],
  dotted: [["dotted", 0.75]],
  double: [["double", 2.25]],
  "dash-dot": [
    ["dashDot", 0.75],
    ["mediumDashDot", 1.5],
  ],
  "dash-dot-dot": [
    ["dashDotDot", 0.75],
    ["mediumDashDotDot", 1.5],
  ],
} as const satisfies Readonly<Record<BorderLine, ReadonlyArray<readonly [string, number]>>>;

const THIN = 0.75;

/** The line and width of each word. */
const LINES = new Map<string, readonly [BorderLine, number]>([
  ...Record.toEntries(WORDS).flatMap(([line, words]) =>
    words.map(([word, width]) => [word, [line, width]] as const),
  ),
  // the slanted one has no kind of its own
  ["slantDashDot", ["dash-dot", 1.5]],
]);

/** The sides, as SpreadsheetML orders them. */
const SIDES = ["left", "right", "top", "bottom"] as const;

const borderOf = (side: XmlElement, palette: Palette): Option.Option<Border> =>
  Option.map(Option.fromUndefinedOr(LINES.get(side.attrs["style"] ?? "")), ([line, width]) =>
    Border.make({
      line,
      width: Option.some(width),
      color: Option.flatMap(Option.fromUndefinedOr(findChild(side, "color")), (color) =>
        colorOf(color, palette),
      ),
    }),
  );

/** A `<border>`'s sides; none when it draws none (its diagonals are not read). */
export const bordersOf = (el: XmlElement, palette: Palette): Option.Option<Borders> => {
  // a side's name, and what the strict variant calls it
  const side = (name: string, strict = name) =>
    Option.flatMap(Option.fromUndefinedOr(findChild(el, name) ?? findChild(el, strict)), (child) =>
      borderOf(child, palette),
    );
  const sides = {
    top: side("top"),
    right: side("right", "end"),
    bottom: side("bottom"),
    left: side("left", "start"),
  };
  return Record.some(sides, Option.isSome) ? Option.some(Borders.make(sides)) : Option.none();
};

const isDrawn = (border: Border): boolean => !Option.exists(border.width, (width) => width <= 0);

const wordOf = (border: Border): string => {
  const width = Option.getOrElse(border.width, () => THIN);
  const words: ReadonlyArray<readonly [string, number]> = WORDS[border.line];
  return words.reduce(
    (best, word) => (Math.abs(word[1] - width) < Math.abs(best[1] - width) ? word : best),
    words[0] ?? ["thin", THIN],
  )[0];
};

const sideXml = (name: string, border: Option.Option<Border>): string =>
  Option.match(Option.filter(border, isDrawn), {
    onNone: () => `<${name}/>`,
    onSome: (side) =>
      `<${name} style="${wordOf(side)}">` +
      Option.match(Option.flatMap(side.color, argbOf), {
        onNone: () => `<color auto="1"/>`,
        onSome: (rgb) => `<color rgb="${rgb}"/>`,
      }) +
      `</${name}>`,
  });

/** The `<border>` element of `borders`. */
export const borderXml = (borders: Borders): string =>
  `<border>${SIDES.map((name) => sideXml(name, borders[name])).join("")}<diagonal/></border>`;

/** The `<border>` without any, which a workbook lists first. */
export const NO_BORDER = borderXml(Borders.make({}));

/** The colours `borders` names. */
export const borderColors = (borders: Borders): ReadonlyArray<string> =>
  Array.dedupe(
    SIDES.flatMap((name) => Option.toArray(Option.flatMap(borders[name], (other) => other.color))),
  );
