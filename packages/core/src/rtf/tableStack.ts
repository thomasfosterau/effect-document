/**
 * The tables an RTF reader is inside. RTF never says where a table starts or
 * ends: a paragraph says how many tables it is in (`\intbl`, `\itapN`), marks
 * end each cell and row, and a paragraph in fewer tables ends the inner ones.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Block, Para } from "../schema/index.ts";
import {
  type Align,
  type CellContent,
  type CellDefinition,
  type RowContent,
  type RowDefinition,
  tableOf,
} from "./table.ts";

/** One table being read: its rows, and the cells and blocks of the row it is in. */
interface Level {
  readonly rows: Array<RowContent>;
  cells: Array<CellContent>;
  blocks: Array<Block>;
  /** The alignments of the paragraphs of the cell being read. */
  aligns: Set<Align | "left">;
}

const newCell = (): CellDefinition => ({ right: 0, fitted: false, across: "none", down: "none" });
const newRow = (): RowDefinition => ({ left: 0, header: false, cells: [] });

export class TableStack {
  private readonly blocks: Array<Block>;
  private readonly textWidth: () => number;
  private readonly levels: Array<Level> = [];
  /** The latest row properties at each depth, which hold until the next `\trowd` there. */
  private readonly definitions = new Map<number, RowDefinition>();
  private cell = newCell();
  private readonly captions = new WeakSet<Block>();

  /** `blocks` takes what is in no table; `textWidth` is read as each table ends. */
  constructor(blocks: Array<Block>, textWidth: () => number) {
    this.blocks = blocks;
    this.textWidth = textWidth;
  }

  /** Whether a row at `depth` has a cell already, so what follows is in the row. */
  isInRow(depth: number): boolean {
    return Array.isReadonlyArrayNonEmpty(this.levels[depth - 1]?.cells ?? []);
  }

  /** A paragraph has ended in `depth` tables, with `block` for its text if it has any. */
  paragraph(depth: number, block: Option.Option<Block>, align: Option.Option<Align>): void {
    this.reach(depth);
    if (Option.isNone(block)) return;
    this.target().push(block.value);
    this.levels.at(-1)?.aligns.add(Option.getOrElse(align, () => "left" as const));
  }

  /** Keep `block` as the caption of a table, should one follow it. */
  caption(block: Para): void {
    this.captions.add(block);
  }

  /** A cell mark (`\cell`, `\nestcell`), after its last paragraph; `align` is what an empty one has. */
  endCell(depth: number, align: Option.Option<Align>): void {
    this.reach(depth);
    const level = this.levels.at(-1);
    if (level === undefined) return;
    if (level.aligns.size === 0) level.aligns.add(Option.getOrElse(align, () => "left" as const));
    const [shared, ...others] = level.aligns;
    level.cells.push({
      blocks: level.blocks,
      align:
        shared === undefined || shared === "left" || Array.isReadonlyArrayNonEmpty(others)
          ? Option.none()
          : Option.some(shared),
    });
    level.blocks = [];
    level.aligns = new Set();
  }

  /** A row mark (`\row`, `\nestrow`). One without a cell before it ends nothing. */
  endRow(depth: number): void {
    if (!this.isInRow(depth)) return;
    this.reach(depth);
    const level = this.levels[depth - 1];
    if (level === undefined) return;
    // text the row's last cell mark is missing for
    if (Array.isReadonlyArrayNonEmpty(level.blocks)) this.endCell(depth, Option.none());
    level.rows.push({ definition: this.definitions.get(depth) ?? newRow(), cells: level.cells });
    level.cells = [];
  }

  /** End every table. */
  end(): void {
    this.reach(0);
  }

  /** A row or cell property, for the rows at `depth`; any other control word does nothing. */
  define(depth: number, word: string, count: number, on: boolean): void {
    if (word === "trowd") {
      this.definitions.set(depth, newRow());
      this.cell = newCell();
      return;
    }
    const row = this.definitions.get(depth);
    if (row === undefined) return;
    if (word === "trleft") row.left = count;
    else if (word === "trhdr") row.header = on;
    else if (word === "clmgf") this.cell.across = "first";
    else if (word === "clmrg") this.cell.across = "continue";
    else if (word === "clvmgf") this.cell.down = "first";
    else if (word === "clvmrg") this.cell.down = "continue";
    else if (word === "clftsWidth") this.cell.fitted = count === 1;
    else if (word === "cellx") {
      row.cells.push({ ...this.cell, right: count });
      this.cell = newCell();
    }
  }

  /** The blocks of the innermost table's cell, or of the document. */
  private target(): Array<Block> {
    return this.levels.at(-1)?.blocks ?? this.blocks;
  }

  /** End the tables deeper than `depth`, and start those up to it. */
  private reach(depth: number): void {
    while (this.levels.length > depth) this.endTable();
    while (this.levels.length < depth)
      this.levels.push({ rows: [], cells: [], blocks: [], aligns: new Set() });
  }

  /** End the innermost table, and add it to what it is in. */
  private endTable(): void {
    // a row the source ends in
    this.endRow(this.levels.length);
    const level = this.levels.pop();
    if (level === undefined) return;
    const target = this.target();
    if (Array.isReadonlyArrayNonEmpty(level.rows)) {
      const before = target.at(-1);
      const caption =
        before !== undefined && Predicate.isTagged(before, "Para") && this.captions.has(before)
          ? Option.some(before.content)
          : Option.none();
      if (Option.isSome(caption)) target.pop();
      target.push(tableOf(level.rows, caption, this.textWidth()));
    }
    // paragraphs said to be in a table, in a cell that never ended
    for (const block of level.blocks) target.push(block);
  }
}
