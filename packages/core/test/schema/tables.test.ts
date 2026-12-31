import * as Option from "effect/Option";
import { describe, expect, test } from "vite-plus/test";
import {
  bulletList,
  cell,
  Div,
  document,
  Figure,
  para,
  slide,
  slideShow,
  str,
  Table,
  TableCell,
  TableRow,
  TableShape,
  table,
  worksheet,
} from "../../src/schema/index.ts";
import { candidateTables, tableGrid, tableText } from "../../src/schema/tables.ts";

const cellOf = (text: string, span: { rowSpan?: number; colSpan?: number } = {}) =>
  new TableCell({
    content: [para([str(text)])],
    rowSpan: Option.fromUndefinedOr(span.rowSpan),
    colSpan: Option.fromUndefinedOr(span.colSpan),
  });

describe("candidateTables", () => {
  test("lists worksheets with their extent and a header guess", () => {
    const doc = document([
      worksheet("People", [
        [cell.text("name"), cell.text("age")],
        [cell.text("ada"), cell.number(36)],
      ]),
      worksheet("Notes", [[cell.text("a")], [cell.text("b")]]),
    ]);
    const [people, notes] = candidateTables(doc);
    expect(people).toMatchObject({
      _tag: "WorksheetRegion",
      locator: [0],
      name: "People",
      rows: 2,
      columns: 2,
      headerRow: true,
    });
    // all text: no evidence of a header
    expect(notes).toMatchObject({ locator: [1], name: "Notes", headerRow: false });
  });

  test("finds prose tables inside divs, figures, lists and other tables, in document order", () => {
    const inner = table({ rows: [[[para([str("deep")])]]] });
    const outer = new Table({
      colSpecs: [],
      head: [],
      body: [new TableRow({ cells: [new TableCell({ content: [inner] })] })],
      foot: [],
    });
    const doc = document([
      para([str("intro")]),
      new Div({ content: [table({ headers: Option.some(["h"]), rows: [[[para([str("x")])]]] })] }),
      new Figure({ caption: [para([str("fig")])], content: [outer] }),
      bulletList([[para([str("item")]), table({ rows: [[[para([str("y")])]]] })]]),
    ]);
    expect(candidateTables(doc).map((candidateTable) => candidateTable.locator)).toEqual([
      [1, 0],
      [2, 0],
      [2, 0, "body", 0, 0, 0],
      [3, 0, 1],
    ]);
  });

  test("flattens a prose table to a grid, placing merged cells and reporting their spans", () => {
    const target = new Table({
      caption: Option.some([str("Totals")]),
      colSpecs: [],
      head: [new TableRow({ cells: [cellOf("A", { colSpan: 2 }), cellOf("C")] })],
      body: [
        new TableRow({ cells: [cellOf("1", { rowSpan: 2 }), cellOf("2"), cellOf("3")] }),
        new TableRow({ cells: [cellOf("5"), cellOf("6")] }),
      ],
      foot: [],
    });
    const [region] = candidateTables(document([target]));
    expect(region).toMatchObject({
      _tag: "ProseTableRegion",
      caption: Option.some("Totals"),
      rows: 3,
      columns: 3,
      headerRows: 1,
      cells: [
        ["A", "", "C"],
        ["1", "2", "3"],
        ["", "5", "6"],
      ],
      spans: [
        { row: 0, column: 0, rowSpan: 1, colSpan: 2 },
        { row: 1, column: 0, rowSpan: 2, colSpan: 1 },
      ],
    });
  });

  test("finds a slide's table shape, located by slide and shape", () => {
    const doc = document([
      slideShow([
        slide([]),
        slide([new TableShape({ table: table({ rows: [[[para([str("s")])]]] }) })]),
      ]),
    ]);
    expect(candidateTables(doc)).toEqual([
      expect.objectContaining({ _tag: "ProseTableRegion", locator: [0, 1, 0], rows: 1 }),
    ]);
  });

  test("a document without tables has none", () => {
    expect(candidateTables(document([para([str("just text")])]))).toEqual([]);
  });
});

const rowsOf = (...rows: ReadonlyArray<ReadonlyArray<TableCell>>) =>
  new Table({
    colSpecs: [],
    head: [],
    body: rows.map((cells) => new TableRow({ cells })),
    foot: [],
  });

const places = (target: Table) =>
  tableGrid(target).map((row) =>
    row.map((placedCell) => [placedCell.column, placedCell.rowSpan, placedCell.colSpan]),
  );

describe("tableGrid", () => {
  test("a cell stops at a merged cell from above, and at the last row", () => {
    const rowsOfResult = rowsOf(
      [cellOf("a"), cellOf("b", { rowSpan: 2 })],
      [cellOf("c", { colSpan: 3, rowSpan: 9 }), cellOf("d")],
    );
    expect(places(rowsOfResult)).toEqual([
      [
        [0, 1, 1],
        [1, 2, 1],
      ],
      [
        [0, 1, 1],
        [2, 1, 1],
      ],
    ]);
    expect(tableText(rowsOfResult)).toEqual([
      ["a", "b"],
      ["c", "", "d"],
    ]);
  });

  test("a span no table could have is cut short", () => {
    expect(places(rowsOf([cellOf("a", { colSpan: 1e9 })]))).toEqual([[[0, 1, 1000]]]);
  });
});
