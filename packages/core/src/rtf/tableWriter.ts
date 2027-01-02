/** Tables as RTF rows. The caller renders the blocks of a cell. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Block,
  type PlacedCell,
  type Table,
  type TableCell,
  tableGrid,
} from "../schema/index.ts";

/** How a table is written: how deep it is, and how wide the text is, in twips. */
interface TableLayout {
  /** 1 for a table of the document, 2 for one in its cells, and so on. */
  readonly depth: number;
  /** How far it is indented. */
  readonly left: number;
  readonly textWidth: number;
  readonly eol: string;
  /** A cell's paragraphs, the last ended by `mark`, each with the alignment word `align`. */
  readonly content: (blocks: ReadonlyArray<Block>, align: string, mark: string) => string;
}

/** The narrowest column written, in twips: a reader may take nearer edges for one. */
const NARROWEST = 60;

const BORDERS = ["t", "l", "b", "r"].map((side) => `\\clbrdr${side}\\brdrs\\brdrw10`).join("");

/** A cell's alignment as a control word; empty for the default. */
const alignWord = (align: TableCell["align"]): Option.Option<string> =>
  Option.flatMap(align, (name) =>
    name === "center"
      ? Option.some("\\qc")
      : name === "right"
        ? Option.some("\\qr")
        : name === "left"
          ? Option.some("\\ql")
          : Option.none(),
  );

/** The words that join a cell's parts, each column and row it spans being a cell of its own. */
const mergeWords = ({ column, colSpan, rowSpan }: PlacedCell, at: number, first: boolean): string =>
  (colSpan === 1 ? "" : at === column ? "\\clmgf" : "\\clmrg") +
  (rowSpan === 1 ? "" : first ? "\\clvmgf" : "\\clvmrg");

/** A table's rows, without its caption. */
export const renderTable = (table: Table, layout: TableLayout): string => {
  const { depth, left, textWidth, eol, content } = layout;
  const grid = tableGrid(table);
  const count = grid.reduce(
    (most, row) =>
      row.reduce((widest, { column, colSpan }) => Math.max(widest, column + colSpan), most),
    1,
  );
  const share = Math.max(NARROWEST, Math.round(textWidth / count));
  let edge = left;
  const columns = Array.from({ length: count }, (_, index) => {
    const spec = Option.fromUndefinedOr(table.colSpecs[index]);
    const width = Option.filter(
      Option.flatMap(spec, (colSpec) => colSpec.width),
      (fraction) => fraction > 0,
    );
    edge += Option.match(width, {
      onNone: () => share,
      onSome: (fraction) => Math.max(NARROWEST, Math.round(fraction * textWidth)),
    });
    return {
      align: Option.flatMap(spec, (colSpec) => colSpec.align),
      // 1 leaves the width to the content
      cellx: `${Option.isNone(width) ? "\\clftsWidth1" : ""}\\cellx${edge}`,
    };
  });
  const mark = depth === 1 ? "\\cell" : "\\nestcell";
  // by column, the cell that covers it and the row that one ends before
  const open: Array<{ readonly placed: PlacedCell; readonly end: number }> = [];
  return grid
    .map((row, index) => {
      const own = new Set(row);
      for (const placed of row)
        for (let at = placed.column; at < placed.column + placed.colSpan; at++)
          open[at] = { placed, end: index + placed.rowSpan };
      const covering = columns.map((_, at) =>
        Option.fromUndefinedOr(open[at]).pipe(
          Option.filter(({ end }) => end > index),
          Option.map(({ placed }) => placed),
        ),
      );
      // a row ends with its last cell, and has at least one
      const used = covering.slice(0, Math.max(1, covering.findLastIndex(Option.isSome) + 1));
      const cells = used.map((cell, at) => {
        const placed = Option.filter(cell, (found) => found.column === at && own.has(found));
        const align = Option.flatMap(placed, (found) => alignWord(found.cell.align)).pipe(
          Option.orElse(() => alignWord(columns[at]?.align ?? Option.none())),
          Option.getOrElse(() => ""),
        );
        const blocks = Option.match(placed, {
          onNone: () => [],
          onSome: (found) => found.cell.content,
        });
        return content(blocks, align, mark);
      });
      const definition =
        `\\trowd\\trgaph108\\trleft${left}${index < table.head.length ? "\\trhdr" : ""}` +
        used
          .map((cell, at) => {
            const merge = Option.match(cell, {
              onNone: () => "",
              onSome: (found) => mergeWords(found, at, own.has(found)),
            });
            return `${merge}${BORDERS}${columns[at]?.cellx ?? ""}`;
          })
          .join("");
      if (depth > 1)
        return `${cells.join("")}{\\*\\nesttableprops${definition}\\nestrow}{\\nonesttables\\par}${eol}`;
      // a table in a cell sets properties of its own, so they are said again
      const nested = row.some(({ cell }) =>
        cell.content.some((block) => Predicate.isTagged(block, "Table")),
      );
      return `${definition}${eol}${cells.join("")}${nested ? definition : ""}\\row${eol}`;
    })
    .join("");
};
