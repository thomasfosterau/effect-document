/**
 * Tables: a graphic frame's `a:tbl` and a document's `Table`. Every row of an
 * `a:tbl` has a cell for each column, those a merged cell covers marked
 * `hMerge` or `vMerge`. Its first row is a head when it is styled as one, and
 * its last a foot.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import {
  type Block,
  ColSpec,
  type PlacedCell,
  Table,
  TableCell,
  tableGrid,
  TableRow,
  EMU_PER_INCH,
} from "../../schema/index.ts";
import { type CellAlign, commonAlign, ownAlign } from "../shared/aligns.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/index.ts";
import type { Box } from "./boxes.ts";
import { type Frame, TEXT_SHARE } from "./frame.ts";
import { intAttr, isOn, lengthAttr } from "../shared/attributes.ts";

const ALIGNS = new Map<string, "left" | "right" | "center">([
  ["l", "left"],
  ["ctr", "center"],
  ["r", "right"],
]);

/** The alignment all of a cell's paragraphs give themselves. */
const alignOf = (tc: XmlElement): CellAlign => {
  const txBody = findChild(tc, "txBody");
  return commonAlign(
    (txBody === undefined ? [] : findChildren(txBody, "p")).map((xmlElement) => {
      const pPr = findChild(xmlElement, "pPr");
      return Option.fromUndefinedOr(
        pPr === undefined ? undefined : ALIGNS.get(getAttr(pPr, "algn") ?? ""),
      );
    }),
  );
};

/** The cells of a row that no merged cell covers, with their columns. */
const ownCells = (tr: XmlElement): ReadonlyArray<readonly [column: number, tc: XmlElement]> =>
  findChildren(tr, "tc").flatMap((tc, column) =>
    isOn("hMerge", tc) || isOn("vMerge", tc) ? [] : [[column, tc] as const],
  );

/** A `gridSpan` or `rowSpan`, when it is more than one of the `most` there are. */
const spanOf = (tc: XmlElement, name: string, most: number): Option.Option<number> =>
  intAttr(name, tc).pipe(
    Option.map((span) => Math.min(span, most)),
    Option.filter((span) => span > 1),
  );

/**
 * The columns' widths, as fractions of the width of a slide's text; none for
 * equal columns that fill it, as a table that says nothing of them has.
 */
const widthsOf = (tbl: XmlElement, slideWidth: number): ReadonlyArray<Option.Option<number>> => {
  const grid = findChild(tbl, "tblGrid");
  const textWidth = slideWidth * TEXT_SHARE;
  const widths = (grid === undefined ? [] : findChildren(grid, "gridCol")).map((col) =>
    Option.getOrElse(lengthAttr("w", EMU_PER_INCH, col), () => 0),
  );
  const usual = Math.floor(textWidth / widths.length);
  return widths.map((width) =>
    width <= 0 || widths.every((weight) => weight === usual)
      ? Option.none()
      : // a thousandth is finer than a slide shows
        Option.some(Math.round((width / textWidth) * 1000) / 1000),
  );
};

const sumOf = (name: string, els: ReadonlyArray<XmlElement>): number =>
  els.reduce((sum, el) => sum + Option.getOrElse(lengthAttr(name, EMU_PER_INCH, el), () => 0), 0);

/** The width and height of an `a:tbl`, in EMU: its columns' and rows', whatever its frame says. */
export const tableSize = (tbl: XmlElement): readonly [width: number, height: number] => {
  const grid = findChild(tbl, "tblGrid");
  return [
    sumOf("w", grid === undefined ? [] : findChildren(grid, "gridCol")),
    sumOf("h", findChildren(tbl, "tr")),
  ];
};

/** An `a:tbl` on a slide `slideWidth` wide; `blocksOf` reads a cell's text body. */
export const readTable = (
  tbl: XmlElement,
  slideWidth: number,
  blocksOf: (txBody: XmlElement) => ReadonlyArray<Block>,
): Table => {
  const tblPr = findChild(tbl, "tblPr");
  const trs = findChildren(tbl, "tr");
  const headed = isOn("firstRow", tblPr) && trs.length > 1 ? 1 : 0;
  const footed = isOn("lastRow", tblPr) && trs.length > headed + 1 ? 1 : 0;
  const cells = trs.map(ownCells);
  const widths = widthsOf(tbl, slideWidth);
  const body = cells.slice(headed, cells.length - footed).flat();
  const specs = widths.map((width, column) => {
    const aligns = body.flatMap(([at, tc]) => (at === column ? [alignOf(tc)] : []));
    return new ColSpec({ align: commonAlign(aligns), width });
  });
  const rows = cells.map(
    (row, index) =>
      new TableRow({
        cells: row.map(([column, tc]) => {
          const txBody = findChild(tc, "txBody");
          return new TableCell({
            align: ownAlign(alignOf(tc), Option.fromUndefinedOr(specs[column])),
            rowSpan: spanOf(tc, "rowSpan", trs.length - index),
            colSpan: spanOf(tc, "gridSpan", Math.max(1, widths.length - column)),
            content: txBody === undefined ? [] : blocksOf(txBody),
          });
        }),
      }),
  );
  return new Table({
    colSpecs: specs.some(({ align, width }) => Option.isSome(align) || Option.isSome(width))
      ? specs
      : [],
    head: rows.slice(0, headed),
    body: rows.slice(headed, rows.length - footed),
    foot: rows.slice(rows.length - footed),
  });
};

const NS_TABLE = "http://schemas.openxmlformats.org/drawingml/2006/table";
/** PowerPoint's own default, Medium Style 2 - Accent 1. */
const TABLE_STYLE = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";
const ALGN = { left: "l", center: "ctr", right: "r", default: "" } as const;

const spanXml = (name: string, span: number): string => (span > 1 ? ` ${name}="${span}"` : "");

/** A table as written: its `a:graphic`, and its width and height in EMU. */
export interface WrittenTable {
  readonly xml: string;
  readonly width: number;
  readonly height: number;
}

/** The width of each of `count` columns, in EMU. */
const columnWidths = (table: Table, count: number, textWidth: number): ReadonlyArray<number> => {
  const given = Array.makeBy(count, (index) =>
    Option.flatMap(Option.fromUndefinedOr(table.colSpecs[index]), ({ width }) =>
      Option.filter(width, (weight) => weight > 0),
    ),
  );
  // the columns without a width share what the others leave, or have the usual one
  const taken = given.reduce((sum, width) => sum + Option.getOrElse(width, () => 0), 0);
  const open = given.filter(Option.isNone).length;
  const usual = taken < 1 ? (1 - taken) / Math.max(1, open) : 1 / count;
  return given.map((width) =>
    Math.max(1, Math.floor(textWidth * Option.getOrElse(width, () => usual))),
  );
};

/** A cell's text aligned as it or its column says. */
const alignedParas = (table: Table, { cell, column }: PlacedCell, paras: string): string => {
  const align = Option.orElse(cell.align, () =>
    Option.flatMap(Option.fromUndefinedOr(table.colSpecs[column]), (spec) => spec.align),
  );
  const algn = Option.match(align, { onNone: () => "", onSome: (left) => ALGN[left] });
  // every paragraph is written with its properties, which hold its alignment
  return algn === "" ? paras : paras.replaceAll("<a:pPr", `<a:pPr algn="${algn}"`);
};

/** The `a:tc`s of a cell, each with its row and column: its own, and one for each place it covers. */
const cellXmls = (
  { column, rowSpan, colSpan }: PlacedCell,
  row: number,
  paras: string,
): ReadonlyArray<readonly [row: number, column: number, xml: string]> =>
  Array.makeBy(rowSpan * colSpan, (index) => {
    const [yValue, xValue] = [Math.floor(index / colSpan), index % colSpan];
    const spans =
      (xValue === 0 ? spanXml("gridSpan", colSpan) : ` hMerge="1"`) +
      (yValue === 0 ? spanXml("rowSpan", rowSpan) : ` vMerge="1"`);
    return [
      row + yValue,
      column + xValue,
      `<a:tc${spans}>${cellBody(index === 0 ? paras : "")}</a:tc>`,
    ];
  });

/** Columns that fill the width of a table's place, if it has one. */
const placedWidths = (
  widths: ReadonlyArray<number>,
  place: Option.Option<Box>,
): ReadonlyArray<number> => {
  const total = widths.reduce((sum, width) => sum + width, 0);
  return Option.match(place, {
    onNone: () => widths,
    onSome: ({ width: most }) =>
      widths.map((width) => Math.max(1, Math.round((width * most) / total))),
  });
};

/** A table on a slide; its rows share the height of its `place`, or are of one line's height, which PowerPoint grows to fit, and `parasOf` writes a cell's blocks as paragraphs. */
export const writeTable = (
  table: Table,
  { rowHeight: usualHeight, textWidth }: Frame,
  place: Option.Option<Box>,
  parasOf: (blocks: ReadonlyArray<Block>) => string,
): WrittenTable => {
  const grid = tableGrid(table);
  const count = Math.max(1, ...grid.flat().map(({ column, colSpan }) => column + colSpan));
  const widths = placedWidths(columnWidths(table, count, textWidth), place);
  const rowHeight = Option.match(place, {
    onNone: () => usualHeight,
    onSome: ({ height }) => Math.floor(height / Math.max(1, grid.length)),
  });
  const cells = grid.map(() => Array.makeBy(count, () => `<a:tc>${cellBody("")}</a:tc>`));
  grid.forEach((row, index) =>
    row.forEach((placed) => {
      const paras = parasOf(placed.cell.content) || "<a:p><a:pPr/></a:p>";
      cellXmls(placed, index, alignedParas(table, placed, paras)).forEach(
        ([yValue, xValue, xml]) => {
          const line = cells[yValue];
          if (line !== undefined) line[xValue] = xml;
        },
      );
    }),
  );
  const look =
    (Array.isReadonlyArrayNonEmpty(table.head) ? ` firstRow="1"` : "") +
    (Array.isReadonlyArrayNonEmpty(table.foot) ? ` lastRow="1"` : "");
  return {
    xml:
      `<a:graphic><a:graphicData uri="${NS_TABLE}"><a:tbl>` +
      `<a:tblPr${look} bandRow="1"><a:tableStyleId>${TABLE_STYLE}</a:tableStyleId></a:tblPr>` +
      `<a:tblGrid>${widths.map((width) => `<a:gridCol w="${width}"/>`).join("")}</a:tblGrid>` +
      cells.map((row) => `<a:tr h="${rowHeight}">${row.join("")}</a:tr>`).join("") +
      `</a:tbl></a:graphicData></a:graphic>`,
    width: widths.reduce((sum, width) => sum + width, 0),
    height: rowHeight * Math.max(1, cells.length),
  };
};

const cellBody = (paras: string): string =>
  `<a:txBody><a:bodyPr/><a:lstStyle/>${paras === "" ? "<a:p/>" : paras}</a:txBody><a:tcPr/>`;
