/**
 * The look of a table cell: its shading, borders, vertical alignment and
 * wrapping, which it sets itself (`w:tcPr`) or has from its table. A plain
 * grid is the usual look, and says nothing: a side without a line is a border
 * of width 0, and one left out has the grid's.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import {
  Attributes,
  Border,
  type BorderLine,
  Borders,
  Style,
  type TableCell,
} from "../../schema/index.ts";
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

/** The names of a cell's sides, clockwise from the top, with those of the strict variant. */
export const SIDES: ReadonlyArray<ReadonlyArray<string>> = [
  ["top"],
  ["right", "end"],
  ["bottom"],
  ["left", "start"],
];

/** What a table gives a cell. */
export interface CellLook {
  /** The border of each of its {@link SIDES}. */
  readonly sides: ReadonlyArray<Option.Option<XmlElement>>;
  /** The properties a cell property the cell doesn't set is looked for in, in order. */
  readonly cell: ReadonlyArray<XmlElement>;
}

const NO_LINE = Border.make({ line: "solid", width: Option.some(0) });

/** Whether a border is a line of a plain grid, as the writer gives a table. */
const isGridLine = ({ line, width, color }: Border): boolean =>
  line === "solid" &&
  Option.getOrElse(width, () => THIN) === THIN &&
  Option.getOrElse(color, () => "#000000") === "#000000";

/** A cell's borders: those it sets itself, and those its table gives it that a plain grid doesn't. */
const bordersOf = (own: Option.Option<XmlElement>, look: CellLook): Option.Option<Borders> => {
  const [top, right, bottom, left] = SIDES.map((names, index) =>
    Option.match(
      Option.flatMapNullishOr(own, (el) =>
        el.children.find((xmlElement) => names.includes(xmlElement.name)),
      ),
      {
        onSome: (el) => Option.some(borderOf(el)),
        onNone: () => {
          const given = Option.match(look.sides[index] ?? Option.none(), {
            onNone: () => NO_LINE,
            onSome: borderOf,
          });
          return isGridLine(given) ? Option.none<Border>() : Option.some(given);
        },
      },
    ),
  );
  const sides = {
    top: top ?? Option.none(),
    right: right ?? Option.none(),
    bottom: bottom ?? Option.none(),
    left: left ?? Option.none(),
  };
  return Record.some(sides, Option.isSome) ? Option.some(Borders.make(sides)) : Option.none();
};

/** The style of a cell with the properties `own`, in a table that gives it `look`. */
const resolve = (own: Option.Option<XmlElement>, look: CellLook): Option.Option<Style> => {
  const props = [...Option.toArray(own), ...look.cell];
  const prop = (name: string) => Array.head(props.flatMap((el) => Option.toArray(child(el, name))));
  const vertical = Option.map(prop("vAlign"), (el) => getAttr(el, "val"));
  const style = {
    // a solid pattern hides the fill behind it
    background: Option.flatMap(prop("shd"), (el) =>
      colorOf(el, getAttr(el, "val") === "solid" ? "color" : "fill"),
    ),
    borders: bordersOf(
      Option.flatMap(own, (el) => child(el, "tcBorders")),
      look,
    ),
    verticalAlign: Record.findFirst(VERTICAL, (word) => Option.contains(vertical, word)).pipe(
      Option.map(([align]) => align),
    ),
    wrap: prop("noWrap").pipe(
      Option.filter((el) => !OFF.includes(getAttr(el, "val") ?? "on")),
      Option.as(false),
    ),
  };
  return Record.some<string, Option.Option<unknown>>(style, Option.isSome)
    ? Option.some(Style.make(style))
    : Option.none();
};

const attributesOf = (style: Style): Attributes => Attributes.make({ style: Option.some(style) });

/** The cell properties with a look of their own; a cell with none has its table's. */
const LOOKS: ReadonlyArray<string> = ["shd", "tcBorders", "vAlign", "noWrap"];

/** The attributes a table gives its cells, by what it gives them: most cells share theirs. */
export class CellStyles {
  private readonly given = new Map<CellLook, Option.Option<Attributes>>();

  /** The attributes of a cell, its style, if it has a look other than a plain grid's. */
  of(tc: XmlElement, look: CellLook): Option.Option<Attributes> {
    const props = child(tc, "tcPr");
    if (
      Option.exists(props, (el) =>
        el.children.some((xmlElement) => LOOKS.includes(xmlElement.name)),
      )
    )
      return Option.map(resolve(props, look), attributesOf);
    const known = this.given.get(look);
    if (known !== undefined) return known;
    const attr = Option.map(resolve(Option.none(), look), attributesOf);
    this.given.set(look, attr);
    return attr;
  }
}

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
        onSome: (other) =>
          sideXml("top", other.top) +
          sideXml("left", other.left) +
          sideXml("bottom", other.bottom) +
          sideXml("right", other.right),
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
