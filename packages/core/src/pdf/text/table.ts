/** Tables in a tagged PDF's structure tree: their rows, head, foot and caption, and the alignment of their columns. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Block,
  ColSpec,
  type Inline,
  type PlacedCell,
  Table,
  TableCell,
  tableGrid,
  TableRow,
} from "../../schema/index.ts";
import type { CellAttributes, MarkedContent, StructElement } from "./structure.ts";

type StructNode = StructElement | MarkedContent;
type CellAlign = Option.Option.Value<TableCell["align"]>;
type TableGroup = "THead" | "TBody" | "TFoot";

/** How the blocks of an element, and the text of a caption, are read. */
export interface TableReader {
  readonly blocksOf: (elem: StructElement) => ReadonlyArray<Block>;
  readonly inlinesOf: (elem: StructElement) => ReadonlyArray<Inline>;
}

/** A table's row, with the part of the table it is in. */
interface RowElement {
  readonly group: TableGroup;
  readonly cells: ReadonlyArray<StructElement>;
}

/** Alignments as `/TextAlign` has them; a cell set like other text has none. */
const ALIGN: ReadonlyMap<string, CellAlign> = new Map([
  ["Center", "center"],
  ["End", "right"],
] as const);

const isElement = (node: StructNode): node is StructElement => Predicate.isTagged(node, "Element");

const isRow = ({ type }: StructElement): boolean => type === "TR";

const isCaption = (node: StructNode): node is StructElement =>
  isElement(node) && node.type === "Caption";

const isGroup = (type: string): type is TableGroup =>
  type === "THead" || type === "TBody" || type === "TFoot";

/** A row's cells; text that is in none of them is one more. */
const cellsOf = (row: StructElement): ReadonlyArray<StructElement> => {
  const cells = row.kids.filter(isElement);
  const strays = row.kids.filter((kid) => !isElement(kid));
  return Array.isReadonlyArrayEmpty(strays)
    ? cells
    : [...cells, { ...row, type: "TD", kids: strays }];
};

/** An element's own rows, and those of the groups in it. */
const rowsOf = (elem: StructElement, group: TableGroup): ReadonlyArray<RowElement> =>
  elem.kids.flatMap((kid) =>
    !isElement(kid)
      ? []
      : isRow(kid)
        ? [{ group, cells: cellsOf(kid) }]
        : isGroup(kid.type)
          ? rowsOf(kid, kid.type)
          : [],
  );

/** What is in a table and in none of its rows. */
const othersOf = (elem: StructElement): ReadonlyArray<StructNode> =>
  elem.kids.flatMap((kid) =>
    !isElement(kid) ? [kid] : isRow(kid) ? [] : isGroup(kid.type) ? othersOf(kid) : [kid],
  );

const isHeadingRow = ({ cells }: RowElement): boolean =>
  Array.isReadonlyArrayNonEmpty(cells) && cells.every(({ type }) => type === "TH");

/** How many of the first rows are the head of a table that has no `THead`: those of headings alone, if others follow. */
const headedRows = (rows: ReadonlyArray<RowElement>): number => {
  if (rows.some(({ group }) => group === "THead")) return 0;
  const headed = Array.takeWhile(rows, isHeadingRow).length;
  return headed === rows.length ? 0 : headed;
};

const alignOf = ({ align }: TableCell): CellAlign => Option.getOrElse(align, () => "default");

/** The alignment all the cells of each column share, if they share one: of the rows after the head, where there are any. */
const columnAligns = (
  rows: ReadonlyArray<ReadonlyArray<PlacedCell>>,
  headed: number,
): ReadonlyMap<number, CellAlign> => {
  const shared = new Map<number, CellAlign>();
  rows
    .slice(headed === rows.length ? 0 : headed)
    .flat()
    .filter(({ colSpan }) => colSpan === 1)
    .forEach(({ cell, column }) => {
      const align = alignOf(cell);
      shared.set(column, (shared.get(column) ?? align) === align ? align : "default");
    });
  return shared;
};

const spanOf = (count: number): Option.Option<number> =>
  Option.liftPredicate(count, (cells) => cells > 1);

/** A cell as its element describes it. */
const cellOf = (elem: StructElement, reader: TableReader): TableCell => {
  const attribute = <A>(pick: (attributes: CellAttributes) => Option.Option<A>): Option.Option<A> =>
    Option.flatMap(elem.cell, pick);
  return new TableCell({
    colSpan: attribute(({ colSpan }) => colSpan),
    rowSpan: attribute(({ rowSpan }) => rowSpan),
    align: Option.flatMapNullishOr(
      attribute(({ align }) => align),
      (name) => ALIGN.get(name),
    ),
    content: reader.blocksOf(elem),
  });
};

/** The table with the alignment that a whole column shares given once, to the column. */
const withColumns = (table: Table): Table => {
  const grid = tableGrid(table);
  const aligns = columnAligns(grid, table.head.length);
  const columns = [...aligns].reduce(
    (most, [column, align]) => (align === "default" ? most : Math.max(most, column + 1)),
    0,
  );
  const rows = grid.map(
    (cells) =>
      new TableRow({
        cells: cells.map(({ cell, column, colSpan, rowSpan }) => {
          const align = alignOf(cell);
          const usual = aligns.get(column) ?? "default";
          return new TableCell({
            colSpan: spanOf(colSpan),
            rowSpan: spanOf(rowSpan),
            align:
              align === usual ? Option.none() : Option.some(align === "default" ? "left" : align),
            content: cell.content,
          });
        }),
      }),
  );
  const [headed, footed] = [table.head.length, rows.length - table.foot.length];
  return new Table({
    caption: table.caption,
    colSpecs: Array.makeBy(columns, (column) => {
      const align = aligns.get(column) ?? "default";
      return new ColSpec({ align: Option.liftPredicate(align, (side) => side !== "default") });
    }).slice(0, columns),
    head: rows.slice(0, headed),
    body: rows.slice(headed, footed),
    foot: rows.slice(footed),
  });
};

/** A table element as a table, and after it what it holds besides; an element without rows is only its content. */
export const tableBlocks = (elem: StructElement, reader: TableReader): ReadonlyArray<Block> => {
  const rows = rowsOf(elem, "TBody");
  if (Array.isReadonlyArrayEmpty(rows)) return reader.blocksOf(elem);
  const headed = headedRows(rows);
  const rowsIn = (group: TableGroup): ReadonlyArray<TableRow> =>
    rows
      .filter((row, index) => (index < headed ? "THead" : row.group) === group)
      .map(({ cells }) => new TableRow({ cells: cells.map((cell) => cellOf(cell, reader)) }));
  const others = othersOf(elem);
  const caption = Array.findFirst(others, isCaption);
  return [
    withColumns(
      new Table({
        caption: Option.filter(Option.map(caption, reader.inlinesOf), (inlines) =>
          Array.isReadonlyArrayNonEmpty(inlines),
        ),
        colSpecs: [],
        head: rowsIn("THead"),
        body: rowsIn("TBody"),
        foot: rowsIn("TFoot"),
      }),
    ),
    ...reader.blocksOf({
      ...elem,
      kids: others.filter((kid) => !Option.contains(caption, kid)),
    }),
  ];
};
