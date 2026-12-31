/**
 * Rewriting the references of SpreadsheetML formulas: moving a shared
 * formula, and following a renamed sheet.
 *
 * A `<f t="shared" si="N">` group stores its formula text only on the master
 * (top-left) cell; every other cell in the group carries just the `si` index
 * and means "the master's formula, moved by my offset from it". Translating
 * shifts each relative row/column reference by that offset and leaves
 * `$`-anchored parts alone, as Excel does when filling a formula.
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { colToIndex, indexToCol } from "./a1.ts";

/** The largest 0-indexed column (XFD) and row (1048576) in a worksheet. */
const MAX_COL = 16383;
const MAX_ROW = 1048575;

// A reference candidate: a cell ("$A$1"), a column range ("A:$C") or a row
// range ("1:$3"). String literals and quoted sheet names are matched first so
// their contents are skipped.
const TOKEN =
  /"(?:[^"]|"")*"|'(?:[^']|'')*'|(\$?)([A-Z]{1,3})(\$?)(\d+)|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})|(\$?)(\d+):(\$?)(\d+)/gi;

const isNameChar = (ch: string): boolean => /[A-Za-z0-9_.\\]/.test(ch);

const shiftCol = (absolute: string, letters: string, by: number): Option.Option<string> => {
  if (absolute === "$") return Option.some(`$${letters.toUpperCase()}`);
  const col = colToIndex(letters.toUpperCase()) + by;
  return col < 0 || col > MAX_COL ? Option.none() : Option.some(indexToCol(col));
};

const shiftRow = (absolute: string, digits: string, by: number): Option.Option<string> => {
  if (absolute === "$") return Option.some(`$${digits}`);
  const row = Number.parseInt(digits, 10) - 1 + by;
  return row < 0 || row > MAX_ROW ? Option.none() : Option.some(String(row + 1));
};

/** The shifted reference made of two parts, or `#REF!` when either is off the sheet. */
const reference = (
  firstOption: Option.Option<string>,
  sep: string,
  secondOption: Option.Option<string>,
): string =>
  Option.isSome(firstOption) && Option.isSome(secondOption)
    ? `${firstOption.value}${sep}${secondOption.value}`
    : "#REF!";

/**
 * Move a formula by `rows` × `cols`: relative references shift, absolute ones
 * stay, and a reference pushed off the sheet becomes `#REF!`.
 */
export const translateFormula = (formula: string, rows: number, cols: number): string => {
  if (rows === 0 && cols === 0) return formula;
  return formula.replace(TOKEN, (match: string, ...groups: unknown[]) => {
    if (match.startsWith('"') || match.startsWith("'")) return match;
    // TOKEN has 12 capture groups, so `replace` passes the match offset 13th
    const offset = groups[12];
    if (!Predicate.isNumber(offset)) return match;
    const before = formula.charAt(offset - 1);
    const after = formula.charAt(offset + match.length);
    // Part of a longer name, a function call ("LOG10("), a sheet prefix
    // ("Sheet1!") or a table name ("Table1[") rather than a reference.
    if (
      isNameChar(before) ||
      isNameChar(after) ||
      after === "(" ||
      after === "!" ||
      after === "["
    ) {
      return match;
    }

    // the first 12 replacer arguments after the match are TOKEN's capture groups
    const [ca, cl, ra, rd, c1a, c1, c2a, c2, r1a, r1, r2a, r2] = groups
      .slice(0, 12)
      .map((group) => (Predicate.isString(group) ? group : undefined));
    if (cl !== undefined) {
      if (colToIndex(cl.toUpperCase()) > MAX_COL || Number.parseInt(rd!, 10) - 1 > MAX_ROW) {
        return match;
      }
      return reference(shiftCol(ca!, cl, cols), "", shiftRow(ra!, rd!, rows));
    }
    if (c1 !== undefined) {
      return reference(shiftCol(c1a!, c1, cols), ":", shiftCol(c2a!, c2!, cols));
    }
    return reference(shiftRow(r1a!, r1!, rows), ":", shiftRow(r2a!, r2!, rows));
  });
};

/** The new name of each renamed sheet, by its old name in lower case (Excel ignores case). */
export type SheetRenames = ReadonlyMap<string, string>;

/** Sheets by the names they are written under, where those differ. The first of two alike is the one meant. */
export const sheetRenames = (
  names: ReadonlyArray<string>,
  written: ReadonlyArray<string>,
): SheetRenames => {
  const all = new Map<string, string>();
  names.forEach((name, index) => {
    const key = name.toLowerCase();
    if (!all.has(key)) all.set(key, written[index] ?? name);
  });
  return new Map(
    names.flatMap((name) => {
      const as = all.get(name.toLowerCase());
      return as === undefined || as === name ? [] : [[name.toLowerCase(), as] as const];
    }),
  );
};

/** A string literal, or a sheet's name before the `!` of a reference to it, quoted or not; another workbook's (`[1]Name!`) is not one. */
const SHEET_PREFIX =
  /"(?:[^"]|"")*"|'((?:[^']|'')+)'(?=!)|(?<![\]\p{L}\p{N}_.\\])([\p{L}_\\][\p{L}\p{N}_.\\]*)(?=!)/gu;

/** `formula` with its references to renamed sheets under their new names. */
export const renameSheetReferences = (formula: string, renames: SheetRenames): string =>
  renames.size === 0
    ? formula
    : formula.replace(SHEET_PREFIX, (match: string, quoted?: string, plain?: string) => {
        const name = quoted?.replaceAll("''", "'") ?? plain;
        const as = name === undefined ? undefined : renames.get(name.toLowerCase());
        return as === undefined ? match : `'${as.replaceAll("'", "''")}'`;
      });
