/**
 * Reading order from where the lines of a page are, rather than from the order
 * the file shows them in: down the page, one column after another.
 */
import * as Array from "effect/Array";
import * as Order from "effect/Order";

/** What ordering needs to know of a line, or of a part of one. */
export interface Placed {
  readonly x0: number;
  readonly x1: number;
  /** Its baseline, up the page. */
  readonly y: number;
  readonly size: number;
  readonly text: string;
}

/** Parts of lines on one baseline, from left to right. */
type Row<A> = Array.NonEmptyReadonlyArray<A>;

/** The narrowest gap between columns, in the size of the text beside it. */
const GUTTER = 1;
/** A column of prose has at least this many lines, and its lines this many characters, in the middle. */
const COLUMN_LINES = 3;
const COLUMN_CHARACTERS = 16;
/** The most lines a page's columns are looked for in: the search may compare each with all below it. */
const MAX_LINES = 2000;

/** Parts grouped into rows, down the page. */
const rowsOf = <A extends Placed>(parts: ReadonlyArray<A>): ReadonlyArray<Row<A>> => {
  const down = Array.sort(
    parts,
    Order.mapInput(Order.flip(Order.Number), (part: A) => part.y),
  );
  const rows = Array.isReadonlyArrayNonEmpty(down)
    ? Array.chop(down, (rest): [Row<A>, A[]] => {
        const [first, ...others] = rest;
        const [beside, below] = Array.span(
          others,
          (part) => first.y - part.y <= Math.max(first.size, part.size) * 0.5,
        );
        return [[first, ...beside], below];
      })
    : [];
  const across = Order.mapInput(Order.Number, (part: A) => part.x0);
  return rows.map((row) => Array.sort(row, across));
};

interface Span {
  readonly left: number;
  readonly right: number;
}

/** `spans`, in order and apart from each other, with `part` covered too. */
const cover = (spans: ReadonlyArray<Span>, part: Placed): ReadonlyArray<Span> => {
  const gap = part.size * GUTTER;
  let left = part.x0;
  let right = part.x1;
  const before: Span[] = [];
  const after: Span[] = [];
  for (const span of spans) {
    if (span.right + gap <= left) before.push(span);
    else if (span.left >= right + gap) after.push(span);
    else {
      left = Math.min(left, span.left);
      right = Math.max(right, span.right);
    }
  }
  return [...before, { left, right }, ...after];
};

/** Whether the parts read as a column of prose, and not as one of a table. */
const isProse = (parts: ReadonlyArray<Placed>): boolean => {
  if (parts.length < COLUMN_LINES) return false;
  const lengths = Array.sort(
    parts.map((part) => part.text.length),
    Order.Number,
  );
  return (lengths[Math.floor(lengths.length / 2)] ?? 0) >= COLUMN_CHARACTERS;
};

interface Columns<A> {
  readonly columns: ReadonlyArray<ReadonlyArray<A>>;
  /** The row after their last. */
  readonly end: number;
}

/** The columns the rows from `start` on fall into, if they do. */
const columnsFrom = <A extends Placed>(rows: ReadonlyArray<Row<A>>, start: number): Columns<A> => {
  let spans: ReadonlyArray<Span> = [];
  let end = start;
  for (; end < rows.length; end++) {
    const next = (rows[end] ?? []).reduce(cover, spans);
    if (next.length < 2) break;
    spans = next;
  }
  const parts = rows.slice(start, end).flat();
  const columns = spans.map((span) =>
    parts.filter((part) => part.x0 >= span.left && part.x1 <= span.right),
  );
  return { columns, end };
};

/**
 * The lines of a page in the order a reader takes them. The parts of a line
 * that are not in separate columns are put together with `join`.
 */
export const inColumns = <A extends Placed>(
  parts: ReadonlyArray<A>,
  join: (row: Row<A>) => A,
): ReadonlyArray<A> => {
  if (parts.length > MAX_LINES) return parts;
  const rows = rowsOf(parts);
  const out: A[] = [];
  let index = 0;
  while (index < rows.length) {
    const { columns, end } = columnsFrom(rows, index);
    if (columns.length > 1 && columns.every(isProse)) {
      for (const column of columns) out.push(...rowsOf(column).map(join));
      index = end;
    } else out.push(join(rows[index++]!));
  }
  return out;
};
