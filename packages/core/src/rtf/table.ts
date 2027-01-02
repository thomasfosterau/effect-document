/**
 * RTF rows as a `Table`. RTF has no table grid: each row gives the right edge
 * of each of its cells, so the columns are the distinct edges of all the rows,
 * and a cell that ends some edges further on spans them.
 */

import * as Option from "effect/Option";
import { type Block, ColSpec, Table, TableCell, TableRow } from "../schema/index.ts";

/** An alignment a paragraph sets. `\ql` is the default, and written by most programs on every paragraph. */
export type Align = "right" | "center";

/** Whether a cell starts a merge or continues one (`\clmgf` and `\clmrg`, `\clvmgf` and `\clvmrg`). */
type Merge = "none" | "first" | "continue";

/** A cell as its row's properties define it, up to its `\cellx`. */
export interface CellDefinition {
  /** Its right edge, in twips. */
  right: number;
  /** Whether its width is left to its content (`\clftsWidth1`). */
  fitted: boolean;
  across: Merge;
  down: Merge;
}

/** A row's properties, from its `\trowd` on. */
export interface RowDefinition {
  left: number;
  /** Repeated on each page (`\trhdr`). */
  header: boolean;
  readonly cells: Array<CellDefinition>;
}

/** What a cell holds, and the alignment its paragraphs share. */
export interface CellContent {
  readonly blocks: ReadonlyArray<Block>;
  readonly align: Option.Option<Align>;
}

/** A row that has ended: its properties, and its cells in order. */
export interface RowContent {
  readonly definition: RowDefinition;
  readonly cells: ReadonlyArray<CellContent>;
}

/** Edges this near (a point, in twips) are one: programs round them differently from row to row. */
const TOLERANCE = 20;

/** Beyond this many columns (Word takes 63) the edges are taken as noise. */
const MAX_COLUMNS = 1000;

/** The columns a table's edges make. */
interface Grid {
  /** Each column's right edge. */
  readonly edges: ReadonlyArray<number>;
  /** The column that ends at an edge a row gives. */
  readonly columnAt: ReadonlyMap<number, number>;
}

/** Whether a row's properties define every cell it has, each to the right of the one before. */
const isDefined = ({ definition, cells }: RowContent): boolean =>
  definition.cells.length >= cells.length &&
  definition.cells.every(
    ({ right }, index) => right > (definition.cells[index - 1]?.right ?? definition.left),
  );

/** The grid of `rows`; none when a row's edges can't be used, and its cells can only be counted. */
const gridOf = (rows: ReadonlyArray<RowContent>): Option.Option<Grid> => {
  if (!rows.every(isDefined)) return Option.none();
  const rights = rows.flatMap(({ definition }) => definition.cells.map(({ right }) => right));
  const edges: Array<number> = [];
  const columnAt = new Map<number, number>();
  for (const right of rights.toSorted((left, other) => left - other)) {
    const last = edges.at(-1);
    if (last === undefined || right - last > TOLERANCE) edges.push(right);
    columnAt.set(right, edges.length - 1);
  }
  return edges.length > MAX_COLUMNS ? Option.none() : Option.some({ edges, columnAt });
};

/** A cell on the grid. */
interface PlacedCell {
  readonly column: number;
  colSpan: number;
  rowSpan: number;
  readonly down: Merge;
  blocks: ReadonlyArray<Block>;
  readonly align: Option.Option<Align>;
}

const blankCell = (colSpan: number): PlacedCell => ({
  column: 0,
  colSpan,
  rowSpan: 1,
  down: "none",
  blocks: [],
  align: Option.none(),
});

/** A row's cells on the grid, each one merged into its neighbour joined to it. */
const placeRow = ({ definition, cells }: RowContent, grid: Option.Option<Grid>): PlacedCell[] => {
  // the columns an indented row leaves out
  let next = Option.match(grid, {
    onNone: () => 0,
    onSome: ({ edges }) => {
      const first = edges.findIndex((edge) => edge > definition.left + TOLERANCE);
      return Math.max(0, first);
    },
  });
  const placed = next === 0 ? [] : [blankCell(next)];
  cells.forEach(({ blocks, align }, index) => {
    const own = definition.cells[index];
    const last = Option.flatMap(grid, ({ columnAt }) =>
      Option.fromUndefinedOr(own === undefined ? undefined : columnAt.get(own.right)),
    );
    const colSpan = Math.max(1, Option.getOrElse(last, () => next) + 1 - next);
    const before = placed.at(-1);
    if (own?.across === "continue" && index > 0 && before !== undefined) {
      before.colSpan += colSpan;
      before.blocks = [...before.blocks, ...blocks];
    } else {
      const down = own?.down ?? "none";
      placed.push({ column: next, colSpan, rowSpan: 1, down, blocks, align });
    }
    next += colSpan;
  });
  return placed;
};

/** Join each cell that continues the one above it (of the same width) to that one. */
const mergeDown = (rows: ReadonlyArray<ReadonlyArray<PlacedCell>>): PlacedCell[][] => {
  // the merged cell that reached the row above, by its first column
  let open = new Map<number, PlacedCell>();
  return rows.map((row) => {
    const above = open;
    open = new Map();
    return row.filter((cell) => {
      const upper = above.get(cell.column);
      const continues = cell.down === "continue" && upper?.colSpan === cell.colSpan;
      if (continues) {
        upper.rowSpan += 1;
        upper.blocks = [...upper.blocks, ...cell.blocks];
      }
      if (cell.down !== "none") open.set(cell.column, continues ? upper : cell);
      return !continues;
    });
  });
};

/** The columns with a cell of their own that leaves its width to its content. */
const fittedColumns = (rows: ReadonlyArray<RowContent>, { columnAt }: Grid): ReadonlySet<number> =>
  new Set(
    rows.flatMap(({ definition }) =>
      definition.cells.flatMap(({ fitted, right }, index) => {
        const column = columnAt.get(right) ?? 0;
        const before = columnAt.get(definition.cells[index - 1]?.right ?? Number.NaN) ?? -1;
        return fitted && column === before + 1 ? [column] : [];
      }),
    ),
  );

/** Each column's width, as a fraction of `textWidth`. */
const columnWidths = (
  rows: ReadonlyArray<RowContent>,
  grid: Grid,
  textWidth: number,
): ReadonlyArray<Option.Option<number>> => {
  const fitted = fittedColumns(rows, grid);
  const start = rows.reduce(
    (least, { definition }) => Math.min(least, definition.left),
    Number.POSITIVE_INFINITY,
  );
  return grid.edges.map((edge, column) =>
    fitted.has(column)
      ? Option.none()
      : Option.some(
          Math.round(((edge - (grid.edges[column - 1] ?? start)) / textWidth) * 1000) / 1000,
        ),
  );
};

/** The alignment all the cells in each column of `rows` have, for the columns where they agree on one. */
const columnAligns = (
  rows: ReadonlyArray<ReadonlyArray<PlacedCell>>,
): ReadonlyMap<number, Align> => {
  const aligns = new Map<number, Option.Option<Align>>();
  rows.flat().forEach(({ column, colSpan, align }) => {
    if (colSpan > 1) return;
    const seen = aligns.get(column);
    const agrees = seen === undefined || Option.getOrNull(seen) === Option.getOrNull(align);
    aligns.set(column, agrees ? align : Option.none());
  });
  return new Map(
    Array.from(aligns).flatMap(([column, align]) =>
      Option.toArray(Option.map(align, (value) => [column, value] as const)),
    ),
  );
};

const spanOf = (count: number): Option.Option<number> =>
  count > 1 ? Option.some(count) : Option.none();

/** The rows of a table, in the order they ended, as a `Table`; widths are measured against `textWidth`. */
export const tableOf = (
  rows: ReadonlyArray<RowContent>,
  caption: Table["caption"],
  textWidth: number,
): Table => {
  const grid = gridOf(rows);
  const placed = mergeDown(rows.map((row) => placeRow(row, grid)));
  const body = rows.findIndex(({ definition }) => !definition.header);
  const headed = body === -1 ? rows.length : body;
  const aligns = columnAligns(headed === rows.length ? placed : placed.slice(headed));
  const widths = Option.match(grid, {
    onNone: () => [],
    onSome: (found) => columnWidths(rows, found, textWidth),
  });
  const count = Array.from(aligns.keys()).reduce(
    (most, column) => Math.max(most, column + 1),
    widths.length,
  );
  const colSpecs = Array.from(
    { length: count },
    (_, index) =>
      new ColSpec({
        align: Option.fromUndefinedOr(aligns.get(index)),
        width: widths[index] ?? Option.none(),
      }),
  );
  const cellOf = ({ column, colSpan, rowSpan, blocks, align }: PlacedCell) => {
    const shared = aligns.get(column);
    const own = Option.getOrElse(align, () => "left" as const);
    return new TableCell({
      align: own === (shared ?? "left") ? Option.none() : Option.some(own),
      rowSpan: spanOf(rowSpan),
      colSpan: spanOf(colSpan),
      content: blocks,
    });
  };
  const tableRows = placed.map((cells) => new TableRow({ cells: cells.map(cellOf) }));
  return new Table({
    caption,
    colSpecs: colSpecs.some(({ align, width }) => Option.isSome(align) || Option.isSome(width))
      ? colSpecs
      : [],
    head: tableRows.slice(0, headed),
    body: tableRows.slice(headed),
    foot: [],
  });
};
