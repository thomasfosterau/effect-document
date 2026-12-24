/**
 * What a table's markup says beside its cells' content: the grid its cells
 * stand on (`w:gridSpan`, `w:vMerge`, `w:gridBefore`), its columns' widths, its
 * cells' alignment, which WordprocessingML has on their paragraphs, and which
 * caption paragraph is its own.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { ColSpec } from "../../index.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";

/** The width of the text on a page that gives no size, in twentieths of a point: Letter less an inch either side. */
export const TEXT_WIDTH = 9360;

/** The most columns a cell spans: Word's tables have at most 63, and a made-up span would fill the memory. */
const MAX_SPAN = 1000;

/** How a cell's text is aligned, where the table says so. */
export type CellAlign = Option.Option<"left" | "right" | "center">;

/** ST_OnOff's explicit "off" values. */
export const OFF: ReadonlyArray<string> = ["0", "false", "off"];

/** The child `name` of an element's properties `props`. */
const propOf = (el: XmlElement, props: string, name: string): Option.Option<XmlElement> =>
  Option.flatMapNullishOr(Option.fromUndefinedOr(findChild(el, props)), (pr) =>
    findChild(pr, name),
  );
/** An attribute of a property (`val`, if no other): `propAttr(tc, "tcPr", "vMerge")`. */
export const propAttr = (
  el: XmlElement,
  props: string,
  name: string,
  attr = "val",
): Option.Option<string> =>
  Option.flatMapNullishOr(propOf(el, props, name), (prop) => getAttr(prop, attr));

/** A property's whole number, 0 when it is not there or not one. */
const propCount = (el: XmlElement, props: string, name: string): number => {
  const count = Number(Option.getOrElse(propAttr(el, props, name), () => "0"));
  return Number.isInteger(count) && count > 0 ? Math.min(count, MAX_SPAN) : 0;
};

/** A cell on the table's grid: its element, none for the columns a row skips before its first. */
export interface GridCell {
  readonly tc: Option.Option<XmlElement>;
  readonly column: number;
  readonly colSpan: number;
  rowSpan: number;
}

/** A row of a table and its cells, those wrapped in content controls among them. */
export interface RowCells {
  readonly tr: XmlElement;
  readonly cells: ReadonlyArray<XmlElement>;
}

/**
 * The cells of `rows` on the table's grid. A cell that continues the one above
 * it (`w:vMerge`) is one row more of that one; one with nothing above to
 * continue, or of another width, is a cell of its own, as it is in Word.
 */
export const gridRows = (rows: ReadonlyArray<RowCells>): ReadonlyArray<ReadonlyArray<GridCell>> => {
  // the merged cell each column was last in
  let open = new Map<number, GridCell>();
  return rows.map(({ tr, cells }) => {
    const above = open;
    open = new Map();
    const skipped = propCount(tr, "trPr", "gridBefore");
    let column = skipped;
    const placed: Array<GridCell> =
      skipped === 0 ? [] : [{ tc: Option.none(), column: 0, colSpan: skipped, rowSpan: 1 }];
    cells.forEach((tc) => {
      const at = column;
      const colSpan = Math.max(1, propCount(tc, "tcPr", "gridSpan"));
      column += colSpan;
      const merge = Option.map(
        propOf(tc, "tcPr", "vMerge"),
        (el) => getAttr(el, "val") ?? "continue",
      );
      const upper = above.get(at);
      if (Option.contains(merge, "continue") && upper?.colSpan === colSpan) {
        upper.rowSpan += 1;
        open.set(at, upper);
        return;
      }
      const cell: GridCell = { tc: Option.some(tc), column: at, colSpan, rowSpan: 1 };
      if (Option.isSome(merge)) open.set(at, cell);
      placed.push(cell);
    });
    return placed;
  });
};

/** How many of the first rows are the table's head: those marked to repeat on each page. */
export const headRows = (rows: ReadonlyArray<RowCells>): number => {
  const first = rows.findIndex(
    ({ tr }) =>
      !Option.exists(
        propOf(tr, "trPr", "tblHeader"),
        (el) => !OFF.includes(getAttr(el, "val") ?? "on"),
      ),
  );
  return first === -1 ? rows.length : first;
};

const ALIGNS = new Map<string, "left" | "right" | "center">([
  ["left", "left"],
  ["start", "left"],
  ["center", "center"],
  ["right", "right"],
  ["end", "right"],
]);

/** The alignment every paragraph of a cell gives itself. */
export const alignOf = (tc: XmlElement): CellAlign => {
  const [first, ...rest] = findChildren(tc, "p").map((p) => propAttr(p, "pPr", "jc"));
  return first !== undefined && rest.every((jc) => Option.getOrNull(jc) === Option.getOrNull(first))
    ? Option.flatMap(first, (jc) => Option.fromUndefinedOr(ALIGNS.get(jc)))
    : Option.none();
};

/** Whether a cell sets a width (`auto` and 0 leave it to the content). */
const isSized = (tc: XmlElement): boolean =>
  Option.exists(
    propOf(tc, "tcPr", "tcW"),
    (el) => getAttr(el, "type") !== "auto" && Number.parseFloat(getAttr(el, "w") ?? "") > 0,
  );

/** The one alignment all of `aligns` are; none when they differ, or there are none. */
const common = (aligns: ReadonlyArray<CellAlign>): CellAlign => {
  const [first = Option.none(), ...rest] = aligns;
  return rest.every((align) => Option.getOrNull(align) === Option.getOrNull(first))
    ? first
    : Option.none();
};

/**
 * A table's columns: the width of those a cell sets one for, as a fraction of
 * `textWidth`, and the alignment all the cells of a column's `body` have (its
 * head's often have another). Empty when no column has either.
 */
export const columnsOf = (
  tbl: XmlElement,
  head: ReadonlyArray<ReadonlyArray<GridCell>>,
  body: ReadonlyArray<ReadonlyArray<GridCell>>,
  textWidth: number,
): ReadonlyArray<ColSpec> => {
  const grid = findChild(tbl, "tblGrid");
  const widths = grid === undefined ? [] : findChildren(grid, "gridCol");
  const fixed = Option.contains(propAttr(tbl, "tblPr", "tblLayout", "type"), "fixed");
  const sized = new Set<number>();
  const aligns = new Map<number, Array<CellAlign>>();
  [...head, ...body].flat().forEach(({ tc, column, colSpan }) => {
    if (fixed || Option.exists(tc, isSized))
      for (let c = column; c < column + colSpan; c++) sized.add(c);
  });
  (Arr.isReadonlyArrayEmpty(body) ? head : body).flat().forEach(({ tc, column, colSpan }) => {
    if (colSpan > 1 || Option.isNone(tc)) return;
    const seen = aligns.get(column) ?? [];
    seen.push(alignOf(tc.value));
    aligns.set(column, seen);
  });
  const specs = widths.map((col, c) => {
    const width = Number.parseFloat(getAttr(col, "w") ?? "");
    return new ColSpec({
      align: common(aligns.get(c) ?? []),
      // a thousandth is finer than Word shows, and coarser than a twentieth of a point
      width:
        sized.has(c) && width > 0
          ? Option.some(Math.round((width / textWidth) * 1000) / 1000)
          : Option.none(),
    });
  });
  return specs.some(({ align, width }) => Option.isSome(align) || Option.isSome(width))
    ? specs
    : [];
};

/** What a cell's alignment adds to its column's: none for the same one, and `left` for a cell without one where the column has another. */
export const ownAlign = (align: CellAlign, column: Option.Option<ColSpec>): CellAlign => {
  const usual = Option.getOrNull(Option.flatMap(column, (spec) => spec.align));
  const own = Option.getOrNull(align);
  return own === usual || (own === null && usual === "left")
    ? Option.none()
    : Option.some(own ?? "left");
};

/** The width of the text on the pages of a document's last section. */
export const textWidthOf = (body: XmlElement): number => {
  const section = findChild(body, "sectPr");
  const size = section === undefined ? undefined : findChild(section, "pgSz");
  const margins = section === undefined ? undefined : findChild(section, "pgMar");
  const inches = (side: string, strict: string) =>
    margins === undefined
      ? Number.NaN
      : Number.parseFloat(getAttr(margins, side) ?? getAttr(margins, strict) ?? "");
  const width =
    (size === undefined ? Number.NaN : Number.parseFloat(getAttr(size, "w") ?? "")) -
    inches("left", "start") -
    inches("right", "end");
  return width > 0 ? width : TEXT_WIDTH;
};

/** The elements of a body, cell or content control that hold content. */
export const CONTENT: ReadonlyArray<string> = ["p", "tbl", "sdt"];
const PICTURES: ReadonlyArray<string> = ["drawing", "pict", "object"];

/** Whether an element holds a picture, at any depth. */
const hasPicture = (el: XmlElement): boolean => {
  const stack = [el];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (PICTURES.includes(next.name)) return true;
    stack.push(...next.children);
  }
  return false;
};

/**
 * The caption paragraph of each table among `siblings` that has one: the one
 * right before it, unless a picture comes right before that, or else the one
 * right after it, unless that comes right before another table.
 */
export const tableCaptions = (
  siblings: ReadonlyArray<XmlElement>,
  isCaption: (p: XmlElement) => boolean,
): ReadonlyMap<XmlElement, XmlElement> => {
  const content = siblings.filter((el) => CONTENT.includes(el.name));
  const captionAt = (i: number) =>
    Option.filter(Option.fromUndefinedOr(content[i]), (el) => el.name === "p" && isCaption(el));
  return new Map(
    content.flatMap((el, i) => {
      if (el.name !== "tbl") return [];
      const pictured = content[i - 2];
      const before = Option.filter(
        captionAt(i - 1),
        () => pictured === undefined || pictured.name !== "p" || !hasPicture(pictured),
      );
      const after = Option.filter(captionAt(i + 1), () => content[i + 2]?.name !== "tbl");
      return Option.toArray(Option.orElse(before, () => after)).map((p) => [el, p] as const);
    }),
  );
};
