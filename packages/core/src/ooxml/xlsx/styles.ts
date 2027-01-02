/**
 * A workbook's cell styles (`styles.xml`), read once per `cellXfs` entry and
 * shared by the cells that name it. An entry is complete in itself, so the
 * named styles (`cellStyleXfs`) it came from are not looked up.
 *
 * What a cell without a style looks like is not a style: a font is what
 * differs from the default one's, and the format `General` and the alignments
 * `general` and `bottom` are none.
 */

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import {
  cell,
  cellOf,
  FontProps,
  type HorizontalAlign,
  numberFormatter,
  type PlainCell,
  type SheetCell,
  Style,
  styledCell,
  type VerticalAlign,
} from "../../schema/index.ts";
import { bordersOf } from "./borders.ts";
import { colorOf, type Palette, paletteOf } from "./colors.ts";
import { DAYS_1904, dateOfSerial, defaultDateFormat, isDateFormat } from "./dates.ts";
import { builtInFormat, isBuiltInDate } from "./numberFormats.ts";
import { findChild, findChildren, type XmlElement } from "../shared/xml.ts";

/** What a cell style (a `cellXfs` entry) says of its cells. */
export interface CellLook {
  /** Whether its number format shows a date. */
  readonly date: boolean;
  readonly style: Option.Option<Style>;
  /** What its cells display, for a reader that reads that in place of their values. */
  readonly display: Option.Option<(value: number | string) => string>;
}

/** What a workbook says of its cells' looks. */
export interface CellStyles {
  /** By `cellXfs` index. */
  readonly looks: ReadonlyArray<CellLook>;
  /** The look of a cell whose index has none. */
  readonly other: CellLook;
  /** The default font, where it is not Calibri 11. */
  readonly font: Option.Option<FontProps>;
  /** Whether no look says anything, so cells need not be looked up. */
  readonly plain: boolean;
  /** Whether serials count from 1904, as old Mac workbooks' do. */
  readonly date1904: boolean;
  /** Whether a number that shows a date is read as one. */
  readonly dates: boolean;
  /** Whether a blank cell with a style is kept. */
  readonly blanks: boolean;
}

const NO_LOOK: CellLook = { date: false, style: Option.none(), display: Option.none() };

/** The styles of a workbook without any. */
export const NO_STYLES: CellStyles = {
  looks: [],
  other: NO_LOOK,
  font: Option.none(),
  plain: true,
  date1904: false,
  dates: true,
  blanks: false,
};

const isTrue = (value: string): boolean => value === "1" || value === "true";

/** `fields` when any of them is set. */
const anySet = <A extends object>(fields: A): Option.Option<A> =>
  Object.values(fields).some(Option.isSome) ? Option.some(fields) : Option.none();

/** A child of an element that may not be there, and one of its attributes. */
const childOf = (el: Option.Option<XmlElement>, name: string): Option.Option<XmlElement> =>
  Option.flatMapNullishOr(el, (parent) => findChild(parent, name));
const attrOf = (el: Option.Option<XmlElement>, name: string): Option.Option<string> =>
  Option.flatMapNullishOr(el, ({ attrs }) => attrs[name]);

/** The children `child` of the element `name` of a part that may not be there. */
const listOf = (
  root: Option.Option<XmlElement>,
  name: string,
  child: string,
): ReadonlyArray<XmlElement> =>
  Option.match(childOf(root, name), {
    onNone: () => [],
    onSome: (parent) => findChildren(parent, child),
  });

/** A `<font>`'s properties, each as it is when not given. */
const fontOf = (font: Option.Option<XmlElement>, palette: Palette) => {
  const child = (name: string) => childOf(font, name);
  // `<b/>` is on, unless its `val` says off
  const on = (name: string) => Option.exists(child(name), (el) => isTrue(el.attrs["val"] ?? "1"));
  return {
    family: attrOf(child("name"), "val"),
    size: Option.filter(Option.map(attrOf(child("sz"), "val"), Number), Number.isFinite),
    bold: on("b"),
    italic: on("i"),
    underline: Option.exists(child("u"), (el) => el.attrs["val"] !== "none"),
    strike: on("strike"),
    color: Option.flatMap(child("color"), (el) => colorOf(el, palette)),
  };
};
type Font = ReturnType<typeof fontOf>;

/** A mark where it is not what the default font has. */
const otherMark = (own: boolean, usual: boolean): Option.Option<boolean> =>
  own === usual ? Option.none() : Option.some(own);
/** A property where it is given and not what the default font has. */
const otherValue = <A>(own: Option.Option<A>, usual: Option.Option<A>): Option.Option<A> =>
  Option.filter(own, (value) => !Option.contains(usual, value));

/** What `font` sets that the default font does not. */
const fontProps = (font: Font, base: Font): Option.Option<FontProps> =>
  Option.map(
    anySet<FontProps>({
      family: otherValue(font.family, base.family),
      size: otherValue(font.size, base.size),
      bold: otherMark(font.bold, base.bold),
      italic: otherMark(font.italic, base.italic),
      underline: otherMark(font.underline, base.underline),
      strike: otherMark(font.strike, base.strike),
      color: otherValue(font.color, base.color),
    }),
    (props) => FontProps.make(props),
  );

const HORIZONTAL: Readonly<Record<string, HorizontalAlign>> = {
  left: "left",
  center: "center",
  centerContinuous: "center",
  right: "right",
  justify: "justify",
  distributed: "justify",
};
const VERTICAL: Readonly<Record<string, VerticalAlign>> = { top: "top", center: "middle" };

/** A solid `<fill>`'s colour. */
const backgroundOf = (fill: XmlElement, palette: Palette): Option.Option<string> =>
  childOf(Option.some(fill), "patternFill").pipe(
    Option.filter((pattern) => pattern.attrs["patternType"] === "solid"),
    Option.flatMapNullishOr((pattern) => findChild(pattern, "fgColor")),
    Option.flatMap((color) => colorOf(color, palette)),
  );

/** The default font of a workbook that names none, and of one written from a document without a font. */
const CALIBRI: Font = {
  family: Option.some("Calibri"),
  size: Option.some(11),
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  // what an automatic colour is
  color: Option.some("#000000"),
};

/** The workbook's default font, and what reads the style of a `cellXfs` entry. */
interface StyleReader extends Pick<CellStyles, "font"> {
  readonly styleOf: (xf: XmlElement, code: Option.Option<string>) => Option.Option<Style>;
}

/** The workbook's default font, and the style each `cellXfs` entry gives, from its number format's code. */
const styleReader = (
  styles: Option.Option<XmlElement>,
  theme: Option.Option<XmlElement>,
  xfs: ReadonlyArray<XmlElement>,
): StyleReader => {
  const palette = paletteOf(theme, styles);
  const noFont = fontOf(Option.none(), palette);
  const fonts = listOf(styles, "fonts", "font").map((el) => fontOf(Option.some(el), palette));
  const fontAt = (attrs: XmlElement["attrs"]) => fonts[Number(attrs["fontId"] ?? 0)] ?? noFont;
  const usual = fontAt(xfs[0]?.attrs ?? {});
  const backgrounds = listOf(styles, "fills", "fill").map((el) => backgroundOf(el, palette));
  const borders = listOf(styles, "borders", "border").map((el) => bordersOf(el, palette));
  const styleOf = (xf: XmlElement, code: Option.Option<string>) => {
    const alignment = findChild(xf, "alignment")?.attrs ?? {};
    return Option.map(
      anySet<Style>({
        font: fontProps(fontAt(xf.attrs), usual),
        background: backgrounds[Number(xf.attrs["fillId"] ?? 0)] ?? Option.none(),
        align: Record.get(HORIZONTAL, alignment["horizontal"] ?? ""),
        verticalAlign: Record.get(VERTICAL, alignment["vertical"] ?? ""),
        wrap: isTrue(alignment["wrapText"] ?? "") ? Option.some(true) : Option.none(),
        borders: borders[Number(xf.attrs["borderId"] ?? 0)] ?? Option.none(),
        numberFormat: Option.filter(
          code,
          (character) => character !== "" && !/^general$/i.test(character),
        ),
      }),
      (fields) => Style.make(fields),
    );
  };
  return { font: fontProps(usual, CALIBRI), styleOf };
};

/** What cells keep of their styles. */
export interface Keep {
  /** The styles themselves. */
  readonly styles: boolean;
  /** The text a cell displays, in place of its value. */
  readonly formatted: boolean;
  /** The date a number shows, in place of the number. */
  readonly dates: boolean;
  /** Blank cells that have a style. */
  readonly blanks: boolean;
}

/**
 * The cell styles of a workbook, from its styles and theme parts and the date
 * system its `workbookPr` names. `keep` is what its cells keep of them.
 */
export const cellStyles = (
  styles: Option.Option<XmlElement>,
  theme: Option.Option<XmlElement>,
  workbook: XmlElement,
  keep: Keep,
): CellStyles => {
  const custom = new Map(
    listOf(styles, "numFmts", "numFmt").map((el) => [
      Number(el.attrs["numFmtId"]),
      el.attrs["formatCode"] ?? "",
    ]),
  );
  const xfs = listOf(styles, "cellXfs", "xf");
  const { font, styleOf } = keep.styles
    ? styleReader(styles, theme, xfs)
    : { font: Option.none(), styleOf: () => Option.none() };
  const displayOf = (code: string) =>
    keep.formatted ? Option.some(numberFormatter(code)) : Option.none();
  const date1904 = Option.exists(
    attrOf(childOf(Option.some(workbook), "workbookPr"), "date1904"),
    isTrue,
  );
  const looks = xfs.map((xf): CellLook => {
    const id = Number(xf.attrs["numFmtId"] ?? 0);
    const own = Option.fromUndefinedOr(custom.get(id));
    const code = Option.orElse(own, () => builtInFormat(id));
    return {
      // one kept as its number still has to be told from others in the 1904 system
      date:
        (keep.dates || date1904) &&
        Option.match(own, { onNone: () => isBuiltInDate(id), onSome: isDateFormat }),
      // a cell that is the text its format gives has no use for the format
      style: styleOf(xf, keep.formatted ? Option.none() : code),
      display: displayOf(Option.getOrElse(code, () => "General")),
    };
  });
  return {
    looks,
    font,
    other: { ...NO_LOOK, display: displayOf("General") },
    plain: !keep.formatted && looks.every(({ date, style }) => !date && Option.isNone(style)),
    date1904,
    dates: keep.dates,
    blanks: keep.blanks,
  };
};

/** `style` less a number format that only says how a date without one is written. */
const dateStyle = (style: Style, value: DateTime.Utc): Option.Option<Style> =>
  Option.contains(style.numberFormat, defaultDateFormat(value))
    ? Option.map(anySet<Style>({ ...style, numberFormat: Option.none() }), (fields) =>
        Style.make(fields),
      )
    : Option.some(style);

/** The date a number in a cell that shows one is; anything else as it is. */
const dated = <A extends SheetCell | PlainCell>(value: A, date1904: boolean): A | SheetCell => {
  const node = cellOf(value);
  return Option.getOrElse(
    Option.flatMap(node, (sheetCell) =>
      Predicate.isTagged(sheetCell, "CellNumber")
        ? dateOfSerial(sheetCell.value, date1904)
        : Option.none(),
    ),
    () => value,
  );
};

/** A number of the 1904 date system as the 1900 system has it, where it is a date there; anything else as it is. */
const serial1900 = <A extends SheetCell | PlainCell>(value: A): A | SheetCell =>
  Option.match(
    Option.filter(
      cellOf(value),
      (sheetCell) =>
        Predicate.isTagged(sheetCell, "CellNumber") &&
        Option.isSome(dateOfSerial(sheetCell.value, true)),
    ),
    {
      onNone: () => value,
      onSome: (sheetCell) =>
        Predicate.isTagged(sheetCell, "CellNumber")
          ? cell.number(sheetCell.value + DAYS_1904)
          : sheetCell,
    },
  );

const withStyle = <A extends SheetCell | PlainCell>(
  value: A,
  style: Option.Option<Style>,
): A | SheetCell =>
  Option.match(style, { onNone: () => value, onSome: (state) => styledCell(value, state) });

/**
 * The text cell of what `value` displays; `value` itself where that is all it
 * displays (a number in its own digits), and where it displays nothing of its
 * own (an error, rich text, a formula without a result).
 */
const displayed = <A extends SheetCell | PlainCell>(
  value: A,
  display: (value: number | string) => string,
  date1904: boolean,
): A | SheetCell =>
  Option.match(
    Option.flatMap(cellOf(value), (sheetCell) =>
      Predicate.isTagged(sheetCell, "CellFormula")
        ? Option.map(sheetCell.result, (result) =>
            Predicate.isTagged(result, "CellError") ? result.value : result,
          )
        : Predicate.isTagged(sheetCell, "CellNumber") ||
            Predicate.isTagged(sheetCell, "CellText") ||
            Predicate.isTagged(sheetCell, "CellBoolean")
          ? Option.some(sheetCell.value)
          : Option.none(),
    ),
    {
      onNone: () => value,
      onSome: (raw) => {
        const text = display(
          Predicate.isNumber(raw)
            ? raw + (date1904 ? DAYS_1904 : 0)
            : Predicate.isBoolean(raw)
              ? String(raw).toUpperCase()
              : raw,
        );
        return !isFormula(value) && text === String(raw) ? value : cell.text(text);
      },
    },
  );

const isFormula = (value: SheetCell | PlainCell): boolean =>
  Predicate.isObject(value) && Predicate.isTagged(value, "CellFormula");

/**
 * `value` as a cell of style `index` (the first when it names none, -1): the
 * date a number is where the style shows one, and the style itself.
 */
export const lookOf = <A extends SheetCell | PlainCell>(
  styles: CellStyles,
  index: number,
  value: A,
): A | SheetCell => {
  const look = styles.looks[index === -1 ? 0 : index] ?? styles.other;
  if (Option.isSome(look.display))
    return withStyle(
      displayed(value, look.display.value, look.date && styles.date1904),
      look.style,
    );
  if (!look.date && Option.isNone(look.style)) return value;
  const typed = !look.date
    ? value
    : styles.dates
      ? dated(value, styles.date1904)
      : serial1900(value);
  return withStyle(
    typed,
    Predicate.isObject(typed) && Predicate.isTagged(typed, "CellDate")
      ? Option.flatMap(look.style, (state) => dateStyle(state, typed.value))
      : look.style,
  );
};
