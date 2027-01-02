/**
 * Numbers tables: `TST.TableModelArchive` → its data store's tiles → each
 * row's packed cell buffer. The layout is reverse-engineered, following
 * numbers-parser (MIT). Plain loops where the code runs per cell.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Struct from "effect/Struct";
import { cell, MergeRange, type SheetRow, sparseRow, Style, styledCell } from "../schema/index.ts";
import { type LossSeverity } from "../profile/index.ts";
import { logDiagnostic } from "../io/index.ts";
import type { IworkApp } from "./app.ts";
import { codecError } from "./errors.ts";
import { type CellFormat, FORMAT_TYPES, makeFormatReader } from "./formats.ts";
import { type FormulaNodes, formulaNodes } from "./formula.ts";
import { LAYOUT_TYPES, type TableLayout, tableLayout, uuidOf } from "./layout.ts";
import { embedded, embeddedAll, type Objects, payloadOf, referenced } from "./objects.ts";
import { decodeUtf8, type Field, getBytes, getVarint, parseMessage } from "./protobuf.ts";
import { TSWP_STORAGE_ARCHIVE } from "./registry.ts";
import { referenceAt, referencesAt } from "./resolver.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "./schema.generated.ts";
import { storageText } from "./text.ts";
import { isVarint, varintOr0 } from "./varint.ts";

const INFO = FIELDS["TST.TableInfoArchive"];
const MODEL = FIELDS["TST.TableModelArchive"];
const STORE = FIELDS["TST.DataStore"];
const TILES = FIELDS["TST.TileStorage"];
const TILE_REF = FIELDS["TST.TileStorage.Tile"];
const TILE = FIELDS["TST.Tile"];
const ROW = FIELDS["TST.TileRowInfo"];
const LIST = FIELDS["TST.TableDataList"];
const ENTRY = FIELDS["TST.TableDataList.ListEntry"];
const RANGE =
  FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive.ASTColonTractAbsoluteRangeArchive"];
const TRACT = FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive"];
const NODE = FIELDS["TSCE.ASTNodeArrayArchive.ASTNodeArchive"];

const TABLE_INFO: ReadonlySet<number> = new Set(TYPE_IDS["TST.TableInfoArchive"]);
const TABLE_MODEL: ReadonlySet<number> = new Set(TYPE_IDS["TST.TableModelArchive"]);
const TILE_TYPE: ReadonlySet<number> = new Set(TYPE_IDS["TST.Tile"]);
const DATA_LIST: ReadonlySet<number> = new Set(TYPE_IDS["TST.TableDataList"]);
const DATA_LIST_SEGMENT: ReadonlySet<number> = new Set(TYPE_IDS["TST.TableDataListSegment"]);
const RICH_TEXT: ReadonlySet<number> = new Set(TYPE_IDS["TST.RichTextPayloadArchive"]);
const DEPENDENCIES: ReadonlySet<number> = new Set(TYPE_IDS["TSCE.FormulaOwnerDependenciesArchive"]);
const MERGE_MAP: ReadonlySet<number> = new Set(TYPE_IDS["TST.MergeRegionMapArchive"]);

/** The message types {@link makeTableReader} looks up. */
export const TABLE_TYPES: ReadonlySet<number> = new Set([
  ...TABLE_INFO,
  ...TABLE_MODEL,
  ...TILE_TYPE,
  ...DATA_LIST,
  ...DATA_LIST_SEGMENT,
  ...RICH_TEXT,
  ...MERGE_MAP,
  ...DEPENDENCIES,
  ...LAYOUT_TYPES,
  ...FORMAT_TYPES,
  ...TSWP_STORAGE_ARCHIVE,
]);

/** What a table holds that its cells can't say: counts, for the reader's diagnostics. */
export interface TableLosses {
  /** Formulas read as their last result. */
  formulas: number;
  /** Durations, read as a number of days. */
  durations: number;
  /** Rich text cells with lists, read without their labels. */
  richText: number;
  /** Cells with a comment, which is not read. */
  comments: number;
  /** Cells whose format Excel has no equivalent of, or only a near one. */
  formats: number;
  /** Cells of an unknown layout or type, left empty. */
  unknownCells: number;
}

/** No losses yet: what {@link makeTableReader} counts into. */
export const noLosses = (): TableLosses => ({
  formulas: 0,
  durations: 0,
  richText: 0,
  comments: 0,
  formats: 0,
  unknownCells: 0,
});

/** A table's name and contents. */
export interface NumbersTable {
  readonly name: string;
  /** Whether the table shows its name above it. */
  readonly named: boolean;
  readonly rows: ReadonlyArray<SheetRow>;
  readonly merges: ReadonlyArray<MergeRange>;
  /** The text storages of its rich text cells, by `row:column`. */
  readonly richText: ReadonlyMap<string, bigint>;
  /** The formulas of its cells, by `row:column`. */
  readonly formulas: ReadonlyMap<string, FormulaNodes>;
  /** The UUID formulas refer to it by. */
  readonly uuid: () => Option.Option<string>;
  /** Its column widths, row heights and hidden rows and columns. */
  readonly layout: TableLayout;
  /** Its size, empty rows and columns included, and how many of the first and last rows are headers and footers, and of the first columns headers. */
  readonly size: { readonly rows: number; readonly columns: number };
  readonly headerRows: number;
  readonly headerColumns: number;
  readonly footerRows: number;
}

/** A table without cells: what stands in for one that can't be read. */
export const EMPTY_TABLE: NumbersTable = {
  name: "",
  named: false,
  rows: [],
  merges: [],
  richText: new Map(),
  formulas: new Map(),
  uuid: Option.none,
  layout: { columns: [], rows: new Map() },
  size: { rows: 0, columns: 0 },
  headerRows: 0,
  headerColumns: 0,
  footerRows: 0,
};

/** A data list's entries by key, those of its segments included. */
const dataList = <A>(
  objects: Objects,
  store: ReadonlyArray<Field>,
  count: number,
  read: (entry: ReadonlyArray<Field>) => A,
): ReadonlyMap<number, A> => {
  const list = referenced(objects, store, count, DATA_LIST);
  const segments = referencesAt(list, LIST.segments).flatMap((id) =>
    Array.fromOption(
      Option.map(payloadOf(objects, Option.some(id), DATA_LIST_SEGMENT), (bytes) =>
        parseMessage(bytes),
      ),
    ),
  );
  const out = new Map<number, A>();
  for (const holder of [list, ...segments]) {
    for (const entry of embeddedAll(holder, LIST.entries)) {
      const key = getVarint(entry, ENTRY.key);
      if (Option.isSome(key)) out.set(key.value, read(entry));
    }
  }
  return out;
};

/** A rich text: its storage, and that storage's text. */
interface RichText {
  readonly storage: Option.Option<bigint>;
  readonly text: string;
}

const richText =
  (objects: Objects) =>
  (entry: ReadonlyArray<Field>): RichText => {
    const storage = referenceAt(
      referenced(objects, entry, ENTRY.rich_text_payload, RICH_TEXT),
      FIELDS["TST.RichTextPayloadArchive"].storage,
    );
    return {
      storage,
      text: Option.match(payloadOf(objects, storage, TSWP_STORAGE_ARCHIVE), {
        onNone: () => "",
        onSome: storageText,
      }),
    };
  };

// ---------------------------------------------------------------------------
// Cells
// ---------------------------------------------------------------------------

/** The cell layout version since Numbers 5. */
const CELL_VERSION = 5;
/** Version, type, and at byte 8 the flags saying which optional fields follow. */
const CELL_HEADER = 12;

// The optional fields read, in the order they are stored.
const HAS_DECIMAL = 0x1;
const HAS_DOUBLE = 0x2;
const HAS_SECONDS = 0x4;
const HAS_STRING = 0x8;
const HAS_RICH_TEXT = 0x10;
// Fields after those, whose presence is all that is used.
const HAS_FORMULA = 0x200;
const HAS_COMMENT = 0x80000;
// The keys of its formats, one for each kind of value it has had.
const HAS_NUMBER_FORMAT = 0x2000;
const HAS_CURRENCY_FORMAT = 0x4000;
const HAS_DATE_FORMAT = 0x8000;
const HAS_DURATION_FORMAT = 0x10000;
const HAS_TEXT_FORMAT = 0x20000;

const TYPE_EMPTY = 0;
const TYPE_NUMBER = 2;
const TYPE_TEXT = 3;
const TYPE_DATE = 5;
const TYPE_BOOLEAN = 6;
const TYPE_DURATION = 7;
const TYPE_ERROR = 8;
const TYPE_RICH_TEXT = 9;
const TYPE_CURRENCY = 10;

/** 2001-01-01 as a Unix time in milliseconds, which dates count seconds from; they have no time zone, so are read as UTC. */
const EPOCH = 978_307_200_000;
const MAX_TIME = 8.64e15;
const SECONDS_PER_DAY = 86_400;

/** Numbers keeps no error literal; this is Excel's most general one. */
const ERROR_LITERAL = "#VALUE!";

const DECIMAL_BIAS = 0x1820;

/** A little-endian decimal128 (a 113-bit integer coefficient and an exponent), as the nearest double. */
const readDecimal = (view: DataView, at: number): number => {
  const w0 = view.getUint32(at, true);
  const w1 = view.getUint32(at + 4, true);
  const w2 = view.getUint32(at + 8, true);
  const w3 = view.getUint32(at + 12, true);
  const exponent = ((w3 >>> 17) & 0x3fff) - DECIMAL_BIAS;
  const high = w3 & 0x1ffff;
  const negative = w3 >>> 31 === 1;
  let magnitude: number;
  if (high === 0 && w2 === 0 && w1 < 0x200000 && exponent <= 0 && exponent >= -22) {
    // an exact coefficient over an exact power of ten: one correctly rounded division
    magnitude = (w1 * 0x1_0000_0000 + w0) / 10 ** -exponent;
  } else {
    const coefficient =
      (((((BigInt(high) << 32n) | BigInt(w2)) << 32n) | BigInt(w1)) << 32n) | BigInt(w0);
    magnitude = Number(`${coefficient}e${exponent}`);
  }
  return negative && magnitude !== 0 ? -magnitude : magnitude;
};

/** What a cell holds by reference: its table's strings and rich texts. */
interface Lists {
  readonly strings: ReadonlyMap<number, string>;
  readonly richTexts: ReadonlyMap<number, RichText>;
  readonly formulas: ReadonlyMap<number, FormulaNodes>;
  /** The formats that need a number format in Excel. */
  readonly formats: ReadonlyMap<number, CellFormat>;
  /** The style of each number format. */
  readonly styles: Map<string, Style>;
}

type CellValue = Parameters<typeof sparseRow>[1][number][1];

/** Where a cell's optional fields are in its row's buffer: -1 for one it doesn't have. */
interface FieldOffsets {
  readonly decimal: number;
  readonly double: number;
  readonly seconds: number;
  readonly string: number;
  readonly richText: number;
}

/** Locate the optional fields `flags` announces, checking that they are all inside the buffer. */
const fieldOffsets = (view: DataView, at: number, flags: number): FieldOffsets => {
  let pos = at + CELL_HEADER;
  const take = (flag: number, size: number): number => {
    if ((flags & flag) === 0) return -1;
    const start = pos;
    pos += size;
    return start;
  };
  const offsets = {
    decimal: take(HAS_DECIMAL, 16),
    double: take(HAS_DOUBLE, 8),
    seconds: take(HAS_SECONDS, 8),
    string: take(HAS_STRING, 4),
    richText: take(HAS_RICH_TEXT, 4),
  };
  checkInside(view, at, pos);
  return offsets;
};

const checkInside = (view: DataView, at: number, end: number): void => {
  if (end > view.byteLength)
    throw codecError("Truncated", `cell at ${at} runs past its row's ${view.byteLength} bytes`);
};

const doubleAt = (view: DataView, at: number): number => (at < 0 ? 0 : view.getFloat64(at, true));

/** The text a cell names by its key in one of the table's lists. */
const listed = (view: DataView, at: number, list: ReadonlyMap<number, string>): string =>
  (at < 0 ? undefined : list.get(view.getUint32(at, true))) ?? "";

/** The rich text a cell names by its key; undefined when there is none. */
const richTextAt = (view: DataView, at: number, lists: Lists): RichText | undefined =>
  at < 0 ? undefined : lists.richTexts.get(view.getUint32(at, true));

/** A stored date's cell; undefined when it is outside what a `Date` holds. */
const dateCell = (seconds: number): CellValue | undefined => {
  const time = Math.round(EPOCH + seconds * 1000);
  // oxlint-disable-next-line effect/use-clock-service -- a stored time, not the current one
  return Math.abs(time) <= MAX_TIME ? cell.date(new Date(time)) : undefined;
};

/** A cell's value by its type; undefined when the type is unknown or the value isn't representable. */
const cellValue = (
  view: DataView,
  type: number,
  at: FieldOffsets,
  lists: Lists,
): CellValue | undefined => {
  // oxlint-disable-next-line effect/prefer-match-over-switch -- runs once per cell of a table
  switch (type) {
    case TYPE_NUMBER:
    case TYPE_CURRENCY:
      return at.decimal < 0 ? doubleAt(view, at.double) : readDecimal(view, at.decimal);
    case TYPE_TEXT:
      return listed(view, at.string, lists.strings);
    case TYPE_DATE:
      return dateCell(doubleAt(view, at.seconds));
    case TYPE_BOOLEAN:
      return doubleAt(view, at.double) > 0;
    case TYPE_DURATION:
      return doubleAt(view, at.double) / SECONDS_PER_DAY;
    case TYPE_ERROR:
      return cell.error(ERROR_LITERAL);
    case TYPE_RICH_TEXT:
      return richTextAt(view, at.richText, lists)?.text ?? "";
    default:
      return undefined;
  }
};

/** The cell stored at `at` of a row's buffer; undefined when it is empty or not readable. */
const readCell = (
  view: DataView,
  at: number,
  lists: Lists,
  losses: TableLosses,
): CellValue | undefined => {
  checkInside(view, at, at + CELL_HEADER);
  if (view.getUint8(at) !== CELL_VERSION) {
    losses.unknownCells++;
    return undefined;
  }
  const type = view.getUint8(at + 1);
  const flags = view.getUint32(at + 8, true);
  if ((flags & HAS_COMMENT) !== 0) losses.comments++;
  if (type === TYPE_EMPTY) return undefined;
  const value = cellValue(view, type, fieldOffsets(view, at, flags), lists);
  if (value === undefined || (Predicate.isNumber(value) && !Number.isFinite(value))) {
    losses.unknownCells++;
    return undefined;
  }
  if ((flags & HAS_FORMULA) !== 0) losses.formulas++;
  if (type === TYPE_DURATION) losses.durations++;
  return value;
};

/** The key stored for `flag`, after the fields of the lower flags: the first is 16 bytes, two are 8 and the rest 4. */
const keyAt = (view: DataView, at: number, flag: number): number => {
  const flags = view.getUint32(at + 8, true);
  let pos = at + CELL_HEADER;
  for (let bit = 1; bit < flag; bit <<= 1) {
    if ((flags & bit) !== 0) pos += bit === HAS_DECIMAL ? 16 : bit < HAS_STRING ? 8 : 4;
  }
  checkInside(view, at, pos + 4);
  return view.getUint32(pos, true);
};

/** The flag of the format in use for a value of `type`; 0 for a type that has none. */
const formatFlag = (type: number, flags: number): number => {
  // oxlint-disable-next-line effect/prefer-match-over-switch -- runs once per cell of a table
  switch (type) {
    case TYPE_NUMBER:
      return (flags & HAS_NUMBER_FORMAT) === 0 ? HAS_CURRENCY_FORMAT : HAS_NUMBER_FORMAT;
    case TYPE_CURRENCY:
      return HAS_CURRENCY_FORMAT;
    case TYPE_DATE:
      return HAS_DATE_FORMAT;
    case TYPE_DURATION:
      return HAS_DURATION_FORMAT;
    case TYPE_TEXT:
      return HAS_TEXT_FORMAT;
    default:
      return 0;
  }
};

/** `value` with the format of `key` in its table's list as its style. */
const withListedFormat = (
  value: CellValue,
  key: number,
  lists: Lists,
  losses: TableLosses,
): CellValue => {
  const format = lists.formats.get(key);
  if (format === undefined) return value;
  const shown = format(Predicate.isNumber(value) ? value : 0);
  if (!shown.exact) losses.formats++;
  if (Option.isNone(shown.code)) return value;
  const code = shown.code.value;
  let style = lists.styles.get(code);
  if (style === undefined) {
    style = Style.make({ numberFormat: Option.some(code) });
    lists.styles.set(code, style);
  }
  return styledCell(value, style);
};

/** `value`, the cell stored at `at`, with its format as its style. */
const withFormat = (
  view: DataView,
  at: number,
  value: CellValue,
  lists: Lists,
  losses: TableLosses,
): CellValue => {
  const flags = view.getUint32(at + 8, true);
  const flag = formatFlag(view.getUint8(at + 1), flags);
  return (flags & flag) === 0 || lists.formats.size === 0
    ? value
    : withListedFormat(value, keyAt(view, at, flag), lists, losses);
};

const NONE = new Uint8Array(0);

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** A row's cells with their columns. */
type RowCells = ReadonlyArray<readonly [number, CellValue]>;

/** What a table's cells have besides a value, by `row:column`: a rich text's storage, a formula. */
interface CellExtras {
  readonly richText: Map<string, bigint>;
  readonly formulas: Map<string, FormulaNodes>;
}

/** Note the storage of the rich text whose key is at `at`. */
const noteRichText = (
  view: DataView,
  at: number,
  lists: Lists,
  position: string,
  extras: CellExtras,
): void => {
  const storage = richTextAt(view, at, lists)?.storage ?? Option.none();
  if (Option.isSome(storage)) extras.richText.set(position, storage.value);
};

/** Note the formula of the cell at `at`. */
const noteFormula = (
  view: DataView,
  at: number,
  lists: Lists,
  position: string,
  extras: CellExtras,
): void => {
  const nodes = lists.formulas.get(keyAt(view, at, HAS_FORMULA));
  if (nodes !== undefined) extras.formulas.set(position, nodes);
};

// The layout before Numbers 5, which later versions still write beside their own.

/** The last version of the older layout; from it on the type is at byte 1, before at byte 2. */
const OLD_CELL_VERSION = 4;

// The older layout's flags, at byte 4. All its fields are 4 bytes, but for the double and the seconds.
const OLD_FORMAT = 0x4;
const OLD_FORMULA = 0x8;
const OLD_RICH_TEXT = 0x200;
const OLD_COMMENT = 0x1000;
const OLD_STRING = 0x10;
const OLD_DOUBLE = 0x20;
const OLD_SECONDS = 0x40;
/** The flags in the order their fields are stored, which isn't the order of their bits. */
const OLD_FIELDS = [
  0x2, // cell style
  0x80, // text style
  0x400, // conditional style
  0x800, // and which of its rules holds
  OLD_FORMAT,
  OLD_FORMULA,
  0x100, // formula error
  OLD_RICH_TEXT,
  OLD_COMMENT,
  0x2000, // import warnings
  OLD_STRING,
  OLD_DOUBLE,
  OLD_SECONDS,
];

/** Where the field of `flag` is in a cell of the older layout; -1 when it has none. */
const oldFieldAt = (view: DataView, at: number, flag: number): number => {
  const flags = view.getUint32(at + 4, true);
  if ((flags & flag) === 0) return -1;
  // the first version's header is shorter
  let pos = at + (view.getUint8(at) > 1 ? CELL_HEADER : 8);
  for (const field of OLD_FIELDS) {
    const size = field === OLD_DOUBLE || field === OLD_SECONDS ? 8 : 4;
    if (field === flag) {
      checkInside(view, at, pos + size);
      return pos;
    }
    if ((flags & field) !== 0) pos += size;
  }
  return -1;
};

/** The cell of the older layout stored at `at`, whose formula is always read as its last result. */
const readOldCell = (
  view: DataView,
  at: number,
  lists: Lists,
  losses: TableLosses,
  position: string,
  extras: CellExtras,
): CellValue | undefined => {
  checkInside(view, at, at + 8);
  const version = view.getUint8(at);
  if (version === 0 || version > OLD_CELL_VERSION) {
    losses.unknownCells++;
    return undefined;
  }
  const type = view.getUint8(at + (version === OLD_CELL_VERSION ? 1 : 2));
  const flags = view.getUint32(at + 4, true);
  if ((flags & OLD_COMMENT) !== 0) losses.comments++;
  if (type === TYPE_EMPTY) return undefined;
  const fields: FieldOffsets = {
    decimal: -1,
    double: oldFieldAt(view, at, OLD_DOUBLE),
    seconds: oldFieldAt(view, at, OLD_SECONDS),
    string: oldFieldAt(view, at, OLD_STRING),
    richText: oldFieldAt(view, at, OLD_RICH_TEXT),
  };
  const value = cellValue(view, type, fields, lists);
  if (value === undefined || (Predicate.isNumber(value) && !Number.isFinite(value))) {
    losses.unknownCells++;
    return undefined;
  }
  if ((flags & OLD_FORMULA) !== 0) losses.formulas++;
  if (type === TYPE_DURATION) losses.durations++;
  if (type === TYPE_RICH_TEXT) noteRichText(view, fields.richText, lists, position, extras);
  const format = oldFieldAt(view, at, OLD_FORMAT);
  return format < 0 ? value : withListedFormat(value, view.getUint32(format, true), lists, losses);
};

/** A tile row's cells, in column order: `cell_offsets` holds a signed 16-bit offset per column, -1 for none. */
const readRow = (
  row: ReadonlyArray<Field>,
  index: number,
  columns: number,
  lists: Lists,
  losses: TableLosses,
  extras: CellExtras,
): RowCells => {
  const buffer = getBytes(row, ROW.cell_storage_buffer);
  const offsets = getBytes(row, ROW.cell_offsets);
  if (Option.isNone(buffer) || Option.isNone(offsets)) return [];
  const cells = viewOf(buffer.value);
  const starts = viewOf(offsets.value);
  const unit = isVarint(row, ROW.has_wide_offsets, 1) ? 4 : 1;
  const count = Math.min(columns, starts.byteLength >> 1);
  const entries: Array<readonly [number, CellValue]> = [];
  for (let col = 0; col < count; col++) {
    const start = starts.getInt16(col * 2, true);
    if (start < 0) continue;
    const value = readCell(cells, start * unit, lists, losses);
    if (value === undefined) continue;
    entries.push([col, withFormat(cells, start * unit, value, lists, losses)]);
    if (cells.getUint8(start * unit + 1) === TYPE_RICH_TEXT)
      noteRichText(
        cells,
        fieldOffsets(cells, start * unit, cells.getUint32(start * unit + 8, true)).richText,
        lists,
        `${index}:${col}`,
        extras,
      );
    if ((cells.getUint32(start * unit + 8, true) & HAS_FORMULA) !== 0)
      noteFormula(cells, start * unit, lists, `${index}:${col}`, extras);
  }
  return entries;
};

/** {@link readRow} for a row of the older layout. */
const readOldRow: typeof readRow = (row, index, columns, lists, losses, extras) => {
  const cells = viewOf(
    Option.getOrElse(getBytes(row, ROW.cell_storage_buffer_pre_bnc), () => NONE),
  );
  const starts = viewOf(Option.getOrElse(getBytes(row, ROW.cell_offsets_pre_bnc), () => NONE));
  const count = Math.min(columns, starts.byteLength >> 1);
  const entries: Array<readonly [number, CellValue]> = [];
  for (let col = 0; col < count; col++) {
    const start = starts.getInt16(col * 2, true);
    if (start < 0) continue;
    const value = readOldCell(cells, start, lists, losses, `${index}:${col}`, extras);
    if (value !== undefined) entries.push([col, value]);
  }
  return entries;
};

/** Rows per tile when the storage doesn't say. */
const DEFAULT_TILE_SIZE = 256;

/** Whether a tile was last saved before Numbers 5, in the older cell layout. */
const isOld = (tile: ReadonlyArray<Field>): boolean => !isVarint(tile, TILE.last_saved_in_BNC, 1);

/** The rows of the table's tiles that have cells, by index. */
const readTiles = (
  objects: Objects,
  model: ReadonlyArray<Field>,
  store: ReadonlyArray<Field>,
  losses: TableLosses,
  extras: CellExtras,
  formatOf: ReturnType<typeof makeFormatReader>,
): ReadonlyMap<number, RowCells> => {
  const rowCount = varintOr0(model, MODEL.number_of_rows);
  const columns = varintOr0(model, MODEL.number_of_columns);
  const formatsIn = (list: number): Lists["formats"] =>
    new Map(
      globalThis.Array.from(
        dataList(objects, store, list, (entry) => formatOf(embedded(entry, ENTRY.format))),
      ).flatMap(([key, format]) =>
        Option.toArray(Option.map(format, (known) => [key, known] as const)),
      ),
    );
  const lists: Lists = {
    strings: dataList(objects, store, STORE.stringTable, (entry) => {
      return Option.match(getBytes(entry, ENTRY.string), { onNone: () => "", onSome: decodeUtf8 });
    }),
    richTexts: dataList(objects, store, STORE.rich_text_table, richText(objects)),
    formulas: dataList(objects, store, STORE.formula_table, (entry) =>
      formulaNodes(embedded(entry, ENTRY.formula)),
    ),
    formats: formatsIn(STORE.format_table),
    styles: new Map(),
  };
  const storage = embedded(store, STORE.tiles);
  const tileSize = varintOr0(storage, TILES.tile_size) || DEFAULT_TILE_SIZE;
  const tiles = embeddedAll(storage, TILES.tiles)
    .map((ref) => ({
      first: varintOr0(ref, TILE_REF.tileid) * tileSize,
      tile: referenced(objects, ref, TILE_REF.tile, TILE_TYPE),
    }))
    .filter(({ tile }) => Array.isReadonlyArrayNonEmpty(tile));
  const oldLists = tiles.some(({ tile }) => isOld(tile))
    ? { ...lists, formats: formatsIn(STORE.format_table_pre_bnc) }
    : lists;
  const rows = new Map<number, RowCells>();
  for (const { first, tile } of tiles) {
    const old = isOld(tile);
    const readCells = old ? readOldRow : readRow;
    const known = old ? oldLists : lists;
    for (const row of embeddedAll(tile, TILE.rowInfos)) {
      const index = first + varintOr0(row, ROW.tile_row_index);
      if (index < rowCount) rows.set(index, readCells(row, index, columns, known, losses, extras));
    }
  }
  return rows;
};

/** The table's rows that have cells, in order. */
const readRows = (...args: Parameters<typeof readTiles>): ReadonlyArray<SheetRow> =>
  globalThis.Array.from(readTiles(...args))
    .filter(([, entries]) => Array.isReadonlyArrayNonEmpty(entries))
    .toSorted(([first], [second]) => first - second)
    .map(([index, entries]) => sparseRow(index, entries));

// ---------------------------------------------------------------------------
// Merges
// ---------------------------------------------------------------------------

/** A merge, unless it is one cell or runs outside the table. */
const mergeOf = (
  model: ReadonlyArray<Field>,
  [fromRow, toRow]: readonly [number, number],
  [fromCol, toCol]: readonly [number, number],
): ReadonlyArray<MergeRange> =>
  fromRow <= toRow &&
  fromCol <= toCol &&
  (fromRow < toRow || fromCol < toCol) &&
  toRow < varintOr0(model, MODEL.number_of_rows) &&
  toCol < varintOr0(model, MODEL.number_of_columns)
    ? [new MergeRange({ fromRow, fromCol, toRow, toCol })]
    : [];

/** The merges kept as formulas, each a range reference (current versions). */
const formulaMerges = (model: ReadonlyArray<Field>): ReadonlyArray<MergeRange> => {
  const store = embedded(
    embedded(model, MODEL.merge_owner),
    FIELDS["TST.MergeOwnerArchive"].formula_store,
  );
  return embeddedAll(store, FIELDS["TST.FormulaStoreArchive"].formulas).flatMap((pair) => {
    const formula = embedded(pair, FIELDS["TST.FormulaStoreArchive.FormulaStorePair"].formula);
    const node = embedded(
      embedded(formula, FIELDS["TSCE.FormulaArchive"].AST_node_array),
      FIELDS["TSCE.ASTNodeArrayArchive"].AST_node,
    );
    if (
      !isVarint(
        node,
        NODE.AST_node_type,
        ENUMS["TSCE.ASTNodeArrayArchive.ASTNodeType"].COLON_TRACT_NODE,
      )
    )
      return [];
    const tract = embedded(node, NODE.AST_colon_tract);
    /** The first and last index of a range; one index alone is both. */
    const span = (count: number): readonly [number, number] => {
      const range = embedded(tract, count);
      const begin = varintOr0(range, RANGE.range_begin);
      return [begin, Option.getOrElse(getVarint(range, RANGE.range_end), () => begin)];
    };
    return mergeOf(model, span(TRACT.absolute_row), span(TRACT.absolute_column));
  });
};

const DEPENDENCY = FIELDS["TSCE.FormulaOwnerDependenciesArchive"];
/** `owner_kind` of a table's merges, and of the archive tying a table to its base owner. */
const OWNER_MERGES = 5;
const OWNER_HAUNTED = 35;

const uuidAt = (fields: ReadonlyArray<Field>, count: number): Option.Option<string> =>
  uuidOf(embedded(fields, count));

/**
 * The calculation engine's part in merges (the versions between the other two
 * layouts): the range dependencies filed under each base owner, and the base
 * owner of each table's "haunted" owner.
 */
interface EngineMerges {
  readonly baseOf: ReadonlyMap<string, string>;
  readonly dependencies: ReadonlyMap<string, ReadonlyArray<ReadonlyArray<Field>>>;
}

const engineMerges = (objects: Objects): EngineMerges => {
  const archives = globalThis.Array.from(objects.values())
    .flatMap((iworkObject) =>
      iworkObject.messages.filter((message) => DEPENDENCIES.has(message.type)),
    )
    .map((iworkMessage) => parseMessage(iworkMessage.payload));
  /** The archives of one kind of owner, with their base owner. */
  const ofKind = (kind: number) =>
    archives
      .filter((archive) => isVarint(archive, DEPENDENCY.owner_kind, kind))
      .flatMap((archive) => {
        const base = uuidAt(archive, DEPENDENCY.base_owner_uid);
        return Option.isNone(base) ? [] : [{ archive, base: base.value }];
      });
  const baseOf = new Map<string, string>();
  for (const { archive, base } of ofKind(OWNER_HAUNTED)) {
    const owner = uuidAt(archive, DEPENDENCY.formula_owner_uid);
    if (Option.isSome(owner)) baseOf.set(owner.value, base);
  }
  const dependencies = new Map<string, ReadonlyArray<ReadonlyArray<Field>>>();
  for (const { archive, base } of ofKind(OWNER_MERGES)) {
    const found = embeddedAll(
      embedded(archive, DEPENDENCY.range_dependencies),
      FIELDS["TSCE.RangeDependenciesArchive"].back_dependency,
    );
    dependencies.set(base, [...(dependencies.get(base) ?? []), ...found]);
  }
  return { baseOf, dependencies };
};

/** The UUID the calculation engine files a table under. */
const baseOwner = (engine: EngineMerges, model: ReadonlyArray<Field>): Option.Option<string> =>
  Option.flatMapNullishOr(
    uuidAt(embedded(model, MODEL.haunted_owner), FIELDS["TSCE.HauntedOwnerArchive"].owner_uid),
    (id) => engine.baseOf.get(id),
  );

/** The merges the calculation engine keeps for a table. */
const dependencyMerges = (
  engine: EngineMerges,
  model: ReadonlyArray<Field>,
): ReadonlyArray<MergeRange> => {
  const base = baseOwner(engine, model);
  if (Option.isNone(base)) return [];
  const CORNER = FIELDS["TSCE.RangeCoordinateArchive"];
  return (engine.dependencies.get(base.value) ?? []).flatMap((dependency) => {
    const reference = embedded(
      dependency,
      FIELDS["TSCE.RangeBackDependencyArchive"].internal_range_reference,
    );
    const range = embedded(reference, FIELDS["TSCE.InternalRangeReferenceArchive"].range);
    const at = (count: number): number => varintOr0(range, count);
    return mergeOf(
      model,
      [at(CORNER.top_left_row), at(CORNER.bottom_right_row)],
      [at(CORNER.top_left_column), at(CORNER.bottom_right_column)],
    );
  });
};

/** The merges of the data store's region map (older versions): each column above, row below, 16 bits. */
const regionMerges = (
  objects: Objects,
  model: ReadonlyArray<Field>,
  store: ReadonlyArray<Field>,
): ReadonlyArray<MergeRange> =>
  embeddedAll(
    referenced(objects, store, STORE.merge_region_map, MERGE_MAP),
    FIELDS["TST.MergeRegionMapArchive"].cell_range,
  ).flatMap((range) => {
    const origin = getVarint(
      embedded(range, FIELDS["TST.CellRange"].origin),
      FIELDS["TST.CellID"].packedData,
    );
    const size = getVarint(
      embedded(range, FIELDS["TST.CellRange"].size),
      FIELDS["TST.TableSize"].packedData,
    );
    if (Option.isNone(origin) || Option.isNone(size)) return [];
    const row = origin.value & 0xffff;
    const col = origin.value >>> 16;
    return mergeOf(
      model,
      [row, row + (size.value & 0xffff) - 1],
      [col, col + (size.value >>> 16) - 1],
    );
  });

/**
 * A reader of the tables in `objects`: given the identifier of a
 * `TST.TableInfoArchive`, the table, counting what it leaves out into
 * `losses`; `None` when that object is not a table. Throws a positioned
 * `IworkError` when the table is malformed. Cells have no styles without
 * `formats`.
 */
export const makeTableReader = (
  objects: Objects,
  losses: TableLosses,
  formats: boolean,
): ((id: bigint) => Option.Option<NumbersTable>) => {
  const formatOf = formats ? makeFormatReader(objects) : Option.none;
  // built for the first table that keeps no merges as formulas, and shared by the rest
  let built: EngineMerges | undefined;
  const engine = (): EngineMerges => (built ??= engineMerges(objects));
  const mergesOf = (
    model: ReadonlyArray<Field>,
    store: ReadonlyArray<Field>,
  ): ReadonlyArray<MergeRange> => {
    const formulas = formulaMerges(model);
    if (Array.isReadonlyArrayNonEmpty(formulas)) return formulas;
    const dependencies = dependencyMerges(engine(), model);
    return Array.isReadonlyArrayNonEmpty(dependencies)
      ? dependencies
      : regionMerges(objects, model, store);
  };
  return (id) =>
    Option.map(payloadOf(objects, Option.some(id), TABLE_INFO), (info) => {
      const model = referenced(objects, parseMessage(info), INFO.tableModel, TABLE_MODEL);
      const store = embedded(model, MODEL.base_data_store);
      const extras: CellExtras = { richText: new Map(), formulas: new Map() };
      return {
        name: Option.match(getBytes(model, MODEL.table_name), {
          onNone: () => "",
          onSome: decodeUtf8,
        }),
        named: isVarint(model, MODEL.table_name_enabled, 1),
        rows: readRows(objects, model, store, losses, extras, formatOf),
        ...extras,
        uuid: () => baseOwner(engine(), model),
        layout: tableLayout(objects, model, store),
        merges: mergesOf(model, store),
        size: {
          rows: varintOr0(model, MODEL.number_of_rows),
          columns: varintOr0(model, MODEL.number_of_columns),
        },
        headerRows: varintOr0(model, MODEL.number_of_header_rows),
        headerColumns: varintOr0(model, MODEL.number_of_header_columns),
        footerRows: varintOr0(model, MODEL.number_of_footer_rows),
      };
    });
};

/** How each loss count is reported: its code after the format's name, its severity and its detail. */
const LOSSES = {
  formulas: ["formulasFlattened", "converted", "formula(s) read as their last result"],
  durations: ["durationsConverted", "converted", "duration(s) read as a number of days"],
  richText: [
    "richTextFlattened",
    "dropped-formatting",
    "rich text cell(s) read without their list labels",
  ],
  comments: ["commentsSkipped", "dropped-content", "cell comment(s) not read"],
  formats: [
    "formatsApproximated",
    "dropped-formatting",
    "cell(s) shown otherwise, their format having no Excel equivalent",
  ],
  unknownCells: ["cellsSkipped", "dropped-content", "cell(s) of an unknown kind left empty"],
} as const satisfies Record<
  keyof TableLosses,
  readonly [code: string, severity: LossSeverity, detail: string]
>;

/** Report what tables were read without, a diagnostic for each kind. */
export const reportTableLosses = (format: IworkApp, losses: TableLosses): Effect.Effect<void> =>
  Effect.forEach(
    Struct.keys(LOSSES).filter((kind) => losses[kind] > 0),
    (kind) => {
      const [code, severity, detail] = LOSSES[kind];
      return logDiagnostic({
        format,
        stage: "read",
        code: `${format}.${code}`,
        severity,
        path: [],
        detail: `${losses[kind]} ${detail}`,
      });
    },
    { concurrency: 1, discard: true },
  );
