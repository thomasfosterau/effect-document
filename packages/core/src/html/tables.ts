/** Tables: their rows, where their cells are, and what their columns have in common. */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import {
  type Attributes,
  type Block,
  ColSpec,
  type Inline,
  Table,
  TableCell,
  TableRow,
} from "../schema/index.ts";
import { styleOf, stylesOf } from "./styles.ts";
import { attributeValue } from "./tree.ts";

/** What a cell holds. */
export interface CellContent {
  readonly attr: Option.Option<Attributes>;
  readonly content: ReadonlyArray<Block>;
}

/** A row's cells, and whether they all are headings. */
interface Row {
  readonly cells: ReadonlyArray<HtmlElement>;
  readonly section: "head" | "body" | "foot";
  readonly isHeading: boolean;
}

/** The most rows a cell covers in a browser. */
const MAX_ROWS = 65_534;

/** How many columns a table may have whatever its cells: one that has more has a cell for each. */
const MIN_COLUMNS = 100;

const SIDES = ["left", "center", "right"] as const;
type Side = (typeof SIDES)[number];

/** How a cell or column is aligned: by its style, or the older attribute. */
const alignOf = (el: HtmlElement): Option.Option<Side> => {
  const style = styleOf(stylesOf(attributeValue(el, "style")), "text-align");
  const align = style === "" ? attributeValue(el, "align").toLowerCase() : style;
  return Array.findFirst(SIDES, (side) => side === align);
};

const spanOf = (el: HtmlElement, name: string, most: number): number => {
  const count = Number.parseInt(attributeValue(el, name), 10);
  return Number.isInteger(count) && count > 1 ? Math.min(count, most) : 1;
};

const rowsOf = (table: HtmlElement): ReadonlyArray<Row> =>
  table.elements.flatMap((section) =>
    section.childElements("tr").map((row): Row => {
      const cells = row.elements.filter(({ name }) => name === "td" || name === "th");
      return {
        cells,
        section: section.name === "thead" ? "head" : section.name === "tfoot" ? "foot" : "body",
        isHeading: Array.isReadonlyArrayNonEmpty(cells) && cells.every(({ name }) => name === "th"),
      };
    }),
  );

/** The width of a column as a part of the table's. */
const widthOf = (col: HtmlElement): Option.Option<number> => {
  const width =
    styleOf(stylesOf(attributeValue(col, "style")), "width") || attributeValue(col, "width");
  const [, percent = ""] = /^([\d.]+)%$/.exec(width.trim()) ?? [];
  return Option.filter(
    Option.some(Number.parseFloat(percent) / 100),
    (fraction) => fraction > 0 && fraction <= 1,
  );
};

/** What the table says of its columns, each element for as many as it spans. */
const colsOf = (table: HtmlElement, widest: number): ReadonlyArray<ColSpec> =>
  table.childElements("colgroup").flatMap((group) => {
    const cols = group.childElements("col");
    return (Array.isReadonlyArrayEmpty(cols) ? [group] : cols).flatMap((col) => {
      const spec = new ColSpec({ align: alignOf(col), width: widthOf(col) });
      return Array.makeBy(spanOf(col, "span", widest), () => spec);
    });
  });

/** The rows of one section, and how many columns they take. */
class Section {
  readonly rows: ReadonlyArray<ReadonlyArray<HtmlElement>>;
  readonly columns: number;

  constructor(rows: ReadonlyArray<Row>, widest: number) {
    this.rows = rows.map(({ cells }) => cells);
    // by how many columns the rows from each on have less to hold
    const ends = new Map<number, number>();
    let above = 0;
    let most = 0;
    this.rows.forEach((cells, index) => {
      above -= ends.get(index) ?? 0;
      let width = above;
      for (const cell of cells) {
        const columns = spanOf(cell, "colspan", widest);
        const down = this.rowSpan(cell, index);
        width += columns;
        if (down === 1) continue;
        above += columns;
        ends.set(index + down, (ends.get(index + down) ?? 0) + columns);
      }
      most = Math.max(most, width);
    });
    this.columns = Math.min(most, widest);
  }

  /** How many rows a cell covers, which ends with the section; 0 is all that are left. */
  rowSpan(cell: HtmlElement, row: number): number {
    const left = this.rows.length - row;
    return attributeValue(cell, "rowspan").trim() === "0"
      ? left
      : Math.min(left, spanOf(cell, "rowspan", MAX_ROWS));
  }
}

const isSimple = (cells: ReadonlyArray<HtmlElement>): boolean =>
  cells.every(
    (cell) => attributeValue(cell, "rowspan") === "" && attributeValue(cell, "colspan") === "",
  );

/** The alignment that all cells of each column have, in a table of single cells. */
const sharedAligns = (rows: ReadonlyArray<Row>): ReadonlyArray<Option.Option<Side>> => {
  const [first, ...others] = rows;
  if (first === undefined || !rows.every(({ cells }) => isSimple(cells))) return [];
  const aligns = others.map(({ cells }) => cells.map(alignOf));
  return first.cells.map((cell, index) => {
    const align = alignOf(cell);
    return Option.filter(align, (side) =>
      aligns.every(
        (row) => index >= row.length || Option.contains(row[index] ?? Option.none(), side),
      ),
    );
  });
};

/** A column nothing is said of. */
const NO_SPEC = new ColSpec({});

/** A `table`, its cells' content read by `read`. */
export const tableOf = (
  el: HtmlElement,
  attr: Option.Option<Attributes>,
  caption: ReadonlyArray<Inline>,
  read: (cell: HtmlElement) => CellContent,
): Table => {
  const rows = rowsOf(el);
  const hasHead = rows.some(({ section }) => section === "head");
  // headings that are in no head of their own
  const headings = hasHead ? 0 : rows.findIndex(({ isHeading }) => !isHeading);
  const isHead = ({ section }: Row, index: number): boolean =>
    section === "head" || (section === "body" && index < headings);
  // so that a few spans can't ask for more columns than there is room for
  const widest = rows.reduce((count, { cells }) => count + cells.length, MIN_COLUMNS);
  const cols = colsOf(el, widest);
  const shared = sharedAligns(rows);
  const sections = [
    new Section(rows.filter(isHead), widest),
    new Section(
      rows.filter((row, index) => row.section === "body" && !isHead(row, index)),
      widest,
    ),
    new Section(
      rows.filter(({ section }) => section === "foot"),
      widest,
    ),
  ] as const;
  const width = sections.reduce((most, { columns }) => Math.max(most, columns), 0);
  const colSpecs = Array.makeBy(
    width,
    (index) =>
      cols[index] ??
      Option.match(shared[index] ?? Option.none(), {
        onNone: () => NO_SPEC,
        onSome: (side) => new ColSpec({ align: Option.some(side) }),
      }),
  );
  const single = rows.every(({ cells }) => isSimple(cells));
  const made = (section: Section): ReadonlyArray<TableRow> =>
    section.rows.map(
      (cells, row) =>
        new TableRow({
          cells: cells.map((cell, index) => {
            const down = section.rowSpan(cell, row);
            const across = spanOf(cell, "colspan", widest);
            const column = single ? (colSpecs[index]?.align ?? Option.none()) : Option.none();
            return new TableCell({
              ...read(cell),
              // one that its column has goes without saying
              align: Option.filter(alignOf(cell), (side) => !Option.contains(column, side)),
              rowSpan: down === 1 ? Option.none() : Option.some(down),
              colSpan: across === 1 ? Option.none() : Option.some(across),
            });
          }),
        }),
    );
  return new Table({
    attr,
    caption: Option.liftPredicate(caption, Array.isReadonlyArrayNonEmpty),
    colSpecs,
    head: made(sections[0]),
    body: made(sections[1]),
    foot: made(sections[2]),
  });
};
