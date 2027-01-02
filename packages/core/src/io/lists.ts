/**
 * Grouping list paragraphs into nested lists, shared by the DOCX, PPTX, RTF
 * and Pages readers: each format stores a list as a run of paragraphs, each with a
 * level, and an item's later blocks as unnumbered paragraphs (or tables)
 * indented to the item's level.
 */

import * as Option from "effect/Option";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import { optionOf } from "./settings.ts";
import {
  type Block,
  BulletList,
  type ListNumberDelim,
  type ListNumberStyle,
  OrderedList,
} from "../schema/ast.ts";

/** An item paragraph's place in the lists: its kind, level and where its list starts. */
export interface ListEntry {
  readonly kind: "bullet" | "ordered";
  /** The paragraph's level (DOCX `w:ilvl`, PPTX `lvl`). */
  readonly level: number;
  /** The list instance (DOCX `numId`): a different one at the same level begins a new list. */
  readonly key: string;
  /** Whether this item restarts its numbering (PPTX `startAt`), which begins a new list. */
  readonly restart: boolean;
  /** Where the list starts, if this item begins one. */
  readonly start: number;
  /** The left indent of the item's level, if known: a block indented to it continues the item. */
  readonly indent: Option.Option<number>;
  /** How the list is numbered, where the format says. */
  readonly numberStyle?: Option.Option<ListNumberStyle>;
  readonly numberDelim?: Option.Option<ListNumberDelim>;
}

interface OpenList extends ListEntry {
  readonly items: Block[][];
}

/**
 * An item's blocks without an empty lead paragraph before other blocks: an
 * item that starts with a code block, table or list still needs a numbered
 * paragraph, which the writers leave empty.
 */
const itemBlocks = (item: Block[]): Block[] => {
  const [first, ...rest] = item;
  return Predicate.isTagged(first, "Plain") &&
    Array.isReadonlyArrayEmpty(first.content) &&
    Array.isReadonlyArrayNonEmpty(rest)
    ? rest
    : item;
};

const listBlock = (openList: OpenList): Block => {
  const items = openList.items.map(itemBlocks);
  return openList.kind === "ordered"
    ? new OrderedList({
        start: openList.start === 1 ? Option.none() : Option.some(openList.start),
        numberStyle: optionOf(openList.numberStyle),
        numberDelim: optionOf(openList.numberDelim),
        items,
      })
    : new BulletList({ items });
};

/**
 * The blocks of one container (a body, a table cell, a text box) as they
 * are read, with the lists still open: the outermost first, a deeper level
 * nesting inside the last item of the list above it.
 */
export class ListStack {
  /** The container's finished blocks. */
  readonly out: Block[] = [];
  private readonly open: OpenList[] = [];

  /** Close the innermost open list into the item above it, or into `out`. */
  private close(): void {
    const list = this.open.pop();
    if (list === undefined) return;
    const outer = this.open.at(-1);
    const item = outer?.items.at(-1);
    if (outer === undefined) this.out.push(listBlock(list));
    else if (item === undefined) outer.items.push([listBlock(list)]);
    else item.push(listBlock(list));
  }

  /** Close every open list; call once the container's last paragraph is read. */
  closeAll(): Block[] {
    this.open.slice().forEach(() => this.close());
    return this.out;
  }

  /**
   * The item a block indented by `indent` continues: the last item of the
   * innermost open list at that indent, after closing the lists nested in it.
   */
  private continuedItem(indent: Option.Option<number>): Option.Option<Block[]> {
    if (Option.isNone(indent)) return Option.none();
    const at = this.open.findLastIndex(
      (openList) =>
        Option.contains(openList.indent, indent.value) &&
        Array.isReadonlyArrayNonEmpty(openList.items),
    );
    const list = this.open[at];
    if (list === undefined) return Option.none();
    this.open.slice(at + 1).forEach(() => this.close());
    return Option.fromUndefinedOr(list.items.at(-1));
  }

  /**
   * Blocks that are not an item's first paragraph: a continuation of the open
   * item they are indented to, or else blocks after the lists. `blocks` is
   * told which (`continued`), for a format that reads the two differently.
   */
  place(indent: Option.Option<number>, blocks: (continued: boolean) => Block[]): void {
    const item = this.continuedItem(indent);
    if (Option.isSome(item)) item.value.push(...blocks(true));
    else {
      this.closeAll();
      this.out.push(...blocks(false));
    }
  }

  /** An item's first paragraph: a new item of the list open at its level, opening or closing lists as it needs. */
  item(entry: ListEntry, lead: Block): void {
    const deeper = this.open.findIndex((openList) => openList.level > entry.level);
    if (deeper >= 0) this.open.slice(deeper).forEach(() => this.close());
    const top = this.open.at(-1);
    // A different kind or list instance at the same level, or a restart, begins a new list.
    if (
      top !== undefined &&
      top.level === entry.level &&
      (top.kind !== entry.kind || top.key !== entry.key || entry.restart)
    )
      this.close();
    const current = this.open.at(-1);
    if (current === undefined || current.level < entry.level) {
      this.open.push({ ...entry, items: [[lead]] });
    } else current.items.push([lead]);
  }
}

/** An item to number: its list, the definition that one shares with others, and where its level starts. */
interface Counted {
  readonly definition: string;
  readonly list: string;
  readonly level: number;
  readonly start: number;
  /** Where the list itself starts its level, whatever its definition has counted to. */
  readonly override: Option.Option<number>;
}

/**
 * The numbers of list items as Word counts them, over a whole document: an
 * item goes on from the last one of the same definition, whatever is between
 * them, unless its list starts over.
 */
export class ListCounters {
  /** The last number given at each level of each definition. */
  private readonly counters = new Map<string, Map<number, number>>();
  /** The levels of the lists that have started, which start over only once. */
  private readonly started = new Set<string>();

  /** The number of the next item at a level, which is then the last: call it once an item, in order. */
  next({ definition, list, level, start, override }: Counted): number {
    const counters = this.counters.get(definition) ?? new Map<number, number>();
    this.counters.set(definition, counters);
    const key = `${list} ${level}`;
    const last = counters.get(level);
    const startsOver = last === undefined || (Option.isSome(override) && !this.started.has(key));
    const value = startsOver ? Option.getOrElse(override, () => start) : last + 1;
    this.started.add(key);
    counters.set(level, value);
    // the levels under it start over
    globalThis.Array.from(counters.keys())
      .filter((other) => other > level)
      .forEach((other) => counters.delete(other));
    return value;
  }
}
