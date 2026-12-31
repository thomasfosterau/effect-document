import { lastAtMost, numberAt } from "./array.ts";

/** A leaf block's text, and where in the input it came from. */
export interface Source {
  readonly text: string;
  /** The offsets in `text` at which a stretch of the input starts, ascending from 0. */
  readonly starts: ReadonlyArray<number>;
  /** Where in the input each stretch starts. */
  readonly offsets: ReadonlyArray<number>;
}

/** Where in the input the character at `offset` in the text came from. */
export const offsetIn = (source: Source, offset: number): number => {
  const index = lastAtMost(source.starts, offset);
  return numberAt(source.offsets, index) + offset - numberAt(source.starts, index);
};

/** `source` without its first `count` characters. */
export const sliceSource = (source: Source, count: number): Source => {
  if (count === 0) return source;
  const { offsets, starts, text } = source;
  const index = lastAtMost(starts, count);
  return {
    text: text.slice(count),
    starts: [0, ...starts.slice(index + 1).map((start) => start - count)],
    offsets: [offsetIn(source, count), ...offsets.slice(index + 1)],
  };
};
