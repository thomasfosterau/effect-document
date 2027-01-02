/**
 * The `styles.xml` of a written workbook: each distinct font, fill, border, number
 * format and combination of them once, numbered as its cells first use it.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  FontProps,
  type HorizontalAlign,
  type SheetCell,
  Style,
  type VerticalAlign,
} from "../../schema/index.ts";
import { type Diagnostic } from "../../profile/index.ts";
import { escapeAttr } from "../shared/xml.ts";
import { borderColors, borderXml, NO_BORDER } from "./borders.ts";
import { argbOf } from "./colors.ts";
import { dateOfSerial, defaultDateFormat, isDateFormat, serialOf } from "./dates.ts";
import { builtInId } from "./numberFormats.ts";

/** The first number a workbook's own formats may have. */
const FIRST_CUSTOM = 164;
/** The largest font Excel has, and the longest format code. */
const MAX_FONT_SIZE = 409;
const MAX_FORMAT = 255;

/** Fragments of XML, each once, numbered in the order they are first asked for. */
class Table {
  private readonly indices: Map<string, number>;
  constructor(initial: ReadonlyArray<string>) {
    this.indices = new Map(initial.map((xml, index) => [xml, index]));
  }
  indexOf(xml: string): number {
    const found = this.indices.get(xml);
    if (found !== undefined) return found;
    const index = this.indices.size;
    this.indices.set(xml, index);
    return index;
  }
  /** The fragments in `<name count="n">`, or nothing for none. */
  xml(name: string): string {
    const all = globalThis.Array.from(this.indices.keys());
    return Array.isReadonlyArrayEmpty(all)
      ? ""
      : `<${name} count="${all.length}">${all.join("")}</${name}>`;
  }
}

/** A font's size, colour and family, which a run of a rich text cell repeats (`name` is what it calls the family's element). */
const typefaceXml = (font: FontProps, name: string, defaults: boolean): string => {
  const or = (value: string) => (defaults ? value : "");
  return [
    Option.match(Option.filter(font.size, isFontSize), {
      onNone: () => or(`<sz val="11"/>`),
      onSome: (size) => `<sz val="${size}"/>`,
    }),
    Option.match(Option.flatMap(font.color, argbOf), {
      onNone: () => "",
      onSome: (rgb) => `<color rgb="${rgb}"/>`,
    }),
    Option.match(font.family, {
      onNone: () => or(`<${name} val="Calibri"/><family val="2"/>`),
      onSome: (family) => `<${name} val="${escapeAttr(family)}"/>`,
    }),
  ].join("");
};

const isFontSize = (size: number): boolean => size >= 1 && size <= MAX_FONT_SIZE;

const mark = (on: Option.Option<boolean>, name: string): string =>
  Option.contains(on, true) ? `<${name}/>` : "";

const fontXml = (font: FontProps): string =>
  `<font>${mark(font.bold, "b")}${mark(font.italic, "i")}${mark(font.strike, "strike")}` +
  `${mark(font.underline, "u")}${typefaceXml(font, "name", true)}</font>`;

/** `font` over `base`: each property the first gives, or else the second does. */
const over = (font: Option.Option<FontProps>, base: Option.Option<FontProps>): FontProps => {
  const field = <A>(of: (props: FontProps) => Option.Option<A>) =>
    Option.orElse(Option.flatMap(font, of), () => Option.flatMap(base, of));
  return FontProps.make({
    family: field((value) => value.family),
    size: field((value) => value.size),
    bold: field((value) => value.bold),
    italic: field((value) => value.italic),
    underline: field((value) => value.underline),
    strike: field((value) => value.strike),
    color: field((value) => value.color),
  });
};

/** What the runs of a cell in `font` repeat of it: SpreadsheetML gives a run with properties of its own none of the cell's. */
export const runFontXml = (style: Option.Option<Style>, base: Option.Option<FontProps>): string =>
  typefaceXml(
    over(
      Option.flatMap(style, (state) => state.font),
      base,
    ),
    "rFont",
    false,
  );

const HORIZONTAL: Readonly<Record<HorizontalAlign, string>> = {
  left: ` horizontal="left"`,
  center: ` horizontal="center"`,
  right: ` horizontal="right"`,
  justify: ` horizontal="justify"`,
  default: "",
};
const VERTICAL: Readonly<Record<VerticalAlign, string>> = {
  top: ` vertical="top"`,
  middle: ` vertical="center"`,
  bottom: "",
};

const isNoColor = (color: string): boolean => Option.isNone(argbOf(color));

/** What of a style Excel has no equivalent for. */
const unwritable = (style: Style): ReadonlyArray<string> => {
  const font = <A>(field: (font: FontProps) => Option.Option<A>) =>
    Option.flatMap(style.font, field);
  return [
    ...Array.fromOption(
      Option.filter(
        font((field) => field.color),
        isNoColor,
      ),
    ).map((character) => `font colour "${character}"`),
    ...Array.fromOption(Option.filter(style.background, isNoColor)).map(
      (character) => `background "${character}"`,
    ),
    ...Option.match(style.borders, { onNone: () => [], onSome: borderColors })
      .filter(isNoColor)
      .map((character) => `border colour "${character}"`),
    ...Array.fromOption(
      Option.filter(
        font((field) => field.size),
        (size) => !isFontSize(size),
      ),
    ).map((size) => `font size ${size}`),
    ...Array.fromOption(Option.filter(style.numberFormat, (code) => !isWritableFormat(code))).map(
      () => `a number format of over ${MAX_FORMAT} characters`,
    ),
  ];
};

const isWritableFormat = (code: string): boolean => code.length <= MAX_FORMAT;

const apply = (name: string, on: boolean): string => (on ? ` apply${name}="1"` : "");

/** The styles of a workbook as its cells are written. */
export class StyleSheet {
  readonly font: Option.Option<FontProps>;
  private readonly fonts: Table;
  // the two fills every workbook starts with
  private readonly fills = new Table([
    `<fill><patternFill patternType="none"/></fill>`,
    `<fill><patternFill patternType="gray125"/></fill>`,
  ]);
  private readonly borders = new Table([NO_BORDER]);
  private readonly formats = new Map<string, number>();
  private readonly xfs = new Table([
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`,
  ]);
  /** The index of each style met, by the format its cells are written in: a reader's cells share theirs. */
  private readonly known = new Map<string, Map<Style, number>>();
  private readonly lost: Set<string>;

  /** `font` is the document's, Calibri 11 where it names nothing else. */
  constructor(font: Option.Option<FontProps>) {
    this.font = font;
    this.fonts = new Table([fontXml(over(Option.none(), font))]);
    this.lost = new Set(unwritable(Style.make({ font })));
  }

  /** The `cellXfs` index of `style`, its number format being `code` (empty for none). */
  indexOf(style: Option.Option<Style>, code = formatOf(style)): number {
    if (Option.isNone(style)) return code === "" ? 0 : this.add(Option.none(), code);
    const byStyle = this.known.get(code) ?? new Map<Style, number>();
    this.known.set(code, byStyle);
    const found = byStyle.get(style.value);
    if (found !== undefined) return found;
    unwritable(style.value).forEach((what) => this.lost.add(what));
    const index = this.add(style, code);
    byStyle.set(style.value, index);
    return index;
  }

  private add(style: Option.Option<Style>, code: string): number {
    const field = <A>(of: (style: Style) => Option.Option<A>) => Option.flatMap(style, of);
    const font = Option.match(
      field((state) => state.font),
      {
        onNone: () => 0,
        onSome: (value) => this.fonts.indexOf(fontXml(over(Option.some(value), this.font))),
      },
    );
    const fill = Option.match(
      Option.flatMap(
        field((state) => state.background),
        argbOf,
      ),
      {
        onNone: () => 0,
        onSome: (rgb) =>
          this.fills.indexOf(
            `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`,
          ),
      },
    );
    const border = Option.match(
      field((state) => state.borders),
      { onNone: () => 0, onSome: (other) => this.borders.indexOf(borderXml(other)) },
    );
    const format = this.formatId(code);
    const alignment =
      Option.match(
        field((state) => state.align),
        { onNone: () => "", onSome: (left) => HORIZONTAL[left] },
      ) +
      Option.match(
        field((state) => state.verticalAlign),
        { onNone: () => "", onSome: (left) => VERTICAL[left] },
      ) +
      (Option.contains(
        field((state) => state.wrap),
        true,
      )
        ? ` wrapText="1"`
        : "");
    return this.xfs.indexOf(
      `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"` +
        `${apply("NumberFormat", format !== 0)}${apply("Font", font !== 0)}${apply("Fill", fill !== 0)}${apply("Border", border !== 0)}` +
        (alignment === "" ? "/>" : ` applyAlignment="1"><alignment${alignment}/></xf>`),
    );
  }

  private formatId(code: string): number {
    if (code === "" || /^general$/i.test(code) || !isWritableFormat(code)) return 0;
    const id = Option.getOrElse(
      builtInId(code),
      () => this.formats.get(code) ?? FIRST_CUSTOM + this.formats.size,
    );
    if (id >= FIRST_CUSTOM) this.formats.set(code, id);
    return id;
  }

  /** The diagnostic for what of the styles could not be written, if anything. */
  get diagnostics(): ReadonlyArray<Diagnostic> {
    return this.lost.size === 0
      ? []
      : [
          {
            format: "xlsx",
            stage: "write",
            code: "xlsx.styleDropped",
            severity: "dropped-formatting",
            path: [],
            detail: `not written, as Excel has no such style: ${globalThis.Array.from(this.lost).join(", ")}`,
          },
        ];
  }

  /** The `styleSheet` element. */
  xml(namespace: string): string {
    const formats = globalThis.Array.from(
      this.formats,
      ([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeAttr(code)}"/>`,
    );
    return (
      `<styleSheet xmlns="${namespace}">` +
      new Table(formats).xml("numFmts") +
      this.fonts.xml("fonts") +
      this.fills.xml("fills") +
      this.borders.xml("borders") +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      this.xfs.xml("cellXfs") +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `</styleSheet>`
    );
  }
}

/** A style's number format, empty for none. */
const formatOf = (style: Option.Option<Style>): string =>
  Option.getOrElse(
    Option.flatMap(style, (state) => state.numberFormat),
    () => "",
  );

/** The number format a cell is written in, and whether a reader takes the cell for another kind by it. */
export interface CellFormat {
  readonly code: string;
  /** What the cell's own format would make of it: a date a number, or a number a date. */
  readonly mistaken: boolean;
}

/**
 * The number format `cell` is written in: its own, or for a date without one
 * that shows a date, the default for dates (a number in any other format is
 * no date).
 */
export const cellFormat = (cell: SheetCell): CellFormat => {
  const code = formatOf(cell.style);
  // a date out of Excel's range is written as text, which any format suits
  if (Predicate.isTagged(cell, "CellDate") && Option.isSome(serialOf(cell.value)))
    return isDateFormat(code) && isWritableFormat(code)
      ? { code, mistaken: false }
      : { code: defaultDateFormat(cell.value), mistaken: code !== "" };
  return {
    code,
    mistaken:
      code !== "" &&
      Predicate.isTagged(cell, "CellNumber") &&
      isDateFormat(code) &&
      Option.isSome(dateOfSerial(cell.value, false)),
  };
};
