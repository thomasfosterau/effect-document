/**
 * The look a table and its style give each cell: the borders and shading of
 * the whole table (`w:tblPr`), and those a style has for its first row, bands
 * and so on, which the table's `w:tblLook` turns on.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";
import { type CellLook, SIDES } from "./cellStyle.ts";
import { type GridCell, OFF, propAttr } from "./tables.ts";

/** The part of a table a look is for: the first and last of its rows and columns. */
interface Region {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** The borders and cell properties of the whole table or a part of it, the strongest first. */
interface Look {
  readonly borders: ReadonlyArray<XmlElement>;
  readonly cell: ReadonlyArray<XmlElement>;
}

/** A table style with those it is based on: the look of each part, by its `ST_TblStyleOverrideType`. */
interface TableStyle {
  readonly parts: ReadonlyMap<string, Look>;
  /** How many rows and columns a band has. */
  readonly bands: readonly [rows: number, columns: number];
  /** The looks of the cells of tables that add nothing to the style. */
  readonly looks: Looks;
}

/** The looks found so far, by the parts of the style a cell is in, or by its edges where there are none. */
interface Looks {
  readonly byParts: Map<string, CellLook>;
  readonly byEdges: Map<number, CellLook>;
}
const noLooks = (): Looks => ({ byParts: new Map(), byEdges: new Map() });

const WHOLE = "wholeTable";
const NO_LOOK: Look = { borders: [], cell: [] };

const within = (el: XmlElement, ...path: ReadonlyArray<string>): ReadonlyArray<XmlElement> =>
  path.reduce<ReadonlyArray<XmlElement>>(
    (els, name) =>
      els.flatMap((xmlElement) =>
        Option.toArray(Option.fromUndefinedOr(findChild(xmlElement, name))),
      ),
    [el],
  );

/** The look in the properties of a style, or of one of its parts. */
const lookOf = (el: XmlElement): Look => ({
  // a part's borders may be the table's or the cell's, and the cell's are stronger
  borders: [...within(el, "tcPr", "tcBorders"), ...within(el, "tblPr", "tblBorders")],
  cell: [...within(el, "tcPr"), ...within(el, "tblPr")],
});

const bandSize = (styles: ReadonlyArray<XmlElement>, name: string): number => {
  const [size = 1] = styles.flatMap((style) =>
    Option.toArray(propAttr(style, "tblPr", name)).map(Number),
  );
  return Number.isInteger(size) && size > 0 ? size : 1;
};

/** The table styles of a document. */
export class TableStyles {
  private readonly byId: ReadonlyMap<string, XmlElement>;
  private readonly usual: Option.Option<string>;
  private readonly read = new Map<string, TableStyle>();

  constructor(styles: Option.Option<XmlElement>) {
    const tables = Option.toArray(styles)
      .flatMap((root) => findChildren(root, "style"))
      .filter((style) => getAttr(style, "type") === "table");
    this.byId = new Map(tables.map((style) => [getAttr(style, "styleId") ?? "", style]));
    this.usual = Option.flatMapNullishOr(
      Array.findFirst(tables, (style) => !OFF.includes(getAttr(style, "default") ?? "0")),
      (style) => getAttr(style, "styleId"),
    );
  }

  /** The style of a table; the document's default when it names none. */
  of(tbl: XmlElement): TableStyle {
    const id = Option.getOrElse(
      Option.orElse(propAttr(tbl, "tblPr", "tblStyle"), () => this.usual),
      () => "",
    );
    const known = this.read.get(id);
    if (known !== undefined) return known;
    // the style, then those under it; a style based on itself ends the chain
    const chain = new Set<XmlElement>();
    for (
      let style = this.byId.get(id);
      style !== undefined && !chain.has(style);
      style = this.byId.get(getAttr(findChild(style, "basedOn") ?? style, "val") ?? "")
    )
      chain.add(style);
    const parts = new Map<string, Look>();
    const add = (name: string, el: XmlElement) => {
      const { borders, cell } = parts.get(name) ?? NO_LOOK;
      const look = lookOf(el);
      parts.set(name, { borders: [...borders, ...look.borders], cell: [...cell, ...look.cell] });
    };
    chain.forEach((style) => {
      add(WHOLE, style);
      findChildren(style, "tblStylePr").forEach((part) => add(getAttr(part, "type") ?? "", part));
    });
    const styles = Array.fromIterable(chain);
    const style: TableStyle = {
      parts,
      bands: [bandSize(styles, "tblStyleRowBandSize"), bandSize(styles, "tblStyleColBandSize")],
      looks: noLooks(),
    };
    this.read.set(id, style);
    return style;
  }
}

/** The bit of `w:tblLook`'s `val` for each of its attributes. */
const LOOK_BITS = {
  firstRow: 0x20,
  lastRow: 0x40,
  firstColumn: 0x80,
  lastColumn: 0x1_00,
  noHBand: 0x2_00,
  noVBand: 0x4_00,
} as const;

/** Which parts of its style a table uses. */
const tableLook = (tbl: XmlElement): ((part: keyof typeof LOOK_BITS) => boolean) => {
  const [look] = within(tbl, "tblPr", "tblLook");
  const bits = Number.parseInt((look && getAttr(look, "val")) ?? "0", 16);
  return (part) =>
    Option.match(Option.fromUndefinedOr(look && getAttr(look, part)), {
      onNone: () => (bits & LOOK_BITS[part]) !== 0,
      onSome: (value) => !OFF.includes(value),
    });
};

/** A table's rows, or its columns: which parts of the style they use, and their names. */
interface Axis {
  readonly last: number;
  readonly first: Option.Option<string>;
  readonly final: Option.Option<string>;
  /** The names of the two bands, which follow each other; none when they are off. */
  readonly bands: ReadonlyArray<string>;
  readonly size: number;
}

/** A part of the style a row or column is in, from its first to its last. */
interface Span {
  readonly name: string;
  readonly from: number;
  readonly to: number;
}

/** The spans of a row or column. */
interface Spans {
  readonly ends: ReadonlyArray<Span>;
  readonly band: ReadonlyArray<Span>;
}

/** The first and last parts a row or column is, and the band it is in when it is neither. */
const spansAt = ({ last, first, final, bands, size }: Axis, at: number): Spans => {
  const ends = [
    ...(at === 0 ? Option.toArray(first) : []),
    ...(at === last ? Option.toArray(final) : []),
  ].map((name) => ({ name, from: at, to: at }));
  if (Array.isReadonlyArrayNonEmpty(ends)) return { ends, band: [] };
  const start = Option.isSome(first) ? 1 : 0;
  const whole = Math.floor((at - start) / size);
  const from = start + whole * size;
  return {
    ends,
    band: bands
      .slice(whole % 2, (whole % 2) + 1)
      .map((name) => ({ name, from, to: Math.min(last, from + size - 1) })),
  };
};

/** The part where the first or last row and column meet, by the names of both. */
const CORNERS = new Map([
  ["firstRow firstCol", "nwCell"],
  ["firstRow lastCol", "neCell"],
  ["lastRow firstCol", "swCell"],
  ["lastRow lastCol", "seCell"],
]);

/**
 * What a table of `rows` by `columns` gives each of its cells: the function
 * returns the same object for cells with the same look, those of other tables of
 * the style among them.
 */
export const tableLooks = (
  tbl: XmlElement,
  style: TableStyle,
  rows: number,
  columns: number,
): ((row: number, cell: GridCell) => CellLook) => {
  const uses = tableLook(tbl);
  const last = { row: rows - 1, column: columns - 1 };
  const all: Region = { top: 0, bottom: last.row, left: 0, right: last.column };
  const used = (part: keyof typeof LOOK_BITS, name: string) =>
    uses(part) ? Option.some(name) : Option.none();
  const rowAxis: Axis = {
    last: last.row,
    first: used("firstRow", "firstRow"),
    final: used("lastRow", "lastRow"),
    bands: uses("noHBand") ? [] : ["band1Horz", "band2Horz"],
    size: style.bands[0],
  };
  const columnAxis: Axis = {
    last: last.column,
    first: used("firstColumn", "firstCol"),
    final: used("lastColumn", "lastCol"),
    bands: uses("noVBand") ? [] : ["band1Vert", "band2Vert"],
    size: style.bands[1],
  };
  const own = lookOf(tbl);
  const adds =
    Array.isReadonlyArrayNonEmpty(own.borders) ||
    own.cell.some((el) => findChild(el, "shd") !== undefined);
  const { byParts, byEdges } = adds ? noLooks() : style.looks;

  /** The parts of the style a cell is in, the weakest first. */
  const partsAt = (row: number, column: number): ReadonlyArray<readonly [string, Region]> => {
    const down = spansAt(rowAxis, row);
    const across = spansAt(columnAxis, column);
    const inRows = ({ name, from, to }: Span) => [name, { ...all, top: from, bottom: to }] as const;
    const inColumns = ({ name, from, to }: Span) =>
      [name, { ...all, left: from, right: to }] as const;
    const corner = { top: row, bottom: row, left: column, right: column };
    const corners = down.ends.flatMap((end) =>
      across.ends.flatMap((span) =>
        Option.toArray(Option.fromUndefinedOr(CORNERS.get(`${end.name} ${span.name}`))).map(
          (name) => [name, corner] as const,
        ),
      ),
    );
    return [
      [WHOLE, all] as const,
      ...across.band.map(inColumns),
      ...down.band.map(inRows),
      ...down.ends.map(inRows),
      ...across.ends.map(inColumns),
      ...corners,
    ].filter(([name]) => name === WHOLE || style.parts.has(name));
  };

  // without parts of its own the style gives a cell what its edges have: 16 looks at most
  const plain = style.parts.size <= 1;

  const partLook = (row: number, { column, colSpan, rowSpan }: GridCell): CellLook => {
    const [end, side] = [row + rowSpan - 1, column + colSpan - 1];
    // whether each side of the cell is one of the part's, or between its cells
    const edges = ({ top, bottom, left, right }: Region) =>
      [row <= top, side >= right, end >= bottom, column <= left] as const;
    const parts = partsAt(row, column).map(([name, region]) => [name, edges(region)] as const);
    const key = parts.map(([name, at]) => `${name}${at.map(Number).join("")}`).join();
    const seen = byParts.get(key);
    if (seen !== undefined) return seen;
    // the table's own borders are stronger than all of its style's
    const looks = [
      [own, edges(all)] as const,
      ...parts.toReversed().map(([name, at]) => [style.parts.get(name) ?? NO_LOOK, at] as const),
    ];
    const look: CellLook = {
      sides: SIDES.map((names, index) =>
        Array.head(
          looks.flatMap(([{ borders }, at]) => {
            const wanted = at[index] ? names : index % 2 === 0 ? ["insideH"] : ["insideV"];
            return borders.flatMap((el) =>
              el.children.filter((child) => wanted.includes(child.name)),
            );
          }),
        ),
      ),
      cell: looks.flatMap(([{ cell }]) => cell),
    };
    byParts.set(key, look);
    return look;
  };

  return (row, cell) => {
    if (!plain) return partLook(row, cell);
    const edges =
      (row === 0 ? 1 : 0) +
      (cell.column === 0 ? 2 : 0) +
      (row + cell.rowSpan > last.row ? 4 : 0) +
      (cell.column + cell.colSpan > last.column ? 8 : 0);
    const seen = byEdges.get(edges);
    if (seen !== undefined) return seen;
    const look = partLook(row, cell);
    byEdges.set(edges, look);
    return look;
  };
};
