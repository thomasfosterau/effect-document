/**
 * A worksheet's layout: its column widths and hidden columns
 * (`<cols>`) and merged ranges (`<mergeCells>`), read from the parsed part and written around its
 * `sheetData`. Both are per sheet, a handful of elements, so they are read
 * from the element tree on both of the reader's paths.
 */

import * as Array from "effect/Array";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  MergeRange,
  rowIndexes,
  SheetColumn,
  type SheetVisibility,
  type Style,
  withSheetLayout,
  type Worksheet,
} from "../../schema/index.ts";
import { parseA1Range, toA1 } from "./a1.ts";
import type { CellStyles } from "./styles.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";

/** The most columns a worksheet has (`XFD`): a `<col>` range is cut there. */
export const MAX_COLUMNS = 16_384;

/** What a `<col>` sets that the schema keeps: a width, a style and whether the columns are hidden. */
interface ColumnLook<S> {
  readonly width: Option.Option<number>;
  readonly hidden: boolean;
  readonly style: S;
}

/** A `<col>` element's range and what it sets, 0-based and inclusive. */
interface ColumnSpan<S> extends ColumnLook<S> {
  readonly from: number;
  readonly to: number;
  /** Whether the width is only what the content needs, not one the document sets. */
  readonly fitted: boolean;
}

/** A `<col>` as read, and as written (its style a `cellXfs` index, 0 for none). */
type ReadSpan = ColumnSpan<Option.Option<Style>>;
type WrittenSpan = ColumnSpan<number>;

/** Whether `width` is one a column can have: positive and finite. */
const isWidth = (width: number): boolean => width > 0 && Number.isFinite(width);

/** Whether an OOXML boolean attribute's value is true (`"1"` or `"true"`). */
const isTrue = (value: string): boolean => value === "1" || value === "true";

/**
 * A `<col>`'s span when it has a range within the sheet's columns and sets a
 * positive width or a style or hides its columns; otherwise none. A width marked as fitted
 * to the content (`bestFit`) and not as set (`customWidth`) is not one it sets.
 */
const spanOf = (col: XmlElement, styles: CellStyles): ReadonlyArray<ReadSpan> => {
  const min = Number(getAttr(col, "min"));
  const max = Number(getAttr(col, "max"));
  const width = Number(getAttr(col, "width"));
  const hidden = isTrue(getAttr(col, "hidden") ?? "");
  const fitted =
    isTrue(getAttr(col, "bestFit") ?? "") && !isTrue(getAttr(col, "customWidth") ?? "");
  const look = {
    width: isWidth(width) && !fitted ? Option.some(width) : Option.none(),
    hidden,
    fitted,
    style: Option.flatMap(
      Option.fromUndefinedOr(styles.looks[Number(getAttr(col, "style") ?? 0)]),
      (cell) => cell.style,
    ),
  };
  return Number.isInteger(min) &&
    Number.isInteger(max) &&
    min >= 1 &&
    max >= min &&
    (Option.isSome(look.width) || Option.isSome(look.style) || hidden)
    ? [{ from: min - 1, to: Math.min(max, MAX_COLUMNS) - 1, ...look }]
    : [];
};

/** A column no `<col>` sets anything for. */
const NO_LOOK: ColumnLook<Option.Option<Style>> = {
  width: Option.none(),
  hidden: false,
  style: Option.none(),
};

/** A column as the schema holds it: its width and style, and `hidden` only when it is. */
const columnOf = (look: ColumnLook<Option.Option<Style>>): SheetColumn =>
  new SheetColumn({
    width: look.width,
    style: look.style,
    hidden: look.hidden ? Option.some(true) : Option.none(),
  });

/**
 * A worksheet's columns, one `SheetColumn` per column up to the last a
 * `<col>` gives a width or a style or hides (the width in characters of the
 * default font, as `col/@width` has it); none when no `<col>` does any. A
 * column no `<col>` covers is a `SheetColumn` with none of them.
 */
const readColumns = (root: XmlElement, styles: CellStyles): ReadonlyArray<SheetColumn> => {
  const cols = findChild(root, "cols");
  const spans =
    cols === undefined ? [] : findChildren(cols, "col").flatMap((col) => spanOf(col, styles));
  if (Array.isReadonlyArrayEmpty(spans)) return [];
  // each column's last span, by its position in `spans` (-1 for none), as a
  // later <col> over a column wins
  const owner = Array.makeBy(Math.max(...spans.map((span) => span.to)) + 1, () => -1);
  spans.forEach(({ from, to }, index) => {
    owner.fill(index, from, to + 1);
  });
  return owner.map((position) => columnOf(spans[position] ?? NO_LOOK));
};

/**
 * A worksheet's merged ranges, in the order `<mergeCells>` lists them; a
 * failure naming the first `ref` that is not an A1 range (Excel refuses such a
 * file too).
 */
const readMerges = (root: XmlElement): Result.Result<ReadonlyArray<MergeRange>, string> => {
  const merges = findChild(root, "mergeCells");
  const refs = merges === undefined ? [] : findChildren(merges, "mergeCell");
  return Result.all(
    refs.map((el) => {
      const ref = getAttr(el, "ref") ?? "";
      return Option.match(parseA1Range(ref), {
        onNone: () => Result.fail(`a merged range whose ref is not an A1 range: "${ref}"`),
        onSome: ({ start, end }) =>
          Result.succeed(
            new MergeRange({
              fromRow: Math.min(start.row, end.row),
              fromCol: Math.min(start.col, end.col),
              toRow: Math.max(start.row, end.row),
              toCol: Math.max(start.col, end.col),
            }),
          ),
      });
    }),
  );
};

/**
 * The merges that start at or above row `lastRow`, each cut to end there: what
 * a preview read (`maxRows`) keeps of a sheet's merges, so a truncated sheet
 * holds no range over rows it doesn't have. None when `lastRow` is -1 (no rows).
 */
const mergesWithin = (
  merges: ReadonlyArray<MergeRange>,
  lastRow: number,
): ReadonlyArray<MergeRange> =>
  merges.flatMap((merge) =>
    merge.fromRow > lastRow
      ? []
      : merge.toRow <= lastRow
        ? [merge]
        : [
            new MergeRange({
              fromRow: merge.fromRow,
              fromCol: merge.fromCol,
              toRow: lastRow,
              toCol: merge.toCol,
            }),
          ],
  );

/** A merged range's A1 reference, or why it has none (a corner that is not a cell position, or corners out of order). */
const mergeRef = (mergeRange: MergeRange): Result.Result<string, string> => {
  const corners = [mergeRange.fromRow, mergeRange.fromCol, mergeRange.toRow, mergeRange.toCol];
  if (!corners.every((corner) => Number.isInteger(corner) && corner >= 0))
    return Result.fail("a merged range's corners must be non-negative integers");
  if (mergeRange.toRow < mergeRange.fromRow || mergeRange.toCol < mergeRange.fromCol)
    return Result.fail("a merged range must end at or after where it starts");
  if (mergeRange.toCol >= MAX_COLUMNS)
    return Result.fail(`a merged range must end within the sheet's ${MAX_COLUMNS} columns`);
  return Result.succeed(
    `${toA1(mergeRange.fromCol, mergeRange.fromRow)}:${toA1(mergeRange.toCol, mergeRange.toRow)}`,
  );
};

/** `<mergeCells>` for `merges`, or nothing for none; a failure for a range that has no A1 reference. */
export const mergeCellsXml = (merges: ReadonlyArray<MergeRange>): Result.Result<string, string> =>
  Array.isReadonlyArrayEmpty(merges)
    ? Result.succeed("")
    : Result.map(
        Result.all(merges.map(mergeRef)),
        (refs) =>
          `<mergeCells count="${refs.length}">${refs.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`,
      );

/**
 * Consecutive columns of one width, style and visibility, as one `<col>`:
 * 0-based and inclusive. A column with none of them is in none.
 */
const runsOf = (
  columns: ReadonlyArray<Option.Option<SheetColumn>>,
  fits: ReadonlyMap<number, number>,
  styleOf: (column: SheetColumn) => number,
): ReadonlyArray<WrittenSpan> =>
  columns.reduce<Array<WrittenSpan>>((runs, column, index) => {
    const own = Option.filter(
      Option.flatMap(column, (sheetColumn) => sheetColumn.width),
      isWidth,
    );
    const width = Option.orElse(own, () => Option.fromUndefinedOr(fits.get(index)));
    const fitted = Option.isNone(own) && Option.isSome(width);
    const hidden = Option.exists(column, (sheetColumn) =>
      Option.contains(sheetColumn.hidden, true),
    );
    const style = Option.match(column, { onNone: () => 0, onSome: styleOf });
    if (Option.isNone(width) && !hidden && style === 0) return runs;
    const last = runs.at(-1);
    if (
      last !== undefined &&
      last.to === index - 1 &&
      Equal.equals(last.width, width) &&
      last.hidden === hidden &&
      last.style === style &&
      last.fitted === fitted
    )
      runs[runs.length - 1] = { ...last, to: index };
    else runs.push({ from: index, to: index, width, hidden, fitted, style });
    return runs;
  }, []);

/** A `<col>` for a run of columns: its width (a custom one, or one fitted to the content), style and whether they are hidden. */
const colXml = ({ from, to, width, hidden, fitted, style }: WrittenSpan): string =>
  `<col min="${from + 1}" max="${to + 1}"${Option.match(width, {
    onNone: () => "",
    onSome: (weight) => ` width="${weight}" ${fitted ? "bestFit" : "customWidth"}="1"`,
  })}${style === 0 ? "" : ` style="${style}"`}${hidden ? ' hidden="1"' : ""}/>`;

/**
 * `<cols>` for the columns that have a width or a style or are hidden,
 * consecutive columns alike as one `<col>` (as Excel writes them), or nothing
 * when none is any. `styleOf` gives a column's `cellXfs` index. `fits` are the widths the content of some columns needs (more than
 * the default), used where the document sets none.
 * Columns past {@link MAX_COLUMNS} are not written: a sheet has no such column.
 */
export const colsXml = (
  columns: ReadonlyArray<SheetColumn>,
  fits: ReadonlyMap<number, number>,
  styleOf: (column: SheetColumn) => number,
): string => {
  const count = Math.min(
    Math.max(columns.length, ...globalThis.Array.from(fits.keys(), (index) => index + 1)),
    MAX_COLUMNS,
  );
  const runs =
    count === 0
      ? []
      : runsOf(
          Array.makeBy(count, (index) => Array.get(columns, index)),
          fits,
          styleOf,
        );
  return Array.isReadonlyArrayEmpty(runs) ? "" : `<cols>${runs.map(colXml).join("")}</cols>`;
};

/**
 * `sheet` (its rows already read) with the layout its part's `root` declares
 * (its columns and merged ranges) and the `visibility` the workbook gives it,
 * set without checking the rows again. A
 * `truncated` sheet (a preview read, `maxRows`) keeps only the merges over the
 * rows it kept ({@link mergesWithin}). A failure names a merge `ref` that is not
 * an A1 range.
 */
export const withLayoutOf = (
  sheet: Worksheet,
  root: XmlElement,
  truncated: boolean,
  visibility: Option.Option<SheetVisibility>,
  styles: CellStyles,
): Result.Result<Worksheet, string> =>
  Result.map(readMerges(root), (merges) => {
    const columns = readColumns(root, styles);
    const kept = truncated ? mergesWithin(merges, rowIndexes(sheet).at(-1) ?? -1) : merges;
    return Array.isReadonlyArrayEmpty(columns) &&
      Array.isReadonlyArrayEmpty(kept) &&
      Option.isNone(visibility)
      ? sheet
      : withSheetLayout(sheet, columns, kept, Option.getOrUndefined(visibility));
  });
