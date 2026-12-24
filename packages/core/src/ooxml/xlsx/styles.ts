/**
 * A workbook's cell styles (`styles.xml`), read once per `cellXfs` entry and
 * shared by the cells that name it. An entry is complete in itself, so the
 * named styles (`cellStyleXfs`) it came from are not looked up.
 *
 * What a cell without a style looks like is not a style: a font is what
 * differs from the default one's, and the format `General` and the alignments
 * `general` and `bottom` are none.
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import {
  cellOf,
  FontProps,
  type HorizontalAlign,
  type PlainCell,
  type SheetCell,
  Style,
  styledCell,
  type VerticalAlign,
} from "../../index.ts";
import { colorOf, type Palette, paletteOf } from "./colors.ts";
import { dateOfSerial, defaultDateFormat, isDateFormat } from "./dates.ts";
import { builtInFormat, isBuiltInDate } from "./numberFormats.ts";
import { findChild, findChildren, type XmlElement } from "../shared/xml.ts";

/** What a cell style (a `cellXfs` entry) says of its cells. */
export interface CellLook {
  /** Whether its number format shows a date. */
  readonly date: boolean;
  readonly style: Option.Option<Style>;
}

/** What a workbook says of its cells' looks. */
export interface CellStyles {
  /** By `cellXfs` index. */
  readonly looks: ReadonlyArray<CellLook>;
  /** Whether no look says anything, so cells need not be looked up. */
  readonly plain: boolean;
  /** Whether serials count from 1904, as old Mac workbooks' do. */
  readonly date1904: boolean;
}

/** The styles of a workbook without any. */
export const NO_STYLES: CellStyles = { looks: [], plain: true, date1904: false };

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

/** The style each `cellXfs` entry gives, from its number format's code. */
const styleReader = (
  styles: Option.Option<XmlElement>,
  theme: Option.Option<XmlElement>,
  xfs: ReadonlyArray<XmlElement>,
): ((xf: XmlElement, code: Option.Option<string>) => Option.Option<Style>) => {
  const palette = paletteOf(theme, styles);
  const noFont = fontOf(Option.none(), palette);
  const fonts = listOf(styles, "fonts", "font").map((el) => fontOf(Option.some(el), palette));
  const fontAt = (attrs: XmlElement["attrs"]) => fonts[Number(attrs["fontId"] ?? 0)] ?? noFont;
  const usual = fontAt(xfs[0]?.attrs ?? {});
  const backgrounds = listOf(styles, "fills", "fill").map((el) => backgroundOf(el, palette));
  return (xf, code) => {
    const alignment = findChild(xf, "alignment")?.attrs ?? {};
    return Option.map(
      anySet<Style>({
        font: fontProps(fontAt(xf.attrs), usual),
        background: backgrounds[Number(xf.attrs["fillId"] ?? 0)] ?? Option.none(),
        align: Record.get(HORIZONTAL, alignment["horizontal"] ?? ""),
        verticalAlign: Record.get(VERTICAL, alignment["vertical"] ?? ""),
        numberFormat: Option.filter(code, (c) => c !== "" && !/^general$/i.test(c)),
      }),
      (fields) => Style.make(fields),
    );
  };
};

/**
 * The cell styles of a workbook, from its styles and theme parts and the date
 * system its `workbookPr` names. Without `keep`, only whether each shows a date.
 */
export const cellStyles = (
  styles: Option.Option<XmlElement>,
  theme: Option.Option<XmlElement>,
  workbook: XmlElement,
  keep: boolean,
): CellStyles => {
  const custom = new Map(
    listOf(styles, "numFmts", "numFmt").map((el) => [
      Number(el.attrs["numFmtId"]),
      el.attrs["formatCode"] ?? "",
    ]),
  );
  const xfs = listOf(styles, "cellXfs", "xf");
  const styleOf = keep ? styleReader(styles, theme, xfs) : () => Option.none();
  const looks = xfs.map((xf): CellLook => {
    const id = Number(xf.attrs["numFmtId"] ?? 0);
    const own = Option.fromUndefinedOr(custom.get(id));
    return {
      date: Option.match(own, { onNone: () => isBuiltInDate(id), onSome: isDateFormat }),
      style: styleOf(
        xf,
        Option.orElse(own, () => builtInFormat(id)),
      ),
    };
  });
  return {
    looks,
    plain: looks.every(({ date, style }) => !date && Option.isNone(style)),
    date1904: Option.exists(
      attrOf(childOf(Option.some(workbook), "workbookPr"), "date1904"),
      isTrue,
    ),
  };
};

/** `style` less a number format that only says how a date without one is written. */
const dateStyle = (style: Style, value: Date): Option.Option<Style> =>
  Option.contains(style.numberFormat, defaultDateFormat(value))
    ? Option.map(anySet<Style>({ ...style, numberFormat: Option.none() }), (fields) =>
        Style.make(fields),
      )
    : Option.some(style);

/** The date a number in a cell that shows one is; anything else as it is. */
const dated = <A extends SheetCell | PlainCell>(value: A, date1904: boolean): A | SheetCell => {
  const node = cellOf(value);
  return Option.getOrElse(
    Option.flatMap(node, (c) =>
      Predicate.isTagged(c, "CellNumber") ? dateOfSerial(c.value, date1904) : Option.none(),
    ),
    () => value,
  );
};

/**
 * `value` as a cell of style `index` (the first when it names none, -1): the
 * date a number is where the style shows one, and the style itself.
 */
export const lookOf = <A extends SheetCell | PlainCell>(
  styles: CellStyles,
  index: number,
  value: A,
): A | SheetCell => {
  const look = styles.looks[index === -1 ? 0 : index];
  if (look === undefined || (!look.date && Option.isNone(look.style))) return value;
  const typed = look.date ? dated(value, styles.date1904) : value;
  const style =
    Predicate.isObject(typed) && Predicate.isTagged(typed, "CellDate")
      ? Option.flatMap(look.style, (s) => dateStyle(s, typed.value))
      : look.style;
  return Option.match(style, { onNone: () => typed, onSome: (s) => styledCell(typed, s) });
};
