/** A Numbers table's rows as a worksheet's: its values with their styled text, formulas, heights and hidden rows. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import {
  CellFormula,
  cellOf,
  CellRichText,
  type FormulaResult,
  type Inline,
  type RowCell,
  SheetRow,
} from "../schema/index.ts";
import type { BodyReader } from "./body.ts";
import { excelFormula, type FormulaContext } from "./formula.ts";
import type { NumbersTable, TableLosses } from "./tables.ts";

/** A table and the name of its worksheet. */
export interface NamedTable {
  readonly name: string;
  readonly table: NumbersTable;
}

/** Whether text is worth a rich text cell: it has more than characters and line breaks. */
const isRich = (runs: ReadonlyArray<Inline>): boolean =>
  runs.some((run) => !Predicate.isTagged(run, "Str") && !Predicate.isTagged(run, "SoftBreak"));

/** A cell's value as a formula's result. A date is none: a result has no type for it. */
const resultOf = (value: RowCell): Option.Option<FormulaResult> => {
  const cell = cellOf(value);
  if (Option.isNone(cell)) return Option.none();
  return Predicate.isTagged(cell.value, "CellText") ||
    Predicate.isTagged(cell.value, "CellNumber") ||
    Predicate.isTagged(cell.value, "CellBoolean")
    ? Option.some(cell.value.value)
    : Predicate.isTagged(cell.value, "CellError")
      ? Option.some(cell.value)
      : Option.none();
};

/** The row of a `row:column` position. */
const rowOf = (position: string): number => Number.parseInt(position, 10);

/**
 * A reader of the rows of `tables`' worksheets. It counts into `losses` the
 * lists read without their labels, and takes off the formulas it keeps.
 */
export const makeRowReader = (
  tables: ReadonlyArray<NamedTable>,
  cellText: BodyReader["cellText"],
  losses: TableLosses,
): ((table: NumbersTable) => ReadonlyArray<SheetRow>) => {
  // Built for the first formula that refers to another table. One whose worksheet
  // shares its name can't be referred to: Excel would take the first of that name.
  let named = Option.none<ReadonlyMap<string, NamedTable>>();
  const byUuid = (uuid: string): Option.Option<NamedTable> => {
    if (Option.isNone(named)) {
      const alike = Array.groupBy(tables, (table) => table.name.toLowerCase());
      named = Option.some(
        new Map(
          tables
            .filter((table) => alike[table.name.toLowerCase()]?.length === 1)
            .flatMap((table) =>
              Option.toArray(table.table.uuid()).map((id) => [id, table] as const),
            ),
        ),
      );
    }
    return Option.flatMap(named, (map) => Option.fromUndefinedOr(map.get(uuid)));
  };

  const richCell = (table: NumbersTable, position: string): Option.Option<RowCell> => {
    const text = Option.map(Option.fromUndefinedOr(table.richText.get(position)), cellText);
    if (Option.exists(text, (target) => target.labelled)) losses.richText++;
    return Option.map(
      Option.filter(text, (target) => isRich(target.runs)),
      ({ runs }) => new CellRichText({ runs }),
    );
  };

  const formulaCell = (
    table: NumbersTable,
    [row, col]: readonly [number, number],
    value: RowCell,
  ): Option.Option<RowCell> => {
    const tableOf: FormulaContext["tableOf"] = Option.match({
      onNone: () => Option.some({ ...table, sheet: Option.none() }),
      onSome: (uuid) =>
        Option.map(byUuid(uuid), (to) => ({
          ...to.table,
          sheet: to.table === table ? Option.none() : Option.some(to.name),
        })),
    });
    const cell = Option.zipWith(
      Option.flatMap(Option.fromUndefinedOr(table.formulas.get(`${row}:${col}`)), (nodes) =>
        excelFormula(nodes, { row, col, tableOf }),
      ),
      resultOf(value),
      (formula, result) =>
        new CellFormula({
          formula,
          result: Option.some(result),
          style: Option.flatMap(cellOf(value), (sheetCell) => sheetCell.style),
        }),
    );
    if (Option.isSome(cell)) losses.formulas--;
    return cell;
  };

  return (table) => {
    const special = new Set([...table.richText.keys(), ...table.formulas.keys()].map(rowOf));
    const rows = new Map(table.rows.map((row) => [row.index, row]));
    for (const index of new Set([...table.layout.rows.keys(), ...special])) {
      const cells = rows.get(index)?.cells ?? [];
      const line = table.layout.rows.get(index);
      rows.set(
        index,
        new SheetRow({
          index,
          cells: special.has(index)
            ? globalThis.Array.from(cells, (value, col) =>
                richCell(table, `${index}:${col}`).pipe(
                  Option.orElse(() => formulaCell(table, [index, col], value)),
                  Option.getOrElse(() => value),
                ),
              )
            : cells,
          height: line?.size ?? Option.none(),
          hidden: line?.hidden === true ? Option.some(true) : Option.none(),
        }),
      );
    }
    return Array.sort(
      globalThis.Array.from(rows.values()),
      Order.mapInput(Order.Number, (row: SheetRow) => row.index),
    );
  };
};
