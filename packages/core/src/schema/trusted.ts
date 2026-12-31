/**
 * Construction without the schema pass, for the nodes readers build by the
 * million: spreadsheet cells and rows, and text runs.
 *
 * A `Schema.Class` constructor parses its input against the class's struct
 * every time, and a nested class re-checks every child it is given: a cell is
 * parsed when it is built, and again as a `SheetCell` union member of its
 * row's cells. For a
 * large sheet that is most of a reader's time. Effect builds a decoded class
 * without that pass internally (`makeClassTrusted`), but exports no public way
 * to, so this module does what the class's own constructor does once its
 * struct has accepted the fields: an object on the class's prototype holding
 * the fields as its own enumerable properties, in the struct's field order. An
 * instance built here is `instanceof` the class, `Equal.equals` to one built
 * with `new`, and encodes to the same JSON.
 *
 * Each builder here takes only values its caller has already shown to satisfy
 * the schema (see the guards in `document.ts` and `sheet.ts`); anything else
 * goes through the validating constructor, so an invalid value fails exactly
 * as before.
 *
 * @internal
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Types from "effect/Types";
import type { Style } from "./attributes.ts";
import {
  CellBlank,
  CellBoolean,
  CellDate,
  CellError,
  CellFormula,
  CellNumber,
  CellRichText,
  CellText,
  type CellComment,
  type MergeRange,
  type PlainCell,
  type RowCell,
  type SheetCell,
  type SheetColumn,
  type SheetVisibility,
  SheetRow,
  Str,
  Worksheet,
  type WorksheetRow,
} from "./ast.ts";

/** A text run whose `text` is a string. */
export const trustedStr = (text: string): Str => {
  const node: Types.Mutable<Str> = Object.create(Str.prototype);
  node._tag = "Str";
  node.text = text;
  return node;
};

/** A value built on its first use and shared after: nodes are immutable, so one serves every place. */
const shared = <A>(make: () => A): (() => A) => {
  let value = Option.none<A>();
  return () =>
    Option.getOrElse(value, () => {
      const made = make();
      value = Option.some(made);
      return made;
    });
};

/*
 * Constructor functions for the nodes there is one of per cell (a text or
 * number cell) or per row. An object
 * built by `new` gets exactly the slots its constructor stores, where one
 * built by `Object.create` plus stores gets V8's default slack: 40 bytes a
 * node rather than 56, a sixth of a CSV document's memory (and of the time
 * collecting it). Their prototypes are the classes' own, set on first use.
 */
function TextCell(
  this: { _tag: string; value: string; style: Option.Option<Style> },
  value: string,
  style: Option.Option<Style>,
): void {
  this._tag = "CellText";
  this.value = value;
  this.style = style;
}
function Row(
  this: {
    index: number;
    cells: ReadonlyArray<RowCell>;
    height: Option.Option<number>;
    hidden: Option.Option<boolean>;
  },
  index: number,
  cells: ReadonlyArray<RowCell>,
  height: Option.Option<number>,
): void {
  this.index = index;
  this.cells = cells;
  this.height = height;
  this.hidden = Option.none();
}
function NumberCell(
  this: { _tag: string; value: number; style: Option.Option<Style> },
  value: number,
  style: Option.Option<Style>,
): void {
  this._tag = "CellNumber";
  this.value = value;
  this.style = style;
}

interface Constructors {
  readonly text: new (value: string, style: Option.Option<Style>) => CellText;
  readonly number: new (value: number, style: Option.Option<Style>) => CellNumber;
  readonly row: new (
    index: number,
    cells: ReadonlyArray<RowCell>,
    height: Option.Option<number>,
  ) => SheetRow;
}

const constructors = /*#__PURE__*/ shared((): Constructors => {
  TextCell.prototype = CellText.prototype;
  NumberCell.prototype = CellNumber.prototype;
  Row.prototype = SheetRow.prototype;
  // oxlint-disable-next-line effect/no-chained-type-assertions, effect/avoid-any, typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: a function with the class's prototype that stores exactly the class's fields builds what the class's constructor builds once its struct has accepted them (see the module comment)
  const text = TextCell as unknown as Constructors["text"];
  // oxlint-disable-next-line effect/no-chained-type-assertions, effect/avoid-any, typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: as above
  const number = NumberCell as unknown as Constructors["number"];
  // oxlint-disable-next-line effect/no-chained-type-assertions, effect/avoid-any, typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: as above
  const row = Row as unknown as Constructors["row"];
  return { text, number, row };
});

/** A text cell whose `value` is a string. */
export const trustedText = (value: string): CellText => {
  return new (constructors().text)(value, Option.none());
};

/** A number cell whose `value` is a number (`Schema.Number` accepts every one). */
export const trustedNumber = (value: number): CellNumber => {
  return new (constructors().number)(value, Option.none());
};

/** A boolean cell whose `value` is a boolean. */
const makeBoolean = (value: boolean): CellBoolean => {
  const mutable: Types.Mutable<CellBoolean> = Object.create(CellBoolean.prototype);
  mutable._tag = "CellBoolean";
  mutable.value = value;
  mutable.style = Option.none();
  return mutable;
};

const sharedTrue = /*#__PURE__*/ shared(() => makeBoolean(true));
const sharedFalse = /*#__PURE__*/ shared(() => makeBoolean(false));

/**
 * An unstyled boolean cell: one shared instance per value, since every
 * `true` cell is the same immutable node (a column of booleans would
 * otherwise allocate one per row).
 */
export const trustedBoolean = (value: boolean): CellBoolean =>
  value ? sharedTrue() : sharedFalse();

/** An unstyled blank cell. */
const sharedBlank = /*#__PURE__*/ shared((): CellBlank => {
  const mutable: Types.Mutable<CellBlank> = Object.create(CellBlank.prototype);
  mutable._tag = "CellBlank";
  mutable.style = Option.none();
  return mutable;
});

/** The unstyled blank cell: one shared instance, as every one is the same immutable node. */
export const trustedBlank = (): CellBlank => sharedBlank();

/**
 * `cell` (an instance or a plain cell) with `style`, a valid one, in place of
 * its own.
 */
export const trustedStyled = (
  cell: SheetCell | PlainCell,
  style: Option.Option<Style>,
): SheetCell => {
  if (Predicate.isString(cell)) return new (constructors().text)(cell, style);
  if (Predicate.isNumber(cell)) return new (constructors().number)(cell, style);
  const node = Predicate.isBoolean(cell) ? trustedBoolean(cell) : cell;
  if (Predicate.isTagged(node, "CellText")) return new (constructors().text)(node.value, style);
  if (Predicate.isTagged(node, "CellNumber")) return new (constructors().number)(node.value, style);
  const styled: SheetCell = Object.create(Object.getPrototypeOf(node));
  // `style` is among the node's own fields, so it keeps its place in their order
  return Object.assign(styled, node, { style });
};

/**
 * Whether a value is an instance of one of the cell classes (not a
 * subclass), so the `SheetCell` union would accept it unchanged. A plain
 * object of the right shape is not: the union converts it, so it takes the
 * validating path, as anything else does.
 */
export const isCellInstance = (value: unknown): value is SheetCell => {
  // the prototype compared directly, not `instanceof` (which walks the whole
  // chain for every class it is not): this runs once per cell a reader builds
  if (!Predicate.isObject(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return (
    proto === CellText.prototype ||
    proto === CellNumber.prototype ||
    proto === CellBlank.prototype ||
    proto === CellBoolean.prototype ||
    proto === CellDate.prototype ||
    proto === CellError.prototype ||
    proto === CellFormula.prototype ||
    proto === CellRichText.prototype
  );
};

/**
 * The cell node a row position holds, or `undefined` for a gap: `cellOf`
 * without its `Option`, for code that runs once per cell.
 */
// oxlint-disable-next-line effect/prefer-option-over-null -- read once per cell of a sheet, where an `Option` each would double the allocations
export const cellNode = (position: RowCell): SheetCell | undefined =>
  position === undefined
    ? undefined
    : Predicate.isString(position)
      ? trustedText(position)
      : Predicate.isNumber(position)
        ? trustedNumber(position)
        : Predicate.isBoolean(position)
          ? trustedBoolean(position)
          : position;

/**
 * A row at `index` (a non-negative integer) holding `cells` as its array: cell
 * instances or plain cells by column, `undefined` for a gap, the last a cell.
 */
export const trustedRowOf = (
  index: number,
  cells: ReadonlyArray<RowCell>,
  height: Option.Option<number> = Option.none(),
): SheetRow => {
  return new (constructors().row)(index, cells, height);
};

/**
 * A row at `index` (a non-negative integer) of `[column, cell]` entries whose
 * columns are non-negative integers in strictly ascending order, each cell an
 * instance: each cell at its column, every column between a gap.
 */
export const trustedSparseRow = (
  index: number,
  entries: ReadonlyArray<readonly [number, SheetCell | PlainCell]>,
  height: Option.Option<number> = Option.none(),
): SheetRow => trustedRowOf(index, positional(entries), height);

/**
 * The positional cells of `[column, cell]` entries in strictly ascending
 * column order: an array as long as the last column plus one, `undefined`
 * (never a hole) at each column without an entry.
 */
export const positional = (
  entries: ReadonlyArray<readonly [number, SheetCell | PlainCell]>,
): Array<RowCell> => {
  const cells: Array<RowCell> = Array.from(
    { length: (entries.at(-1)?.[0] ?? -1) + 1 },
    () => undefined,
  );
  entries.forEach(([col, cell]) => {
    cells[col] = cell;
  });
  return cells;
};

/**
 * An unattributed worksheet with no column specs or merges, whose rows are
 * `SheetRow` instances or positional cell arrays (plain rows), in strictly
 * ascending index order.
 */
export const trustedWorksheet = (name: string, rows: ReadonlyArray<WorksheetRow>): Worksheet => {
  const ws: Types.Mutable<Worksheet> = Object.create(Worksheet.prototype);
  ws._tag = "Worksheet";
  ws.attr = Option.none();
  ws.name = name;
  ws.columns = [];
  ws.rows = rows;
  ws.merges = [];
  ws.visibility = Option.none();
  ws.comments = Option.none();
  return ws;
};

/**
 * `ws` with `columns`, `merges` and `visibility` in place of its own, its
 * rows and comments taken as they are (a `Worksheet`'s are already valid); the
 * keys in the order `new Worksheet` gives them.
 */
export const trustedWorksheetLayout = (
  ws: Worksheet,
  columns: ReadonlyArray<SheetColumn>,
  merges: ReadonlyArray<MergeRange>,
  visibility: Option.Option<SheetVisibility>,
): Worksheet => {
  const out: Types.Mutable<Worksheet> = Object.create(Worksheet.prototype);
  out._tag = "Worksheet";
  out.attr = ws.attr;
  out.name = ws.name;
  out.columns = columns;
  out.rows = ws.rows;
  out.merges = merges;
  out.visibility = visibility;
  out.comments = ws.comments;
  return out;
};

/**
 * `ws` with `comments` (non-empty `CellComment` instances) in place of its
 * own, everything else taken as it is, in the order `new Worksheet` gives the
 * keys.
 */
export const trustedWorksheetComments = (
  ws: Worksheet,
  comments: ReadonlyArray<CellComment>,
): Worksheet => {
  const out: Types.Mutable<Worksheet> = Object.create(Worksheet.prototype);
  out._tag = "Worksheet";
  out.attr = ws.attr;
  out.name = ws.name;
  out.columns = ws.columns;
  out.rows = ws.rows;
  out.merges = ws.merges;
  out.visibility = ws.visibility;
  out.comments = Option.some(comments);
  return out;
};
