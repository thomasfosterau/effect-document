/**
 * Dates as SpreadsheetML keeps them: a number of days (a serial) in a cell
 * whose number format shows a day, a month or a year. Serials have no time
 * zone, and are read and written as UTC.
 */

import * as Option from "effect/Option";
import { cell, type SheetCell } from "../../index.ts";
import { findChild, findChildren, type XmlElement } from "../shared/xml.ts";

const DAY = 86_400_000;
/** The days from 1899-12-30 and 1904-01-01, where the two date systems count from, to 1970-01-01. */
const UNIX_1900 = 25_569;
const UNIX_1904 = 24_107;
/** Excel's 29 February 1900, a day that never was: the serials before it are a day behind. */
const LEAP_DAY = 60;
/** The serial past 9999-12-31, in the 1900 system. */
const END = 2_958_466;

/** What a workbook's styles say of its dates, for telling a date from a number. */
export interface DateStyles {
  /** The cell styles (`cellXfs` indexes) that show a date. */
  readonly styles: ReadonlySet<number>;
  /** Whether serials count from 1904, as old Mac workbooks' do. */
  readonly date1904: boolean;
}

/** The styles of a workbook without any that show a date. */
export const NO_DATES: DateStyles = { styles: new Set(), date1904: false };

/** Built-in formats that show a date: the common ones, then those of East Asian versions. */
const isBuiltInDate = (id: number): boolean =>
  (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58);

/** What is not a token in a format code: quoted, escaped, spacing and filling characters, and brackets. */
const LITERALS = /"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g;

/**
 * Whether a number format shows a day, month or year. A time alone, or an
 * elapsed one (`[h]:mm`), is not a date. An `m` beside hours or seconds is
 * minutes unless there are three or more.
 */
export const isDateFormat = (code: string): boolean => {
  const [tokens = ""] = code.replace(LITERALS, "").split(";");
  return /[dy]|m{3}/i.test(tokens) || (/m/i.test(tokens) && !/[hs]/i.test(tokens));
};

/** The date styles of a workbook, from its styles part and the date system its `workbookPr` names. */
export const dateStyles = (styles: Option.Option<XmlElement>, workbook: XmlElement): DateStyles => {
  const children = (name: string, child: string): ReadonlyArray<XmlElement> =>
    Option.match(
      Option.flatMapNullishOr(styles, (root) => findChild(root, name)),
      { onNone: () => [], onSome: (parent) => findChildren(parent, child) },
    );
  const custom = new Map(
    children("numFmts", "numFmt").map((el) => [
      Number(el.attrs["numFmtId"]),
      isDateFormat(el.attrs["formatCode"] ?? ""),
    ]),
  );
  const date1904 = findChild(workbook, "workbookPr")?.attrs["date1904"];
  return {
    styles: new Set(
      children("cellXfs", "xf").flatMap((xf, i) => {
        const id = Number(xf.attrs["numFmtId"] ?? 0);
        return (custom.get(id) ?? isBuiltInDate(id)) ? [i] : [];
      }),
    ),
    date1904: date1904 === "1" || date1904 === "true",
  };
};

/** The date cell for a serial; none for one that is no date (a time alone, or Excel's 1900-02-29). */
const dateOfSerial = (serial: number, date1904: boolean): Option.Option<SheetCell> => {
  const days = date1904 ? serial : serial < LEAP_DAY ? serial + 1 : serial;
  const inRange = date1904
    ? serial >= 0 && serial < END - (UNIX_1900 - UNIX_1904)
    : serial >= 1 && serial < END && Math.floor(serial) !== LEAP_DAY;
  return inRange
    ? Option.some(
        // oxlint-disable-next-line effect/use-clock-service -- a stored date, never the clock
        cell.date(new Date(Math.round((days - (date1904 ? UNIX_1904 : UNIX_1900)) * DAY))),
      )
    : Option.none();
};

/** The date a number in a cell of style `style` is; none where the style shows no date. */
export const dateOf = (dates: DateStyles, style: number, value: number): Option.Option<SheetCell> =>
  dates.styles.has(style) ? dateOfSerial(value, dates.date1904) : Option.none();

/** The formats dates are written in, by their `cellXfs` index less one: the shortest that shows all of a date. */
const FORMATS = ["yyyy\\-mm\\-dd", "yyyy\\-mm\\-dd\\ hh:mm:ss", "yyyy\\-mm\\-dd\\ hh:mm:ss.000"];

/**
 * The column width a date of a style {@link serialOf} gives needs: Excel shows
 * `####` for one in a narrower column, as its default is.
 */
export const dateWidth = (style: number): number =>
  style === 1 ? 10.7 : style === 2 ? 19.7 : 23.7;

/** The first number a workbook's own formats may have. */
const FIRST_CUSTOM = 164;

/** A date's serial and the style that shows it; none outside the years 1900 to 9999. */
export const serialOf = (
  date: Date,
): Option.Option<{ readonly serial: number; readonly style: number }> => {
  const time = date.getTime();
  const days = time / DAY + UNIX_1900;
  const serial = days < LEAP_DAY + 1 ? days - 1 : days;
  return serial >= 1 && serial < END
    ? Option.some({ serial, style: time % DAY === 0 ? 1 : time % 1000 === 0 ? 2 : 3 })
    : Option.none();
};

/** The `styleSheet` of a written workbook, less its namespace: the default style, then a style per date format. */
export const stylesXml = (namespace: string): string => {
  const formats = FORMATS.map(
    (code, i) => `<numFmt numFmtId="${FIRST_CUSTOM + i}" formatCode="${code}"/>`,
  );
  const xfs = FORMATS.map(
    (_, i) =>
      `<xf numFmtId="${FIRST_CUSTOM + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
  );
  return (
    `<styleSheet xmlns="${namespace}">` +
    `<numFmts count="${formats.length}">${formats.join("")}</numFmts>` +
    `<fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xfs.join("")}</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  );
};
