/**
 * A table's column widths, row heights and hidden rows and columns: a
 * `TST.HeaderStorageBucket` holds the sizes, and the table's
 * `TST.HiddenStatesOwnerArchive` what is hidden, naming each row and column by
 * its UUID.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { SheetColumn } from "../schema/index.ts";
import { embedded, embeddedAll, type Objects, payloadOf, referenced } from "./objects.ts";
import { type Field, getBigInt, getDouble, getFloat, getPacked, parseMessage } from "./protobuf.ts";
import { referencesAt } from "./resolver.ts";
import { FIELDS, TYPE_IDS } from "./schema.generated.ts";
import { isVarint, varintOr0 } from "./varint.ts";

const MODEL = FIELDS["TST.TableModelArchive"];
const STORE = FIELDS["TST.DataStore"];
const HEADER = FIELDS["TST.HeaderStorageBucket.Header"];
const STATES = FIELDS["TST.HiddenStatesArchive"];
const EXTENT = FIELDS["TST.HiddenStateExtentArchive"];
const STATE = FIELDS["TST.HiddenStateExtentArchive.RowOrColumnState"];
const UIDS = FIELDS["TST.ColumnRowUIDMapArchive"];

const BUCKET: ReadonlySet<number> = new Set(TYPE_IDS["TST.HeaderStorageBucket"]);
const UID_MAP: ReadonlySet<number> = new Set(TYPE_IDS["TST.ColumnRowUIDMapArchive"]);

/** The message types {@link tableLayout} looks up. */
export const LAYOUT_TYPES: ReadonlySet<number> = new Set([...BUCKET, ...UID_MAP]);

/** What a row or column has of its own. */
export interface Line {
  /** Its size in points; none for the table's default. */
  readonly size: Option.Option<number>;
  readonly hidden: boolean;
}

/** A table's columns, and the rows with a height of their own or hidden, by index. */
export interface TableLayout {
  readonly columns: ReadonlyArray<SheetColumn>;
  readonly rows: ReadonlyMap<number, Line>;
}

/** The most columns Numbers lets a table have, so that a malformed count can't ask for more. */
const MAX_COLUMNS = 1000;

/** The width in points of a digit of Calibri 11, the default font that column widths count characters of. */
const POINTS_PER_CHARACTER = 5.25;

/** A size to a hundredth: the file holds single-precision floats. */
const rounded = (size: number): number => Math.round(size * 100) / 100;

const isSize = (size: number): boolean => Number.isFinite(size) && size > 0;

/** An embedded `TSP.UUID` as a comparable string. */
export const uuidOf = (uuid: ReadonlyArray<Field>): Option.Option<string> =>
  Option.zipWith(
    getBigInt(uuid, FIELDS["TSP.UUID"].upper),
    getBigInt(uuid, FIELDS["TSP.UUID"].lower),
    (upper, lower) => `${upper}:${lower}`,
  );

/** The indexes an extent hides: by the user, by a filter or in a pivot table. */
const hiddenIn = (
  extents: ReadonlyArray<ReadonlyArray<Field>>,
  uids: ReadonlyArray<Field>,
  sorted: number,
  indexes: number,
): ReadonlySet<number> => {
  const hidden = extents
    .flatMap((extent) => embeddedAll(extent, EXTENT.base_hidden_states))
    .filter((state) =>
      [STATE.user_hidden, STATE.filtered, STATE.pivot_hidden].some((count) =>
        isVarint(state, count, 1),
      ),
    )
    .flatMap((state) => Option.toArray(uuidOf(embedded(state, STATE.row_or_column_uid))));
  if (Array.isReadonlyArrayEmpty(hidden)) return new Set();
  const positions = getPacked(uids, indexes, "varint");
  const indexOf = new Map(
    embeddedAll(uids, sorted).flatMap((uuid, index) =>
      Option.toArray(uuidOf(uuid)).map((key) => [key, positions[index]] as const),
    ),
  );
  return new Set(
    hidden.flatMap((uuid) => Option.toArray(Option.fromUndefinedOr(indexOf.get(uuid)))),
  );
};

/** The rows or columns with a size of their own or hidden, of the first `count`. */
const linesOf = (
  buckets: ReadonlyArray<ReadonlyArray<Field>>,
  hidden: ReadonlySet<number>,
  count: number,
): ReadonlyMap<number, Line> => {
  const lines = new Map<number, Line>();
  for (const bucket of buckets) {
    for (const header of embeddedAll(bucket, FIELDS["TST.HeaderStorageBucket"].headers)) {
      const index = varintOr0(header, HEADER.index);
      const size = Option.filter(getFloat(header, HEADER.size), isSize);
      // where versions before the hidden states kept it
      const isHidden = varintOr0(header, HEADER.hidingState) !== 0;
      if (index < count && (Option.isSome(size) || isHidden))
        lines.set(index, { size: Option.map(size, rounded), hidden: isHidden });
    }
  }
  for (const index of hidden)
    if (index < count)
      lines.set(index, { size: lines.get(index)?.size ?? Option.none(), hidden: true });
  return lines;
};

/** The layout of the table `model`, whose data store is `store`. */
export const tableLayout = (
  objects: Objects,
  model: ReadonlyArray<Field>,
  store: ReadonlyArray<Field>,
): TableLayout => {
  const uids = referenced(objects, model, MODEL.base_column_row_uids, UID_MAP);
  const states = embeddedAll(
    embedded(model, MODEL.hidden_states_owner),
    FIELDS["TST.HiddenStatesOwnerArchive"].hidden_states,
  );
  const extents = (count: number) => states.map((state) => embedded(state, count));
  const columnCount = Math.min(varintOr0(model, MODEL.number_of_columns), MAX_COLUMNS);
  const columns = linesOf(
    [referenced(objects, store, STORE.columnHeaders, BUCKET)],
    hiddenIn(
      extents(STATES.column_hidden_state_extent),
      uids,
      UIDS.sorted_column_uids,
      UIDS.column_index_for_uid,
    ),
    columnCount,
  );
  const rowBuckets = referencesAt(
    embedded(store, STORE.rowHeaders),
    FIELDS["TST.HeaderStorage"].buckets,
  ).flatMap((id) =>
    Option.toArray(
      Option.map(payloadOf(objects, Option.some(id), BUCKET), (bytes) => parseMessage(bytes)),
    ),
  );
  const defaultWidth = Option.filter(getDouble(model, MODEL.default_column_width), isSize);
  return {
    columns: globalThis.Array.from({ length: columnCount }, (_, index) => {
      const line = columns.get(index);
      return new SheetColumn({
        width: Option.map(
          Option.orElse(line?.size ?? Option.none(), () => defaultWidth),
          (points) => rounded(points / POINTS_PER_CHARACTER),
        ),
        hidden: line?.hidden === true ? Option.some(true) : Option.none(),
      });
    }),
    rows: linesOf(
      rowBuckets,
      hiddenIn(
        extents(STATES.row_hidden_state_extent),
        uids,
        UIDS.sorted_row_uids,
        UIDS.row_index_for_uid,
      ),
      varintOr0(model, MODEL.number_of_rows),
    ),
  };
};
