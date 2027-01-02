import * as Array from "effect/Array";
import type { Diagnostic } from "../profile/loss.ts";

/**
 * What a reader left out, as one `<format>.contentSkipped` diagnostic
 * (`dropped-content`, for the whole file) per kind of content: `kinds` names
 * each thing skipped by its kind, in the plural (`"footnotes"`).
 */
export const skippedContent = (
  format: string,
  kinds: ReadonlyArray<string>,
): ReadonlyArray<Diagnostic> =>
  Array.dedupe(kinds).map((kind): Diagnostic => ({
    format,
    stage: "read",
    code: `${format}.contentSkipped`,
    severity: "dropped-content",
    path: [],
    detail: `${kind} are not read: ${kinds.filter((key) => key === kind).length} left out`,
  }));

/** What a reader reports of endnotes: the schema has one kind of note, which is written as footnotes. */
export const endnoteDiagnostics = (format: string, count: number): ReadonlyArray<Diagnostic> =>
  count === 0
    ? []
    : [
        {
          format,
          stage: "read",
          code: `${format}.endnotes`,
          severity: "converted",
          path: [],
          detail: `${count} endnote(s) read as notes, which are written as footnotes`,
        },
      ];
