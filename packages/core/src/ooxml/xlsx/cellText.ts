/**
 * The typed cell a SpreadsheetML `<c>` holds, from the texts of its parts:
 * what the XLSX reader's tree path (`spreadsheetMlToCell`) and its
 * `sheetData` scanner share, so both type cells alike. Not part of the XLSX
 * entry (only `decodeXstring` is, through `cellTypes.ts`).
 */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { cell, type CellRichText, type SheetCell } from "../../schema/index.ts";

/** A shared string: its text, or a `CellRichText` for an `<si>` of formatted runs. */
export type SharedString = string | CellRichText;

/**
 * Decode SpreadsheetML's `_xHHHH_` escapes (ST_Xstring), which carry
 * characters XML 1.0 can't (control characters, lone surrogates). `_x005F_`
 * escapes a literal underscore, so `_x005F_x0041_` decodes to `_x0041_`.
 */
export const decodeXstring = (text: string): string =>
  text.includes("_x")
    ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
    : text;

/**
 * The typed cell a SpreadsheetML `<c>` without a formula holds, from its type
 * (the `t` attribute, `"n"` when absent), the text of its `<v>` and the text
 * of its `<is>` (each none when the cell has none). The XLSX reader's
 * tree path and its `sheetData` scanner both read cells through this.
 */
export const cellOfText = (
  type: string,
  option: Option.Option<string>,
  inline: Option.Option<string>,
  sharedStrings: ReadonlyArray<SharedString>,
): SheetCell => {
  if (type === "inlineStr") return Option.match(inline, { onNone: cell.blank, onSome: cell.text });
  const read = HashMap.get(CELL_READERS, type);
  return Option.isSome(read) ? read.value(option, sharedStrings) : numberCell(option);
};

type CellReader = (
  v: Option.Option<string>,
  sharedStrings: ReadonlyArray<SharedString>,
) => SheetCell;

/** A cell whose `<v>`, when present, maps to a cell through `f`. */
const valued =
  (transform: (v: string) => SheetCell): CellReader =>
  (option) =>
    Option.match(option, { onNone: cell.blank, onSome: transform });

/** A numeric cell (`t="n"`, the default). */
const numberCell = (option: Option.Option<string>): SheetCell =>
  Option.match(
    Option.filter(option, (text) => text.trim() !== ""),
    {
      onNone: cell.blank,
      onSome: (text) => {
        const num = Number(text);
        return Number.isFinite(num) ? cell.number(num) : cell.text(text);
      },
    },
  );

/** The readers for each `t` cell type other than the numeric default and `inlineStr`. */
const CELL_READERS = HashMap.make<ReadonlyArray<readonly [string, CellReader]>>(
  [
    "s",
    (option, sharedStrings) =>
      Option.match(
        Option.flatMap(option, (text) => Array.get(sharedStrings, Number.parseInt(text, 10))),
        {
          onNone: cell.blank,
          onSome: (entry) => (Predicate.isString(entry) ? cell.text(entry) : entry),
        },
      ),
  ],
  ["str", valued((value) => cell.text(decodeXstring(value)))],
  ["b", valued((value) => cell.boolean(value.trim() === "1"))],
  ["e", valued((value) => cell.error(value))],
  [
    // An ISO 8601 date (Strict files and some producers).
    "d",
    (option) =>
      Option.match(
        Option.filter(option, (text) => text.trim() !== ""),
        {
          onNone: cell.blank,
          onSome: (text) => {
            // oxlint-disable-next-line effect/use-clock-service -- parses the cell's date, never reads the clock
            const date = new Date(text.trim());
            return Number.isNaN(date.getTime()) ? cell.text(text) : cell.date(date);
          },
        },
      ),
  ],
);
