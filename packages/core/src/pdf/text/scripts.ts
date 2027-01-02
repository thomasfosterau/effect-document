/** Superscripts and subscripts: smaller text that is higher or lower than what it follows. */

import * as Array from "effect/Array";

/** Which of the two a text is, by the name of its node. */
export type Script = "Superscript" | "Subscript";

/** Where text is: at the height of its line, or as a script of it. */
export type Place = Script | "Baseline";

/** Text at one height, in one size. */
interface Level {
  readonly text: string;
  readonly size: number;
  /** Its baseline. */
  readonly up: number;
  /** What the file's tags say it is, or what its place does. */
  readonly place: Place;
}

/** The largest a script is, as a part of the size of the text it belongs to. */
const SMALLER = 0.85;
/** How far above and below the baseline a script is, at least, in the size of that text. */
const RAISED = 0.15;
const LOWERED = 0.07;
/** How many more characters than the rest of the line scripts may have: after a large initial, all of the line is small and high. */
const MORE_THAN_LINE = 4;

/** Whether text is at the level of other text, and not at that of a script of it. */
export const isLevel = (
  one: Pick<Level, "size" | "up">,
  two: Pick<Level, "size" | "up">,
): boolean => {
  const larger = Math.max(one.size, two.size);
  return (
    Math.min(one.size, two.size) > larger * SMALLER && Math.abs(one.up - two.up) < larger * LOWERED
  );
};

/** Signs that are set small for their own sake, such as an arrow beside a form's field. */
const SIGNS = /^[\p{So}\s]+$/u;

const placeOf = (own: Level, base: Level): Place => {
  if (own.size > base.size * SMALLER || SIGNS.test(own.text)) return "Baseline";
  const above = (own.up - base.up) / base.size;
  return above >= RAISED ? "Superscript" : above <= -LOWERED ? "Subscript" : "Baseline";
};

/** The runs of a line with their scripts, found by the size and height of the text before them, or after them at its start. */
export const withScripts = <Run extends Level>(runs: ReadonlyArray<Run>): ReadonlyArray<Run> => {
  const [first] = runs;
  if (first === undefined || runs.every((run) => isLevel(run, first))) return runs;
  const isInk = ({ text, place }: Run): boolean => place === "Baseline" && text.trim() !== "";
  let base = runs.find((run) => isInk(run) && first.size <= run.size * SMALLER) ?? first;
  let scripted = 0;
  let level = 0;
  const found = Array.map(runs, (run) => {
    const place = run.place === "Baseline" ? placeOf(run, base) : run.place;
    if (place === "Baseline") {
      if (isInk(run)) base = run;
      level += run.text.trim().length;
      return run;
    }
    if (run.place === "Baseline") scripted += run.text.trim().length;
    return { ...run, place };
  });
  return scripted > level + MORE_THAN_LINE ? runs : found;
};
