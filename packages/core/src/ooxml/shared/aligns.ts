/** A table's alignment, which Office has on its cells' paragraphs, and a document on its columns too. */

import * as Option from "effect/Option";
import type { ColSpec } from "../../schema/index.ts";

/** How a cell's text is aligned, where the table says so. */
export type CellAlign = Option.Option<"left" | "right" | "center">;

/** The one alignment all of `aligns` are; none when they differ, or there are none. */
export const commonAlign = (aligns: ReadonlyArray<CellAlign>): CellAlign => {
  const [first = Option.none(), ...rest] = aligns;
  return rest.every((align) => Option.getOrNull(align) === Option.getOrNull(first))
    ? first
    : Option.none();
};

/** What a cell's alignment adds to its column's: none for the same one, and `left` for a cell without one where the column has another. */
export const ownAlign = (align: CellAlign, column: Option.Option<ColSpec>): CellAlign => {
  const usual = Option.getOrNull(Option.flatMap(column, (spec) => spec.align));
  const own = Option.getOrNull(align);
  return own === usual || (own === null && usual === "left")
    ? Option.none()
    : Option.some(own ?? "left");
};
