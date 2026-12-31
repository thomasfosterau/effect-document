/** Encoders for the objects of one `TST` table, for the Numbers and Pages tests. */

import { ENUMS, FIELDS, TYPE_IDS } from "../../src/iwork/schema.generated.ts";
import { f32, fixedField, lenField, record, varintField } from "./encode.ts";

export const utf8 = (text: string): number[] => Array.from(new TextEncoder().encode(text));
export const reference = (field: number, id: number) => lenField(field, varintField(1, id));

/** Little-endian bytes written by a `DataView` setter. */
const le = (size: number, write: (view: DataView) => void): number[] => {
  const view = new DataView(new ArrayBuffer(size));
  write(view);
  return Array.from(new Uint8Array(view.buffer));
};
export const u32 = (count: number) => le(4, (dataView) => dataView.setUint32(0, count, true));
export const f64 = (count: number) => le(8, (dataView) => dataView.setFloat64(0, count, true));

/** A decimal128: `coefficient` × 10^`exponent`. */
export const decimal = (coefficient: bigint, exponent: number, negative = false) =>
  le(16, (dataView) => {
    const high =
      (coefficient >> 64n) | (BigInt(exponent + 0x1820) << 49n) | (negative ? 1n << 63n : 0n);
    dataView.setBigUint64(0, BigInt.asUintN(64, coefficient), true);
    dataView.setBigUint64(8, high, true);
  });

/** A stored cell: version 5, its type, its flags, and the fields the flags announce. */
export const stored = (
  type: number,
  flags: number,
  fields: ReadonlyArray<number> = [],
  version = 5,
) => [version, type, ...Array.from({ length: 6 }, () => 0), ...u32(flags), ...fields];

/** A cell of the layout before Numbers 5, whose type moved in its version 4. */
export const storedOld = (
  type: number,
  flags: number,
  fields: ReadonlyArray<number> = [],
  version = 4,
) => [
  version,
  ...(version === 4 ? [type, 99, 0] : [99, type, 0]),
  ...u32(flags),
  ...(version > 1 ? u32(0) : []),
  ...fields,
];

/** A position without a stored cell. */
export const GAP: ReadonlyArray<number> = [];

export interface TableSpec {
  /** Each row's cells, {@link GAP} for one that holds nothing; an "absent" row is not stored. */
  readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>> | "absent">;
  readonly name?: string;
  readonly wide?: boolean;
  /** Whether the cells are in the layout before Numbers 5. */
  readonly old?: boolean;
  /** Fields of the table model, before the ones the rest of this gives. */
  readonly model?: ReadonlyArray<number>;
  /** The storage of its rich text cells, in place of one of "a\nb" and an attachment. */
  readonly text?: (id: number) => ReadonlyArray<number>;
  /** The nodes of its formulas, the first of key 1. */
  readonly formulas?: ReadonlyArray<ReadonlyArray<number>>;
  /** The `TSK.FormatStructArchive`s of its cells, the first of key 1. */
  readonly formats?: ReadonlyArray<ReadonlyArray<number>>;
  /** The number of the UUID other tables' formulas know it by. */
  readonly owner?: number;
  readonly rowLayout?: LayoutSpec;
  readonly columnLayout?: LayoutSpec;
}

/** How a table's rows or columns are laid out. */
interface LayoutSpec {
  /** Each header: an index, its size and its `hidingState`. */
  readonly headers?: ReadonlyArray<readonly [index: number, size: number, hiding?: number]>;
  /** The indexes hidden, with the field of `RowOrColumnState` that says why. */
  readonly hidden?: ReadonlyArray<readonly [index: number, reason: number]>;
}

const uuid = (count: number) => [...varintField(1, count), ...varintField(2, 7)];

/** A `TST.HeaderStorageBucket`. */
const bucket = ({ headers = [] }: LayoutSpec) =>
  headers.flatMap(([index, size, hiding = 0]) =>
    lenField(2, [
      ...varintField(1, index),
      ...fixedField(2, 5, f32(size)),
      ...varintField(3, hiding),
    ]),
  );

/** A `TST.HiddenStateExtentArchive`: index `i` has the UUID `100 - i`. */
const extent = ({ hidden = [] }: LayoutSpec) =>
  hidden.flatMap(([index, reason]) =>
    lenField(2, [...lenField(1, uuid(100 - index)), ...varintField(reason, 1)]),
  );

/** The UUIDs of the first `count` indexes, sorted, and the index of each. */
const uuidMap = (sorted: number, indexes: number, count: number) => {
  const order = Array.from({ length: count }, (_, index) => count - 1 - index);
  return [
    ...order.flatMap((index) => lenField(sorted, uuid(100 - index))),
    ...order.flatMap((index) => varintField(indexes, index)),
  ];
};

const ROW = FIELDS["TST.TileRowInfo"];

/** A `TST.TileRowInfo` of these cells. */
const tileRow = (
  index: number,
  cells: ReadonlyArray<ReadonlyArray<number>>,
  wide: boolean,
  old: boolean,
) => {
  const buffer: number[] = [];
  const offsets = cells.flatMap((cell) => {
    const at = cell === GAP ? -1 : buffer.length / (wide ? 4 : 1);
    buffer.push(...cell);
    return le(2, (dataView) => dataView.setInt16(0, at, true));
  });
  return [
    ...varintField(1, index),
    ...lenField(old ? ROW.cell_storage_buffer_pre_bnc : ROW.cell_storage_buffer, buffer),
    ...lenField(old ? ROW.cell_offsets_pre_bnc : ROW.cell_offsets, offsets),
    ...varintField(8, wide ? 1 : 0),
  ];
};

/** The objects of one table, its `TST.TableInfoArchive` being object `id`. */
export const tableObjects = (id: number, spec: TableSpec): number[] => {
  const columns = Math.max(0, ...spec.rows.map((row) => (row === "absent" ? 0 : row.length)));
  const tile = [
    ...spec.rows.flatMap((cells, index) =>
      cells === "absent"
        ? []
        : lenField(5, tileRow(index, cells, spec.wide === true, spec.old === true)),
    ),
    ...varintField(7, spec.old === true ? 0 : 1),
  ];
  const { rowLayout = {}, columnLayout = {} } = spec;
  const store = [
    ...lenField(1, reference(2, id + 8)),
    ...reference(2, id + 9),
    ...lenField(3, lenField(1, [...varintField(1, 0), ...reference(2, id + 2)])),
    ...reference(4, id + 3),
    ...reference(17, id + 4),
    ...reference(FIELDS["TST.DataStore"].formula_table, id + 11),
    ...reference(
      FIELDS["TST.DataStore"][spec.old === true ? "format_table_pre_bnc" : "format_table"],
      id + 13,
    ),
  ];
  const model = [
    ...(spec.model ?? []),
    ...lenField(4, store),
    ...varintField(6, spec.rows.length),
    ...varintField(7, columns),
    ...lenField(8, utf8(spec.name ?? "Table")),
    ...reference(46, id + 10),
    ...lenField(
      FIELDS["TST.TableModelArchive"].haunted_owner,
      lenField(FIELDS["TSCE.HauntedOwnerArchive"].owner_uid, uuid(1000 + id)),
    ),
    ...lenField(
      70,
      lenField(2, [...lenField(2, extent(columnLayout)), ...lenField(3, extent(rowLayout))]),
    ),
  ];
  // strings: key 1 in the list, key 2 in a segment of it; rich text: key 1
  const strings = [
    ...lenField(3, [...varintField(1, 1), ...lenField(3, utf8("one"))]),
    ...reference(4, id + 5),
  ];
  const segment = lenField(3, [...varintField(1, 2), ...lenField(3, utf8("two"))]);
  const formulas = (spec.formulas ?? []).flatMap((nodes, index) =>
    lenField(3, [
      ...varintField(1, index + 1),
      ...lenField(FIELDS["TST.TableDataList.ListEntry"].formula, lenField(1, nodes)),
    ]),
  );
  const formats = (spec.formats ?? []).flatMap((format, index) =>
    lenField(3, [
      ...varintField(1, index + 1),
      ...lenField(FIELDS["TST.TableDataList.ListEntry"].format, format),
    ]),
  );
  const DEPENDENCY = FIELDS["TSCE.FormulaOwnerDependenciesArchive"];
  const rich = lenField(3, [...varintField(1, 1), ...reference(9, id + 6)]);
  return [
    ...record(id, [{ type: 6000, payload: reference(2, id + 1) }]),
    ...record(id + 1, [{ type: 6001, payload: model }]),
    ...record(id + 2, [{ type: 6002, payload: tile }]),
    ...record(id + 3, [{ type: 6005, payload: strings }]),
    ...record(id + 4, [{ type: 6005, payload: rich }]),
    ...record(id + 5, [{ type: 6011, payload: segment }]),
    ...record(id + 6, [{ type: 6218, payload: reference(1, id + 7) }]),
    ...(spec.text?.(id + 7) ??
      record(id + 7, [{ type: 2001, payload: lenField(3, utf8("a\nb\uFFFC")) }])),
    ...record(id + 8, [{ type: 6006, payload: bucket(rowLayout) }]),
    ...record(id + 9, [{ type: 6006, payload: bucket(columnLayout) }]),
    ...record(id + 10, [
      { type: 6267, payload: [...uuidMap(1, 2, columns), ...uuidMap(4, 5, spec.rows.length)] },
    ]),
    ...record(id + 11, [{ type: 6005, payload: formulas }]),
    ...record(id + 13, [{ type: 6005, payload: formats }]),
    ...record(id + 12, [
      {
        type: TYPE_IDS["TSCE.FormulaOwnerDependenciesArchive"][0],
        payload: [
          ...lenField(DEPENDENCY.formula_owner_uid, uuid(1000 + id)),
          // the kind that ties a table to the UUID formulas use
          ...varintField(DEPENDENCY.owner_kind, 35),
          ...lenField(DEPENDENCY.base_owner_uid, uuid(spec.owner ?? id)),
        ],
      },
    ]),
  ];
};

/** One axis of a merge's range: an index alone stands for a one-long range. */
const span = (field: number, [from = 0, to]: ReadonlyArray<number>) =>
  lenField(field, [...varintField(1, from), ...(to === undefined ? [] : varintField(2, to))]);

/** A merge kept as a range formula. */
export const merge = (rows: ReadonlyArray<number>, cols: ReadonlyArray<number>) => {
  const node = [
    ...varintField(1, ENUMS["TSCE.ASTNodeArrayArchive.ASTNodeType"].COLON_TRACT_NODE),
    ...lenField(40, [...span(3, cols), ...span(4, rows)]),
  ];
  return lenField(3, [...varintField(1, 0), ...lenField(2, lenField(1, lenField(1, node)))]);
};
