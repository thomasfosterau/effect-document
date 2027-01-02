/**
 * Dates as SpreadsheetML keeps them: a number of days (a serial) in a cell
 * whose number format shows a day, a month or a year. Serials have no time
 * zone, and are read and written as UTC.
 */

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { cell, dateSerial, type SheetCell } from "../../schema/index.ts";

const DAY = 86_400_000;
/** The days from 1899-12-30 and 1904-01-01, where the two date systems count from, to 1970-01-01. */
const UNIX_1900 = 25_569;
const UNIX_1904 = 24_107;
/** The days between the two date systems: what makes a serial of the 1904 one a serial of the 1900 one. */
export const DAYS_1904 = UNIX_1900 - UNIX_1904;
/** Excel's 29 February 1900, a day that never was: the serials before it are a day behind. */
const LEAP_DAY = 60;
/** The serial past 9999-12-31, in the 1900 system. */
const END = 2_958_466;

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

/** The date cell for a serial; none for one that is no date (a time alone, or Excel's 1900-02-29). */
export const dateOfSerial = (serial: number, date1904: boolean): Option.Option<SheetCell> => {
  const days = date1904 ? serial : serial < LEAP_DAY ? serial + 1 : serial;
  const inRange = date1904
    ? serial >= 0 && serial < END - DAYS_1904
    : serial >= 1 && serial < END && Math.floor(serial) !== LEAP_DAY;
  return inRange
    ? Option.some(
        cell.date(
          DateTime.makeUnsafe(Math.round((days - (date1904 ? UNIX_1904 : UNIX_1900)) * DAY)),
        ),
      )
    : Option.none();
};

/** The format a date without one of its own is written in: the shortest that shows all of it. */
export const defaultDateFormat = (date: DateTime.Utc): string =>
  date.epochMilliseconds % DAY === 0
    ? "yyyy\\-mm\\-dd"
    : date.epochMilliseconds % 1000 === 0
      ? "yyyy\\-mm\\-dd\\ hh:mm:ss"
      : "yyyy\\-mm\\-dd\\ hh:mm:ss.000";

/**
 * The column width a date shown in format `code` needs, near enough: Excel
 * shows `####` for one in a narrower column, as its default is.
 */
export const dateWidth = (code: string): number =>
  code
    .replace(/\[[^\]]*\]|;.*|["\\]/g, "")
    .replace(/m{4}/i, "September")
    .replace(/d{4}/i, "Wednesday").length + 0.7;

/** A date's serial; none outside the years 1900 to 9999. */
export const serialOf = (date: DateTime.Utc): Option.Option<number> =>
  Option.liftPredicate(dateSerial(date), (serial) => serial >= 1 && serial < END);
