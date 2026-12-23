/**
 * Limits on what a PDF's streams may decode to, and the failure of a stream
 * that can't be decoded or breaks one.
 */

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** A stream could not be decoded: the filter that failed and why. */
export class PdfFilterError extends Schema.TaggedError<PdfFilterError>()("PdfFilterError", {
  filter: Schema.String,
  reason: Schema.String,
  /** A machine-readable failure class. `"LimitExceeded"`: the data decodes past one of the {@link PdfLimits}. */
  code: Schema.optional(Schema.Literal("LimitExceeded")),
}) {
  override get message(): string {
    return `${this.filter}: ${this.reason}`;
  }
}

/**
 * Decompression-bomb limits for reading a PDF; any left out (or `undefined`)
 * take the {@link DEFAULT_PDF_LIMITS} value. The sizes match the zip-based
 * formats' `maxEntrySize` and `maxTotalSize`.
 */
export interface PdfLimits {
  /** The most bytes any one stream may decode to, at each of its filters. Defaults to 256 MiB. */
  readonly maxStreamSize?: number | undefined;
  /**
   * The most bytes a file's streams may decode to, in total. Image data
   * given to an OCR engine is left out, as it is decoded one image at a time. Defaults to 512 MiB.
   */
  readonly maxTotalSize?: number | undefined;
  /** The most filters one stream may be encoded with. Defaults to 8. */
  readonly maxFilters?: number | undefined;
}

/** {@link PdfLimits} with every limit filled in. */
export type ResolvedPdfLimits = { readonly [K in keyof PdfLimits]-?: NonNullable<PdfLimits[K]> };

/** The default {@link PdfLimits}. */
export const DEFAULT_PDF_LIMITS: ResolvedPdfLimits = {
  maxStreamSize: 256 * 1024 * 1024,
  maxTotalSize: 512 * 1024 * 1024,
  maxFilters: 8,
};

/** The failure of a filter whose output passes `limit` bytes. */
export const tooLarge = (filter: string, limit: number): PdfFilterError =>
  new PdfFilterError({
    filter,
    reason: `the data decodes to more than the ${limit} bytes allowed`,
    code: "LimitExceeded",
  });

/** Whether a failure is a broken {@link PdfLimits}. */
export const isLimitError = (cause: unknown): boolean =>
  cause instanceof PdfFilterError && cause.code === "LimitExceeded";

/**
 * `Result.try` for a step a damaged file may fail and be read without. A
 * broken {@link PdfLimits} is not damage, and still throws.
 */
export const attemptRepairable = <A>(step: () => A): Result.Result<A, unknown> => {
  const result = Result.try(step);
  if (Result.isFailure(result) && isLimitError(result.failure)) throw result.failure;
  return result;
};
