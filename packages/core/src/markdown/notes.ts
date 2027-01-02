/** Gathering what a read or write couldn't keep, one diagnostic per kind of issue. */

import type * as Effect from "effect/Effect";
import { type Diagnostic, type DiagnosticSeverity } from "../profile/index.ts";
import { logDiagnostics } from "../io/index.ts";

/** The kinds of issue, by the last part of their diagnostic code. */
const ISSUES = {
  codeInfo: [
    "dropped-content",
    "code block(s) with more than a language after the fence: the rest is dropped",
  ],
  noteInItself: ["dropped-content", "reference(s) to a footnote from inside it dropped"],
  listNumbering: ["converted", "list(s) numbered with letters or roman numerals given digits"],
  tableStructure: [
    "dropped-formatting",
    "table(s) with merged cells, a foot, a caption, column widths or a head of several rows: the text is kept, as plain rows",
  ],
  cellParagraphs: ["converted", "table cell(s) of several paragraphs joined with line breaks"],
} satisfies Record<string, readonly [DiagnosticSeverity, string]>;

/** A kind of issue. */
export type Issue = keyof typeof ISSUES;

/** How often each kind of issue was met. */
export type Issues = Map<Issue, number>;

/** Count one more `issue`. */
export const note = (issues: Issues, issue: Issue): void => {
  issues.set(issue, (issues.get(issue) ?? 0) + 1);
};

/** Log a diagnostic for each kind of issue in `issues`. */
export const logIssues = (
  format: string,
  stage: "read" | "write",
  issues: Issues,
): Effect.Effect<void> =>
  logDiagnostics(
    Array.from(issues, ([issue, count]): Diagnostic => {
      const [severity, detail] = ISSUES[issue];
      return {
        format,
        stage,
        code: `${format}.${issue}`,
        severity,
        path: [],
        detail: `${count} ${detail}`,
      };
    }),
  );
