/** Lengths as an image's `width` and `height` have them (`"2.5in"`), and as English Metric Units. */

import * as Option from "effect/Option";
import { EMU_PER_INCH } from "../../schema/index.ts";

/** English Metric Units in each unit a length may be in. */
const UNITS = new Map([
  ["in", EMU_PER_INCH],
  ["cm", 360_000],
  ["mm", 36_000],
  ["pt", 12_700],
  ["pc", 152_400],
  // CSS's, 96 to an inch, and what a number alone is
  ["px", 9_525],
  ["", 9_525],
]);

/** A length in EMU; a percentage is of `whole`. */
export const emuOf = (length: string, whole: number): Option.Option<number> => {
  const [, digits = "", unit = ""] =
    /^\s*(\d*\.?\d+(?:e[-+]?\d+)?)\s*([a-z]*|%)\s*$/i.exec(length) ?? [];
  const per = unit === "%" ? whole / 100 : UNITS.get(unit.toLowerCase());
  return Option.fromUndefinedOr(per).pipe(
    Option.map((emu) => Math.round(Number.parseFloat(digits) * emu)),
    Option.filter((emu) => emu > 0),
  );
};

/** A length in EMU as inches, to a ten-thousandth. */
export const inches = (emu: number): string =>
  `${Math.round((emu / EMU_PER_INCH) * 10_000) / 10_000}in`;
