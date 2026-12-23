import * as Arr from "effect/Array";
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
  Arr.dedupe(kinds).map((kind): Diagnostic => ({
    format,
    stage: "read",
    code: `${format}.contentSkipped`,
    severity: "dropped-content",
    path: [],
    detail: `${kind} are not read: ${kinds.filter((k) => k === kind).length} left out`,
  }));
