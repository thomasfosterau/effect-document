/**
 * The tabular regions of a document: every worksheet and every prose
 * table, wherever it sits, each with a stable locator, its name or caption,
 * its size and a header guess, and prose tables flattened to a text grid,
 * so an import step can list them and let a user pick one.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Block, Shape, Table, TableCell, Worksheet } from "./ast.ts";
import type { Document } from "./document.ts";
import { blocksToText, inlinesToText } from "./document.ts";
import { rowCellsOf, sheetExtent } from "./sheet.ts";
import { cellNode } from "./trusted.ts";

/**
 * Where a region is in its document, as a loss entry's path is:
 * block indexes from the top, then list-item, slide, shape and table-cell
 * indexes, and parts such as `"caption"` or `"body"`. Stable for an unchanged
 * document, so a caller can keep it and find the region again.
 */
export type TableLocator = ReadonlyArray<number | string>;

/** A merged cell of a prose table: its top-left position and how far it spans. */
export interface CellSpan {
  readonly row: number;
  readonly column: number;
  readonly rowSpan: number;
  readonly colSpan: number;
}

/** A worksheet, as a candidate table. */
export interface WorksheetRegion {
  readonly _tag: "WorksheetRegion";
  readonly locator: TableLocator;
  /** The sheet's name. */
  readonly name: string;
  /** One past the last row index, and one past the rightmost column (`sheetExtent`). */
  readonly rows: number;
  readonly columns: number;
  /**
   * Whether the first row looks like a header: every cell in it is text, and
   * some column below it holds a number, boolean or date (the CSV reader's
   * rule). A heuristic for a UI's default, which the user may override.
   */
  readonly headerRow: boolean;
  /** The worksheet itself, for reading its cells. */
  readonly worksheet: Worksheet;
}

/** A prose table (or a slide's table shape), as a candidate table. */
export interface ProseTableRegion {
  readonly _tag: "ProseTableRegion";
  readonly locator: TableLocator;
  /** The caption's text, if it has one. */
  readonly caption: Option.Option<string>;
  readonly rows: number;
  readonly columns: number;
  /** How many of the first rows are the table's head (`Table.head`), the header a table declares. */
  readonly headerRows: number;
  /**
   * Every row's cells as text, `rows` by `columns`: a merged cell's text sits
   * at its top-left position and the positions it covers are empty strings.
   */
  readonly cells: ReadonlyArray<ReadonlyArray<string>>;
  /** The merged cells, so a caller can tell a covered position from an empty cell. */
  readonly spans: ReadonlyArray<CellSpan>;
  /** The table itself. */
  readonly table: Table;
}

/** One tabular region of a document: a worksheet or a prose table. */
export type TableRegion = WorksheetRegion | ProseTableRegion;

/** The most columns a cell spans, HTML's limit: a made-up span would fill the memory. */
const MAX_COL_SPAN = 1000;

/** A cell's span along one axis: a positive whole number, 1 when absent or invalid. */
const spanOf = (span: Option.Option<number>): number =>
  Option.getOrElse(
    Option.filter(span, (n) => Number.isInteger(n) && n > 1),
    () => 1,
  );

/** A prose table's cell on the table's grid: its first column, and the rows and columns it covers. */
export interface PlacedCell {
  readonly cell: TableCell;
  readonly column: number;
  /** At least 1, and within the table's rows. */
  readonly rowSpan: number;
  /** At least 1, and clear of the cells that span into the row from above. */
  readonly colSpan: number;
}

/**
 * The cells of a prose table's rows (head, body and foot together), each placed
 * in the first column no merged cell of an earlier row covers.
 *
 * @example
 * ```ts
 * import { table, tableGrid } from "@thomasfosterau/effect-document"
 *
 * tableGrid(table({ rows: [[[], []]] })).map((row) => row.map((c) => c.column)) // [[0, 1]]
 * ```
 */
export const tableGrid = (table: Table): ReadonlyArray<ReadonlyArray<PlacedCell>> => {
  const rows = [...table.head, ...table.body, ...table.foot];
  // by column, the first row no cell met so far covers
  const free: Array<number> = [];
  return rows.map((row, r) => {
    const isFree = (column: number) => (free[column] ?? 0) <= r;
    let column = 0;
    return row.cells.map((cell) => {
      while (!isFree(column)) column += 1;
      const at = column;
      const rowSpan = Math.min(spanOf(cell.rowSpan), rows.length - r);
      const end = at + Math.min(spanOf(cell.colSpan), MAX_COL_SPAN);
      do {
        free[column] = r + rowSpan;
        column += 1;
      } while (column < end && isFree(column));
      return { cell, column: at, rowSpan, colSpan: column - at };
    });
  });
};

/**
 * The text of a prose table's cells by row and column: a merged cell's at its
 * top-left position, the other positions it covers being empty. A row ends
 * with its last cell.
 */
export const tableText = (table: Table): ReadonlyArray<ReadonlyArray<string>> => {
  const grid = tableGrid(table);
  const lines = grid.map((): Array<string> => []);
  grid.forEach((row, r) =>
    row.forEach(({ cell, column, rowSpan, colSpan }) => {
      lines.slice(r, r + rowSpan).forEach((line) => {
        // the positions no cell takes are holes until the end
        for (let c = column; c < column + colSpan; c++) line[c] = "";
      });
      lines[r]![column] = blocksToText(cell.content);
    }),
  );
  return lines.map((line) => Array.from(line, (text) => text ?? ""));
};

/** A prose table as a region. */
const tableRegion = (table: Table, locator: TableLocator): ProseTableRegion => {
  const text = tableText(table);
  const width = text.reduce((m, row) => Math.max(m, row.length), 0);
  return {
    _tag: "ProseTableRegion",
    locator,
    caption: Option.map(table.caption, inlinesToText),
    rows: text.length,
    columns: Math.max(width, table.colSpecs.length),
    headerRows: table.head.length,
    cells: text.map((row) => Arr.makeBy(width, (c) => row[c] ?? "")),
    spans: tableGrid(table).flatMap((cells, row) =>
      cells
        .filter(({ rowSpan, colSpan }) => rowSpan > 1 || colSpan > 1)
        .map(({ column, rowSpan, colSpan }) => ({ row, column, rowSpan, colSpan })),
    ),
    table,
  };
};

/** The header-sniffing rule over a worksheet's first two rows' worth of cells. */
const hasHeaderRow = (ws: Worksheet): boolean => {
  const [first, ...rest] = ws.rows;
  if (first === undefined || Arr.isReadonlyArrayEmpty(rest)) return false;
  const head = rowCellsOf(first).map(cellNode);
  if (head.some((c) => c === undefined || !Predicate.isTagged(c, "CellText"))) return false;
  return rest.some((row) =>
    rowCellsOf(row).some((position) => {
      const c = cellNode(position);
      return (
        c !== undefined &&
        (Predicate.isTagged(c, "CellNumber") ||
          Predicate.isTagged(c, "CellBoolean") ||
          Predicate.isTagged(c, "CellDate"))
      );
    }),
  );
};

/** A worksheet as a region. */
const worksheetRegion = (ws: Worksheet, locator: TableLocator): WorksheetRegion => {
  const { rows, columns } = sheetExtent(ws);
  return {
    _tag: "WorksheetRegion",
    locator,
    name: ws.name,
    rows,
    columns,
    headerRow: hasHeaderRow(ws),
    worksheet: ws,
  };
};

type Work =
  | { readonly k: "blocks"; readonly blocks: ReadonlyArray<Block>; readonly at: TableLocator }
  | { readonly k: "shapes"; readonly shapes: ReadonlyArray<Shape>; readonly at: TableLocator };

/** The child block lists of a block that holds blocks, with the segments that locate them. */
const childBlocks = (
  b: Block,
): ReadonlyArray<readonly [ReadonlyArray<number | string>, ReadonlyArray<Block>]> => {
  if (Predicate.isTagged(b, "BlockQuote") || Predicate.isTagged(b, "Div")) return [[[], b.content]];
  if (Predicate.isTagged(b, "Figure"))
    return [
      [["caption"], b.caption],
      [[], b.content],
    ];
  if (Predicate.isTagged(b, "BulletList") || Predicate.isTagged(b, "OrderedList"))
    return b.items.map((item, i) => [[i], item]);
  if (Predicate.isTagged(b, "DefinitionList"))
    return b.items.flatMap((item, i) => item.definitions.map((d, j) => [[i, j], d] as const));
  return [];
};

/**
 * Every tabular region of `doc`, in document order: each `Worksheet`,
 * each prose `Table` (inside quotes, `Div`s, `Figure`s, list items and other
 * tables' cells too) and each slide's table shape. The walk keeps its own
 * stack, so a deeply nested document can't overflow the call stack.
 *
 * ```ts
 * const regions = candidateTables(doc);
 * regions.map((r) => (r._tag === "WorksheetRegion" ? r.name : Option.getOrElse(r.caption, () => "")));
 * ```
 */
export const candidateTables = (doc: Document): ReadonlyArray<TableRegion> => {
  const out: Array<TableRegion> = [];
  /** Record a prose table at `here`, and queue its cells' blocks, which may hold more tables. */
  const visitTable = (table: Table, here: TableLocator, next: Array<Work>): void => {
    out.push(tableRegion(table, here));
    const sections = [
      ["head", table.head],
      ["body", table.body],
      ["foot", table.foot],
    ] as const;
    sections.forEach(([part, rows]) =>
      rows.forEach((row, r) =>
        row.cells.forEach((cell, c) =>
          next.push({ k: "blocks", blocks: cell.content, at: [...here, part, r, c] }),
        ),
      ),
    );
  };
  // a stack popped from the end, so children are pushed in reverse to keep document order
  const stack: Array<Work> = [{ k: "blocks", blocks: doc.blocks, at: [] }];
  for (let work = stack.pop(); work !== undefined; work = stack.pop()) {
    const next: Array<Work> = [];
    if (work.k === "shapes") {
      const { at } = work;
      work.shapes.forEach((shape, k) => {
        if (Predicate.isTagged(shape, "TableShape")) visitTable(shape.table, [...at, k], next);
        else if (Predicate.isTagged(shape, "TextBox") || Predicate.isTagged(shape, "Placeholder"))
          next.push({ k: "blocks", blocks: shape.content, at: [...at, k] });
      });
    } else {
      const { at } = work;
      work.blocks.forEach((b, i) => {
        const here = [...at, i];
        if (Predicate.isTagged(b, "Worksheet")) out.push(worksheetRegion(b, here));
        else if (Predicate.isTagged(b, "Table")) visitTable(b, here, next);
        else if (Predicate.isTagged(b, "SlideShow"))
          b.slides.forEach((slide, s) =>
            next.push({ k: "shapes", shapes: slide.shapes, at: [...here, s] }),
          );
        else
          childBlocks(b).forEach(([segments, content]) =>
            next.push({ k: "blocks", blocks: content, at: [...here, ...segments] }),
          );
      });
    }
    // regions found deeper come after the ones found here: depth first, in document order
    stack.push(...Arr.reverse(next));
  }
  return out;
};
