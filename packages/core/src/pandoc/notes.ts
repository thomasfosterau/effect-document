/** Gathering what a read or write couldn't keep, one diagnostic per kind of issue. */

import * as Effect from "effect/Effect";
import { type Diagnostic, type DiagnosticSeverity } from "../profile/index.ts";
import { logDiagnostics } from "../io/index.ts";

/** The format's id, which its errors and diagnostics carry. */
export const FORMAT = "pandoc-json";

/** The kinds of issue, by the last part of their diagnostic code. */
const ISSUES = {
  duplicateAttribute: [
    "dropped-content",
    "attribute key(s) given twice on one element: the last value is kept",
  ],
  headingLevel: ["converted", "heading level(s) outside 1 to 6 moved to the nearest"],
  tableStructure: [
    "dropped-formatting",
    "table(s) with several bodies, header columns, or attributes on rows or sections: the rows are kept, the grouping is not",
  ],
  shortCaption: ["dropped-content", "short caption(s) dropped"],
  captionText: ["converted", "table caption(s) of several blocks made one run of text"],
  metadataText: ["dropped-formatting", "metadata value(s) with formatting kept as plain text"],
  metadataDropped: ["dropped-content", "metadata value(s) with no JSON form dropped"],
  listAttributes: ["converted", "list(s) with attributes put in a Div that carries them"],
  valueText: ["converted", "attribute or metadata value(s) that are not text written as text"],
} satisfies Record<string, readonly [DiagnosticSeverity, string]>;

type Issue = keyof typeof ISSUES;

/** The issues met in one read or write, counted by kind. */
export interface Notes {
  /** Note one `issue`, in the top-level block being converted. */
  readonly add: (issue: Issue) => void;
  /** Say which top-level block is being converted. */
  readonly at: (block: number) => void;
  /** Log a diagnostic per kind of issue, at the first block that had it. */
  readonly log: Effect.Effect<void>;
}

/** An empty {@link Notes} for `stage`. */
export const makeNotes = (stage: "read" | "write"): Notes => {
  const found = new Map<Issue, { count: number; readonly path: ReadonlyArray<number> }>();
  let path: ReadonlyArray<number> = [];
  return {
    add: (issue) => {
      const entry = found.get(issue);
      if (entry === undefined) found.set(issue, { count: 1, path });
      else entry.count += 1;
    },
    at: (block) => {
      path = [block];
    },
    log: Effect.suspend(() =>
      logDiagnostics(
        Array.from(found, ([issue, { count, path: first }]): Diagnostic => {
          const [severity, detail] = ISSUES[issue];
          return {
            format: FORMAT,
            stage,
            code: `${FORMAT}.${issue}`,
            severity,
            path: first,
            detail: `${count} ${detail}`,
          };
        }),
      ),
    ),
  };
};
