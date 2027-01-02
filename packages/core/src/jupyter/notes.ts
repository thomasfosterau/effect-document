/** Gathering what a read or write couldn't keep, one diagnostic per kind of issue. */

import type * as Effect from "effect/Effect";
import { type Diagnostic, type DiagnosticSeverity } from "../profile/index.ts";
import { logDiagnostics } from "../io/index.ts";

/** The format's id, which its errors and diagnostics carry. */
export const FORMAT = "ipynb";

const ISSUES = {
  outputForms: [
    "converted",
    'output(s) with other forms than the one(s) read: `outputs` set to "all" reads each',
  ],
  outputSkipped: ["dropped-content", "output(s) of a kind that is not read"],
  cellSkipped: ["dropped-content", "cell(s) of an unknown kind read as raw text"],
  attachmentForms: [
    "dropped-content",
    "attachment(s) in other forms than one file, of which the first file is read",
  ],
  colours: ["dropped-formatting", "output(s) with colours or other terminal codes read without"],
  imageMissing: [
    "dropped-content",
    "image(s) written by their address: the document has no file for them",
  ],
  cellLanguage: [
    "converted",
    "code cell(s) in another language than the notebook's, which it does not say",
  ],
  cellId: ["converted", "cell(s) given another id: theirs was no id of a cell, or that of another"],
  codeCellContent: ["converted", "code cell(s) with other content, which is in a cell of its own"],
} satisfies Record<string, readonly [DiagnosticSeverity, string]>;

export type Issue = keyof typeof ISSUES;

/** The issues met in one read or write, counted by kind. */
export class Notes {
  private readonly counts = new Map<Issue, number>();

  add(issue: Issue): void {
    this.counts.set(issue, (this.counts.get(issue) ?? 0) + 1);
  }

  log(stage: "read" | "write"): Effect.Effect<void> {
    return logDiagnostics(
      Array.from(this.counts, ([issue, count]): Diagnostic => {
        const [severity, detail] = ISSUES[issue];
        return {
          format: FORMAT,
          stage,
          code: `${FORMAT}.${issue}`,
          severity,
          path: [],
          detail: `${count} ${detail}`,
        };
      }),
    );
  }
}
