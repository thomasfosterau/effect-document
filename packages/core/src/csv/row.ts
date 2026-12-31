/**
 * A finished CSV row, copied out of the scan's scratch array by an array
 * literal of its width.
 *
 * V8 allocates an array literal at an allocation site, which learns how long
 * what it allocates lives: a site whose arrays outlive the young generation
 * (a reader's rows, kept until the table is done) is pretenured, its arrays
 * allocated straight into the old generation, so no scavenge copies them.
 * An array made by `slice`, `Array.from`, a spread or `new Array` has no
 * site, and every row is copied once or twice before it is promoted: on
 * bench/csv.bench.ts's floats table, three times the scavenges and a third
 * of the reader's time. A literal per width, as uDSV's generated row
 * converters are, earns the site; a row wider than {@link MAX_LITERAL_WIDTH}
 * is sliced.
 *
 * Rows of numbers have a table of their own: a site also learns its arrays'
 * elements kind, and one that has made a row holding text makes every later
 * row generic, each number boxed. Copied by {@link DOUBLE_ROWS}, a row of
 * numbers stays an array of unboxed doubles.
 *
 * @internal
 */

/** The widest row copied by a literal. */
export const MAX_LITERAL_WIDTH = 32;

/** A scratch array, typed as holding at least {@link MAX_LITERAL_WIDTH} values. */
// oxfmt-ignore
type Fixed<T> = readonly [T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, T, ...Array<T>];

/** A copy of a row's first `n` values, `n` being the copier's index plus one. */
type Copy = <T>(s: Fixed<T>) => Array<T>;

/** Copiers by width, for rows of any values. */
// oxfmt-ignore
const ROWS: ReadonlyArray<Copy> = [
  (source) => [source[0]],
  (source) => [source[0], source[1]],
  (source) => [source[0], source[1], source[2]],
  (source) => [source[0], source[1], source[2], source[3]],
  (source) => [source[0], source[1], source[2], source[3], source[4]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29], source[30]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29], source[30], source[31]],
];

/** Copiers by width for rows of numbers only, each its own allocation site (see the module comment). */
// the same source as ROWS on purpose: each literal is an allocation site of its own
// oxfmt-ignore
// fallow-ignore-next-line code-duplication
const DOUBLE_ROWS: ReadonlyArray<Copy> = [
  (source) => [source[0]],
  (source) => [source[0], source[1]],
  (source) => [source[0], source[1], source[2]],
  (source) => [source[0], source[1], source[2], source[3]],
  (source) => [source[0], source[1], source[2], source[3], source[4]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29], source[30]],
  (source) => [source[0], source[1], source[2], source[3], source[4], source[5], source[6], source[7], source[8], source[9], source[10], source[11], source[12], source[13], source[14], source[15], source[16], source[17], source[18], source[19], source[20], source[21], source[22], source[23], source[24], source[25], source[26], source[27], source[28], source[29], source[30], source[31]],
];

/**
 * The first `count` values of `scratch` as a new array: by a literal of width
 * `count` (from the table for rows of numbers when `numbers` is set), or a slice
 * when `count` is wider than {@link MAX_LITERAL_WIDTH} or zero.
 */
export const copyRow = <T>(scratch: Array<T>, count: number, numbers: boolean): Array<T> => {
  const copy = (numbers ? DOUBLE_ROWS : ROWS)[count - 1];
  if (copy === undefined) return scratch.slice(0, count);
  // SAFETY: a copier of width n reads indices below n only, and the scratch holds n values
  // oxlint-disable-next-line effect/no-chained-type-assertions, effect/avoid-any, typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: as above (a tuple type is how the copiers index without `!`)
  return copy(scratch as unknown as Fixed<T>);
};
