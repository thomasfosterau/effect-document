/**
 * The tables an RTF reader is inside. RTF never says where a table starts or
 * ends: a paragraph says how many tables it is in (`\intbl`, `\itapN`), marks
 * end each cell and row, and a paragraph in fewer tables ends the inner ones.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import type { Block, Para } from "../schema/index.ts";
import { type ListEntry, ListStack } from "../io/lists.ts";
import { indentOf } from "./lists.ts";
import {
  type Align,
  type CellContent,
  type CellDefinition,
  type RowContent,
  type RowDefinition,
  tableOf,
} from "./table.ts";

/** Where a paragraph is: the tables it is in, and its alignment and left indent. */
export interface Placement {
  readonly depth: number;
  readonly align: Option.Option<Align>;
  readonly indent: Option.Option<number>;
}

/** The blocks of a document, a cell or a text box: its lists, and a caption until what follows it is known. */
class Container {
  isEmpty = true;
  private readonly lists = new ListStack();
  private caption = Option.none<{ readonly para: Para; readonly indent: Option.Option<number> }>();

  /** A block that is no item's first: part of the open item it is indented to, or else after the lists. */
  place(block: Block, indent: Option.Option<number>): void {
    this.release();
    this.isEmpty = false;
    this.lists.place(indent, () => [block]);
  }

  item(entry: ListEntry, lead: Block): void {
    this.release();
    this.isEmpty = false;
    this.lists.item(entry, lead);
  }

  /** Keep `para` as the caption of a table, should one follow it. */
  hold(para: Para, indent: Option.Option<number>): void {
    this.release();
    this.isEmpty = false;
    this.caption = Option.some({ para, indent });
  }

  /** The caption of a table that is next. */
  takeCaption(): Option.Option<Para["content"]> {
    const caption = Option.map(this.caption, ({ para }) => para.content);
    this.caption = Option.none();
    return caption;
  }

  finish(): ReadonlyArray<Block> {
    this.release();
    return this.lists.closeAll();
  }

  /** What was held is an ordinary paragraph: no table follows it. */
  private release(): void {
    if (Option.isNone(this.caption)) return;
    const { para, indent } = this.caption.value;
    this.caption = Option.none();
    this.lists.place(indent, () => [para]);
  }
}

/** One table being read: its rows, and the cells and blocks of the row it is in. */
interface Level {
  readonly rows: Array<RowContent>;
  cells: Array<CellContent>;
  blocks: Container;
  /** The alignments of the paragraphs of the cell being read. */
  aligns: Set<Align | "left">;
}

const newCell = (): CellDefinition => ({ right: 0, fitted: false, across: "none", down: "none" });
const newRow = (): RowDefinition => ({ left: 0, header: false, cells: [] });

export class TableStack {
  private readonly blocks = new Container();
  private readonly textWidth: () => number;
  private readonly levels: Array<Level> = [];
  /** The latest row properties at each depth, which hold until the next `\trowd` there. */
  private readonly definitions = new Map<number, RowDefinition>();
  private cell = newCell();

  /** `textWidth` is read as each table ends. */
  constructor(textWidth: () => number) {
    this.textWidth = textWidth;
  }

  /** Whether a row at `depth` has a cell already, so what follows is in the row. */
  isInRow(depth: number): boolean {
    return Array.isReadonlyArrayNonEmpty(this.levels[depth - 1]?.cells ?? []);
  }

  /** A paragraph has ended, with `block` for its text if it has any. */
  paragraph({ depth, align, indent }: Placement, block: Option.Option<Block>): void {
    this.reach(depth);
    if (Option.isNone(block)) return;
    this.target().place(block.value, indent);
    this.align(align);
  }

  /** A paragraph that is an item of a list has ended. */
  item({ depth, align }: Placement, entry: ListEntry, lead: Block): void {
    this.reach(depth);
    this.target().item(entry, lead);
    this.align(align);
  }

  /** A paragraph in the caption style has ended: the caption of a table, should one follow it. */
  caption({ depth, align, indent }: Placement, para: Para): void {
    this.reach(depth);
    this.target().hold(para, indent);
    this.align(align);
  }

  /** A cell mark (`\cell`, `\nestcell`), after its last paragraph; `align` is what an empty one has. */
  endCell(depth: number, align: Option.Option<Align>): void {
    this.reach(depth);
    const level = this.levels.at(-1);
    if (level === undefined) return;
    if (level.aligns.size === 0) level.aligns.add(Option.getOrElse(align, () => "left" as const));
    const [shared, ...others] = level.aligns;
    level.cells.push({
      blocks: level.blocks.finish(),
      align:
        shared === undefined || shared === "left" || Array.isReadonlyArrayNonEmpty(others)
          ? Option.none()
          : Option.some(shared),
    });
    level.blocks = new Container();
    level.aligns = new Set();
  }

  /** A row mark (`\row`, `\nestrow`). One without a cell before it ends nothing. */
  endRow(depth: number): void {
    if (!this.isInRow(depth)) return;
    this.reach(depth);
    const level = this.levels[depth - 1];
    if (level === undefined) return;
    // text the row's last cell mark is missing for
    if (!level.blocks.isEmpty) this.endCell(depth, Option.none());
    level.rows.push({ definition: this.definitions.get(depth) ?? newRow(), cells: level.cells });
    level.cells = [];
  }

  /** End every table, and give the blocks. */
  end(): ReadonlyArray<Block> {
    this.reach(0);
    return this.blocks.finish();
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
  private target(): Container {
    return this.levels.at(-1)?.blocks ?? this.blocks;
  }

  /** Count a paragraph's alignment towards its cell's. */
  private align(align: Option.Option<Align>): void {
    this.levels.at(-1)?.aligns.add(Option.getOrElse(align, () => "left" as const));
  }

  /** End the tables deeper than `depth`, and start those up to it. */
  private reach(depth: number): void {
    while (this.levels.length > depth) this.endTable();
    while (this.levels.length < depth)
      this.levels.push({ rows: [], cells: [], blocks: new Container(), aligns: new Set() });
  }

  /** End the innermost table, and add it to what it is in. */
  private endTable(): void {
    // a row the source ends in
    this.endRow(this.levels.length);
    const level = this.levels.pop();
    if (level === undefined) return;
    const target = this.target();
    if (Array.isReadonlyArrayNonEmpty(level.rows)) {
      const caption = target.takeCaption();
      target.place(
        tableOf(level.rows, caption, this.textWidth()),
        indentOf(level.rows[0]?.definition.left ?? 0),
      );
    }
    // paragraphs said to be in a table, in a cell that never ended
    for (const block of level.blocks.finish()) target.place(block, Option.none());
  }
}
