/** Encoders for the objects of one `TST` table, for the Numbers and Pages tests. */

import { ENUMS } from "../../src/iwork/schema.generated.ts";
import { lenField, record, varintField } from "./encode.ts";

export const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s));
export const reference = (field: number, id: number) => lenField(field, varintField(1, id));

/** Little-endian bytes written by a `DataView` setter. */
const le = (size: number, write: (view: DataView) => void): number[] => {
  const view = new DataView(new ArrayBuffer(size));
  write(view);
  return Array.from(new Uint8Array(view.buffer));
};
export const u32 = (n: number) => le(4, (v) => v.setUint32(0, n, true));
export const f64 = (n: number) => le(8, (v) => v.setFloat64(0, n, true));

/** A decimal128: `coefficient` × 10^`exponent`. */
export const decimal = (coefficient: bigint, exponent: number, negative = false) =>
  le(16, (v) => {
    const high =
      (coefficient >> 64n) | (BigInt(exponent + 0x1820) << 49n) | (negative ? 1n << 63n : 0n);
    v.setBigUint64(0, BigInt.asUintN(64, coefficient), true);
    v.setBigUint64(8, high, true);
  });

/** A stored cell: version 5, its type, its flags, and the fields the flags announce. */
export const stored = (
  type: number,
  flags: number,
  fields: ReadonlyArray<number> = [],
  version = 5,
) => [version, type, ...Array.from({ length: 6 }, () => 0), ...u32(flags), ...fields];

/** A position without a stored cell. */
export const GAP: ReadonlyArray<number> = [];

export interface TableSpec {
  /** Each row's cells, {@link GAP} for one that holds nothing; an "absent" row is not stored. */
  readonly rows: ReadonlyArray<ReadonlyArray<ReadonlyArray<number>> | "absent">;
  readonly name?: string;
  readonly wide?: boolean;
  readonly old?: boolean;
  /** Fields of the table model, before the ones the rest of this gives. */
  readonly model?: ReadonlyArray<number>;
}

/** A `TST.TileRowInfo` of these cells. */
const tileRow = (index: number, cells: ReadonlyArray<ReadonlyArray<number>>, wide: boolean) => {
  const buffer: number[] = [];
  const offsets = cells.flatMap((cell) => {
    const at = cell === GAP ? -1 : buffer.length / (wide ? 4 : 1);
    buffer.push(...cell);
    return le(2, (v) => v.setInt16(0, at, true));
  });
  return [
    ...varintField(1, index),
    ...lenField(6, buffer),
    ...lenField(7, offsets),
    ...varintField(8, wide ? 1 : 0),
  ];
};

/** The objects of one table, its `TST.TableInfoArchive` being object `id`. */
export const tableObjects = (id: number, spec: TableSpec): number[] => {
  const columns = Math.max(0, ...spec.rows.map((r) => (r === "absent" ? 0 : r.length)));
  const tile = [
    ...spec.rows.flatMap((cells, i) =>
      cells === "absent" ? [] : lenField(5, tileRow(i, cells, spec.wide === true)),
    ),
    ...varintField(7, spec.old === true ? 0 : 1),
  ];
  const store = [
    ...lenField(3, lenField(1, [...varintField(1, 0), ...reference(2, id + 2)])),
    ...reference(4, id + 3),
    ...reference(17, id + 4),
  ];
  const model = [
    ...(spec.model ?? []),
    ...lenField(4, store),
    ...varintField(6, spec.rows.length),
    ...varintField(7, columns),
    ...lenField(8, utf8(spec.name ?? "Table")),
  ];
  // strings: key 1 in the list, key 2 in a segment of it; rich text: key 1
  const strings = [
    ...lenField(3, [...varintField(1, 1), ...lenField(3, utf8("one"))]),
    ...reference(4, id + 5),
  ];
  const segment = lenField(3, [...varintField(1, 2), ...lenField(3, utf8("two"))]);
  const rich = lenField(3, [...varintField(1, 1), ...reference(9, id + 6)]);
  return [
    ...record(id, [{ type: 6000, payload: reference(2, id + 1) }]),
    ...record(id + 1, [{ type: 6001, payload: model }]),
    ...record(id + 2, [{ type: 6002, payload: tile }]),
    ...record(id + 3, [{ type: 6005, payload: strings }]),
    ...record(id + 4, [{ type: 6005, payload: rich }]),
    ...record(id + 5, [{ type: 6011, payload: segment }]),
    ...record(id + 6, [{ type: 6218, payload: reference(1, id + 7) }]),
    ...record(id + 7, [{ type: 2001, payload: lenField(3, utf8("a\nb\uFFFC")) }]),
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
