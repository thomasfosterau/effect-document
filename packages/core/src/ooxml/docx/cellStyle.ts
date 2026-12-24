/**
 * The look a table cell sets itself (`w:tcPr`): its shading, borders, vertical
 * alignment and wrapping. What the table or its style gives every cell is not
 * read. A side a cell turns off is a border of width 0, as leaving it out
 * means the table's own.
 */

import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { Border, type BorderLine, Borders, Style, type TableCell } from "../../index.ts";
import { rgbOf } from "../shared/colors.ts";
import { findChild, getAttr, type XmlElement } from "../shared/xml.ts";
import { OFF } from "./tables.ts";

/** Each kind of line's `ST_Border`. */
const WORDS = {
  solid: "single",
  dashed: "dashed",
  dotted: "dotted",
  double: "double",
  "dash-dot": "dotDash",
  "dash-dot-dot": "dotDotDash",
} as const satisfies Readonly<Record<BorderLine, string>>;

/** The kind of line of the words that are not solid lines; those of art and relief count as solid. */
const LINES = new Map<string, BorderLine>([
  ...Record.toEntries(WORDS).map(([line, word]) => [word, line] as const),
  ["dashSmallGap", "dashed"],
  ["dashDotStroked", "dash-dot"],
  ["triple", "double"],
]);

/** The width of a line that gives none, in points: a table grid's. */
const THIN = 0.5;

const VERTICAL = { top: "top", middle: "center", bottom: "bottom" } as const;

const child = (el: XmlElement, name: string): Option.Option<XmlElement> =>
  Option.fromUndefinedOr(findChild(el, name));

/** An attribute's colour as `#RRGGBB`; none for `auto`. */
const colorOf = (el: XmlElement, name: string): Option.Option<string> =>
  Option.fromUndefinedOr(getAttr(el, name)).pipe(
    Option.filter((value) => /^[\da-f]{6}$/i.test(value)),
    Option.map((value) => `#${value.toUpperCase()}`),
  );

const borderOf = (el: XmlElement): Border => {
  const word = getAttr(el, "val") ?? "nil";
  // eighths of a point
  const size = Number.parseFloat(getAttr(el, "sz") ?? "") / 8;
  return word === "nil" || word === "none"
    ? Border.make({ line: "solid", width: Option.some(0) })
    : Border.make({
        line: LINES.get(word) ?? "solid",
        width: size > 0 ? Option.some(size) : Option.none(),
        color: colorOf(el, "color"),
      });
};

const bordersOf = (el: XmlElement): Option.Option<Borders> => {
  // a side's name, and what the strict variant calls it
  const side = (name: string, strict = name) =>
    Option.map(
      Option.orElse(child(el, name), () => child(el, strict)),
      borderOf,
    );
  const sides = {
    top: side("top"),
    right: side("right", "end"),
    bottom: side("bottom"),
    left: side("left", "start"),
  };
  return Record.some(sides, Option.isSome) ? Option.some(Borders.make(sides)) : Option.none();
};

/** The style a cell sets itself, if any. */
export const cellStyleOf = (tc: XmlElement): Option.Option<Style> => {
  const props = findChild(tc, "tcPr");
  if (props === undefined) return Option.none();
  const vertical = Option.map(child(props, "vAlign"), (el) => getAttr(el, "val"));
  const style = {
    // a solid pattern hides the fill behind it
    background: Option.flatMap(child(props, "shd"), (el) =>
      colorOf(el, getAttr(el, "val") === "solid" ? "color" : "fill"),
    ),
    borders: Option.flatMap(child(props, "tcBorders"), bordersOf),
    verticalAlign: Record.findFirst(VERTICAL, (word) => Option.contains(vertical, word)).pipe(
      Option.map(([align]) => align),
    ),
    wrap: child(props, "noWrap").pipe(
      Option.filter((el) => !OFF.includes(getAttr(el, "val") ?? "on")),
      Option.as(false),
    ),
  };
  return Record.some<string, Option.Option<unknown>>(style, Option.isSome)
    ? Option.some(Style.make(style))
    : Option.none();
};

const sideXml = (name: string, border: Option.Option<Border>): string =>
  Option.match(border, {
    onNone: () => "",
    onSome: (side) => {
      const width = Option.getOrElse(side.width, () => THIN);
      if (width <= 0) return `<w:${name} w:val="nil"/>`;
      const size = Math.min(96, Math.max(2, Math.round(width * 8)));
      const color = Option.getOrElse(Option.flatMap(side.color, rgbOf), () => "auto");
      return `<w:${name} w:val="${WORDS[side.line]}" w:sz="${size}" w:space="0" w:color="${color}"/>`;
    },
  });

/** The style of a cell of a prose table. */
export const styleOf = (cell: TableCell): Option.Option<Style> =>
  Option.flatMap(cell.attr, (attr) => attr.style);

/** The elements of `w:tcPr` for a cell's look, which follow those of its place in the table. */
export const cellStyleXml = (cell: TableCell): string =>
  Option.match(styleOf(cell), {
    onNone: () => "",
    onSome: ({ background, borders, verticalAlign, wrap }) => {
      const sides = Option.match(borders, {
        onNone: () => "",
        onSome: (b) =>
          sideXml("top", b.top) +
          sideXml("left", b.left) +
          sideXml("bottom", b.bottom) +
          sideXml("right", b.right),
      });
      return (
        (sides === "" ? "" : `<w:tcBorders>${sides}</w:tcBorders>`) +
        Option.match(Option.flatMap(background, rgbOf), {
          onNone: () => "",
          onSome: (rgb) => `<w:shd w:val="clear" w:color="auto" w:fill="${rgb}"/>`,
        }) +
        (Option.contains(wrap, false) ? "<w:noWrap/>" : "") +
        Option.match(verticalAlign, {
          onNone: () => "",
          onSome: (align) => `<w:vAlign w:val="${VERTICAL[align]}"/>`,
        })
      );
    },
  });

/** Whether a cell's style has what Word has no cell property for: a font or a number format. */
export const hasUnwrittenStyle = (cell: TableCell): boolean =>
  Option.exists(
    styleOf(cell),
    ({ font, numberFormat }) => Option.isSome(font) || Option.isSome(numberFormat),
  );
