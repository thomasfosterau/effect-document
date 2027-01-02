/**
 * Tables on a page: how wide each column is, and the cells of each row set
 * beside each other, each running on over as many pages as it needs. A row
 * that a page has no room for starts on the next, under the table's head again.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import {
  type Block,
  type Inline,
  type PlacedCell,
  type Table,
  tableGrid,
} from "../schema/index.ts";
import { type PdfObject, pdfArray, pdfDict, pdfName } from "./cos/objects.ts";
import { num } from "./fonts/set.ts";

/** How narrow some content can be without breaking a word, and how wide without breaking a line. */
export interface Extent {
  readonly min: number;
  readonly max: number;
}

/** A place on a page: how far up it is. */
export interface Position {
  readonly page: number;
  readonly y: number;
}

/** What a table is set on. */
export interface TableSheet {
  /** The size of the text, which a table too wide for its columns is set smaller in. */
  body: number;
  /** How much of the width at the right is not for the blocks set now. */
  inset: number;
  /** The alignment of the paragraphs set now. */
  align: Option.Option<string>;
  /** Where the text of the page starts: its left, top and bottom edges. */
  readonly margin: number;
  readonly top: number;
  readonly bottom: number;
  readonly position: Position;
  goTo(at: Position): void;
  /** The width between `left` and the inset. */
  textWidth(left: number): number;
  /** Starts a new page unless `amount` is left on this one; whether it did. */
  need(amount: number): boolean;
  begin(type: string, attributes?: PdfObject): void;
  end(): void;
  /** Sets what `draw` does as decoration, no part of the document's structure. */
  asDecoration(draw: () => void): void;
  /** Draws on a page, over what is there, or under what comes after `at` (see {@link mark}). */
  decorate(page: number, operations: string, at?: number): void;
  /** How much there is on the page now, for what goes under what comes next. */
  mark(): number;
}

/** How a cell's or a caption's content is set and measured, as the writer does it. */
export interface TableContent {
  readonly blocks: (blocks: ReadonlyArray<Block>, left: number) => void;
  readonly caption: (inlines: ReadonlyArray<Inline>, left: number) => void;
  readonly extentOf: (blocks: ReadonlyArray<Block>) => Extent;
  /** The height of blocks that are paragraphs alone, `width` wide. */
  readonly heightOf: (blocks: ReadonlyArray<Block>, width: number) => Option.Option<number>;
}

/** The space between a cell's sides and its text, and above and below it. */
const PAD_X = 4;
const PAD_Y = 3;
/** Room for rounding, so that a column as wide as its longest line holds it. */
const SLACK = 0.01;
/** How small the text of a table that is too wide is set, as a part of its usual size. */
const SMALLEST = 0.5;
/** How much of a page a head may take to be repeated on each, and a row to be kept on one. */
const REPEATED = 0.25;
const KEPT = 0.5;

const columnsIn = (grid: ReadonlyArray<ReadonlyArray<PlacedCell>>): number =>
  grid.reduce(
    (most, row) => row.reduce((end, cell) => Math.max(end, cell.column + cell.colSpan), most),
    0,
  );

const sum = (numbers: ReadonlyArray<number>): number =>
  numbers.reduce((total, number) => total + number, 0);

/** The extent of each column with the space beside its text: its own cells', and its share of what those over several columns need more than that. */
const columnExtents = (
  grid: ReadonlyArray<ReadonlyArray<PlacedCell>>,
  extentOf: TableContent["extentOf"],
): ReadonlyArray<Extent> => {
  const columns = globalThis.Array.from({ length: columnsIn(grid) }, () => ({
    min: 2 * PAD_X,
    max: 2 * PAD_X,
  }));
  const cells = grid.flat();
  const [single, merged] = [
    cells.filter(({ colSpan }) => colSpan === 1),
    cells.filter(({ colSpan }) => colSpan > 1),
  ];
  for (const { cell, column, colSpan } of [...single, ...merged]) {
    const extent = extentOf(cell.content);
    const own = columns.slice(column, column + colSpan);
    const more = (side: "min" | "max"): number =>
      Math.max(0, extent[side] + 2 * PAD_X + SLACK - sum(own.map((current) => current[side]))) /
      colSpan;
    const [min, max] = [more("min"), more("max")];
    own.forEach((current) => {
      current.min += min;
      current.max += max;
    });
  }
  return columns;
};

/** The extent of a table in a cell of another. */
export const tableExtent = (table: Table, extentOf: TableContent["extentOf"]): Extent => {
  const columns = columnExtents(tableGrid(table), extentOf);
  return { min: sum(columns.map(({ min }) => min)), max: sum(columns.map(({ max }) => max)) };
};

/** The widths of the columns, and how much smaller than usual their text is set. */
interface Fit {
  readonly widths: ReadonlyArray<number>;
  readonly scale: number;
}

/**
 * Columns as wide as their longest lines if there is room, or else between
 * that and their longest words, in proportion; where even the words don't
 * fit, in smaller text, whose words break when that is not enough either.
 */
const fitted = (columns: ReadonlyArray<Extent>, room: number): Fit => {
  const [min, max] = [
    sum(columns.map((extent) => extent.min)),
    sum(columns.map((extent) => extent.max)),
  ];
  if (max <= room) return { widths: columns.map((extent) => extent.max), scale: 1 };
  if (min <= room) {
    const part = (room - min) / (max - min);
    return {
      widths: columns.map((extent) => extent.min + (extent.max - extent.min) * part),
      scale: 1,
    };
  }
  return {
    widths: columns.map((extent) => (extent.min * room) / min),
    scale: Math.max(SMALLEST, room / min),
  };
};

/** Columns as wide as the table says (a part of the text's width each), and the rest in what room that leaves. */
const specified = (table: Table, columns: ReadonlyArray<Extent>, room: number): Fit => {
  const given = columns.map((_, index) =>
    Option.flatMap(Option.fromUndefinedOr(table.colSpecs[index]), ({ width }) =>
      Option.map(
        Option.filter(width, (part) => part > 0),
        (part) => part * room,
      ),
    ),
  );
  const total = sum(given.map((width) => Option.getOrElse(width, () => 0)));
  const free = columns.filter((_, index) => Option.isNone(given[index] ?? Option.none()));
  if (total === 0) return fitted(columns, room);
  const shrink = Math.min(1, room / (total + sum(free.map(({ min }) => min))));
  const rest = fitted(free, room - total * shrink);
  let next = 0;
  return {
    widths: given.map((width) =>
      Option.match(width, {
        onNone: () => rest.widths[next++] ?? 0,
        onSome: (own) => own * shrink,
      }),
    ),
    scale: rest.scale,
  };
};

const isAfter = (left: Position, right: Position): boolean =>
  left.page > right.page || (left.page === right.page && left.y < right.y);

/** Alignments as a structure element's `/TextAlign` has them. */
const TEXT_ALIGN = new Map([
  ["left", "Start"],
  ["center", "Center"],
  ["right", "End"],
]);

/** What a cell's element says of it: the columns and rows it takes, and its alignment. */
const cellAttributes = (
  { rowSpan, colSpan }: PlacedCell,
  align: Option.Option<string>,
  isHead: boolean,
): PdfObject => {
  const table = pdfDict({
    O: pdfName("Table"),
    ColSpan: colSpan > 1 ? colSpan : undefined,
    RowSpan: rowSpan > 1 ? rowSpan : undefined,
    Scope: isHead ? pdfName("Column") : undefined,
  });
  return Option.match(
    Option.flatMapNullishOr(align, (side) => TEXT_ALIGN.get(side)),
    {
      onNone: () => table,
      onSome: (side) =>
        pdfArray([table, pdfDict({ O: pdfName("Layout"), TextAlign: pdfName(side) })]),
    },
  );
};

/** A cell's alignment, or its column's. */
const alignOf = (table: Table, { cell, column }: PlacedCell): Option.Option<string> =>
  Option.orElse(
    Option.filter(cell.align, (side) => side !== "default"),
    () =>
      Option.flatMap(Option.fromUndefinedOr(table.colSpecs[column]), ({ align }) =>
        Option.filter(align, (side) => side !== "default"),
      ),
  );

/** Sets a table on a sheet, `left` of whose text it starts at. */
export const layoutTable = (
  sheet: TableSheet,
  table: Table,
  left: number,
  content: TableContent,
): void => {
  const grid = tableGrid(table);
  const room = sheet.textWidth(left);
  const { widths, scale } = specified(table, columnExtents(grid, content.extentOf), room);
  const edges = Array.scan(widths, 0, (edge, width) => edge + width);
  const edge = (column: number): number => edges[column] ?? 0;
  const outer = { body: sheet.body, inset: sheet.inset, align: sheet.align };
  const pageHeight = sheet.top - sheet.bottom;
  const headRows = table.head.length;

  /** Where each row starts and ends, as last set. */
  const starts: Array<Position> = [];
  const ends: Array<Position> = [];
  /** Where the content ends of the cells whose last row this is. */
  const reached = new Map<number, Position>();

  const cellWidth = ({ column, colSpan }: PlacedCell): number =>
    edge(column + colSpan) - edge(column) - 2 * PAD_X;

  /** The height a row needs to be on one page, as far as it is known, and no more than it may. */
  const heightOf = (row: ReadonlyArray<PlacedCell>): number => {
    const heights = row.map((placed) => content.heightOf(placed.cell.content, cellWidth(placed)));
    const height = heights.reduce(
      (most, one) =>
        Math.max(
          most,
          Option.getOrElse(one, () => 0),
        ),
      0,
    );
    return Math.min(pageHeight * KEPT, Math.max(height, sheet.body * 1.35) + 2 * PAD_Y);
  };

  const setCell = (placed: PlacedCell, row: number, at: Position): void => {
    const isHead = row < headRows;
    const align = alignOf(table, placed);
    sheet.goTo({ page: at.page, y: at.y - PAD_Y });
    sheet.inset = outer.inset + room - edge(placed.column + placed.colSpan) + PAD_X;
    sheet.align = align;
    sheet.begin(isHead ? "TH" : "TD", cellAttributes(placed, align, isHead));
    content.blocks(placed.cell.content, left + edge(placed.column) + PAD_X);
    sheet.end();
    const below = sheet.position;
    const end = { page: below.page, y: below.y - PAD_Y };
    const last = row + placed.rowSpan - 1;
    const known = reached.get(last);
    if (known === undefined || isAfter(end, known)) reached.set(last, end);
  };

  const setRow = (row: number): void => {
    const at = sheet.position;
    starts[row] = at;
    sheet.begin("TR");
    (grid[row] ?? []).forEach((placed) => setCell(placed, row, at));
    sheet.end();
    const empty = { page: at.page, y: at.y - sheet.body * 1.35 - 2 * PAD_Y };
    const end = reached.get(row) ?? empty;
    ends[row] = isAfter(end, empty) ? end : empty;
    sheet.goTo(ends[row]);
  };

  /** A cell's box on each page it is on. */
  const boxes = (
    placed: PlacedCell,
    row: number,
  ): ReadonlyArray<readonly [page: number, box: string]> => {
    const [from, to] = [starts[row], ends[row + placed.rowSpan - 1]];
    if (from === undefined || to === undefined) return [];
    const side = sheet.margin + left + edge(placed.column);
    const width = edge(placed.column + placed.colSpan) - edge(placed.column);
    return Array.range(from.page, Math.max(from.page, to.page)).map((page) => {
      const top = page === from.page ? from.y : sheet.top;
      const bottom = page === to.page ? to.y : sheet.bottom;
      return [page, `${num(side)} ${num(bottom)} ${num(width)} ${num(top - bottom)} re`];
    });
  };

  /** The boxes of the cells of some rows, by page. */
  const boxesOf = (from: number, to: number): ReadonlyMap<number, ReadonlyArray<string>> => {
    const byPage = new Map<number, Array<string>>();
    grid.slice(from, to).forEach((row, index) =>
      row.forEach((placed) =>
        boxes(placed, from + index).forEach(([page, box]) => {
          const known = byPage.get(page);
          if (known === undefined) byPage.set(page, [box]);
          else known.push(box);
        }),
      ),
    );
    return byPage;
  };

  const drawBorders = (from: number, to: number): void =>
    boxesOf(from, to).forEach((found, page) => sheet.decorate(page, `0.5 w ${found.join(" ")} S`));

  /** The head's rows, on a light ground where they are on one page. */
  const setHead = (): void => {
    const [{ page }, under] = [sheet.position, sheet.mark()];
    Array.makeBy(headRows, setRow);
    const found = boxesOf(0, headRows);
    const own = found.get(page);
    if (found.size === 1 && own !== undefined)
      sheet.decorate(page, `0.93 g ${own.join(" ")} f 0 g`, under);
    drawBorders(0, headRows);
  };

  /** The head again, at the top of a page the table goes on to. */
  const repeatHead = (): void => {
    const known = [starts.slice(0, headRows), ends.slice(0, headRows)] as const;
    sheet.asDecoration(setHead);
    known[0].forEach((start, row) => (starts[row] = start));
    known[1].forEach((end, row) => (ends[row] = end));
  };

  const headHeight = (): number => {
    const [first, last] = [starts[0], ends[headRows - 1]];
    return first === undefined || last === undefined || first.page !== last.page
      ? Infinity
      : first.y - last.y;
  };

  const setRows = (from: number, to: number): void => {
    for (let row = from; row < to; row++) {
      const isNew = sheet.need(heightOf(grid[row] ?? []));
      if (isNew && headRows > 0 && headHeight() <= pageHeight * REPEATED) repeatHead();
      setRow(row);
    }
  };

  sheet.begin("Table");
  if (Option.isSome(table.caption)) {
    sheet.begin("Caption");
    content.caption(table.caption.value, left);
    sheet.end();
  }
  sheet.body = outer.body * scale;
  const sections = [
    ["THead", 0, headRows],
    ["TBody", headRows, headRows + table.body.length],
    ["TFoot", headRows + table.body.length, grid.length],
  ] as const;
  for (const [type, from, to] of sections) {
    if (from === to) continue;
    sheet.begin(type);
    if (type === "THead") {
      // with a line of the row under it
      sheet.need(sum(grid.slice(0, headRows + 1).map(heightOf)));
      setHead();
    } else setRows(from, to);
    sheet.end();
  }
  drawBorders(headRows, grid.length);
  const end = ends.at(-1);
  if (end !== undefined) sheet.goTo(end);
  sheet.end();
  sheet.body = outer.body;
  sheet.inset = outer.inset;
  sheet.align = outer.align;
};
