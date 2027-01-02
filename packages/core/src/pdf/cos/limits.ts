/**
 * Limits on what a PDF's streams may decode to, and the failure of a stream
 * that can't be decoded or breaks one.
 */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { NonNegative, setting, settingOr } from "../../io/settings.ts";
import { optionField } from "../../schema/attributes.ts";

/** A stream could not be decoded: the filter that failed and why. */
export class PdfFilterError extends Schema.TaggedError<
  PdfFilterError,
  { readonly brand: unique symbol }
>()("PdfFilterError", {
  filter: Schema.String,
  reason: Schema.String,
  /** A machine-readable failure class. `"LimitExceeded"`: the file goes past one of the {@link PdfLimits}. */
  code: optionField(Schema.Literal("LimitExceeded")),
}) {
  override get message(): string {
    return `${this.filter}: ${this.reason}`;
  }
}

/**
 * Limits on what a small, hostile PDF can ask a reader for; any left out (or `none`)
 * take the {@link DEFAULT_PDF_LIMITS} value. The sizes match the zip-based
 * formats' `maxEntrySize` and `maxTotalSize`.
 */
export const PdfLimits = Schema.Struct({
  /** The most bytes any one stream may decode to, at each of its filters. Defaults to 256 MiB. */
  maxStreamSize: setting(NonNegative),
  /**
   * The most bytes a file's streams may decode to, in total. Image data
   * given to an OCR engine is left out, as it is decoded one image at a time. Defaults to 512 MiB.
   */
  maxTotalSize: setting(NonNegative),
  /** The most filters one stream may be encoded with. Defaults to 8. */
  maxFilters: setting(NonNegative),
  /**
   * The most work reading a file's text may repeat, counted in operators and
   * characters: painting a Form XObject again, each time after the first, and
   * replacing text that is inside a marked span (`/ActualText`). Nested forms
   * multiply, so a few small ones can ask for any amount. Defaults to 10 million.
   */
  maxRepeatedWork: setting(NonNegative),
});
export type PdfLimits = typeof PdfLimits.Type;

/** {@link PdfLimits} with every limit filled in. */
export interface ResolvedPdfLimits {
  readonly maxStreamSize: number;
  readonly maxTotalSize: number;
  readonly maxFilters: number;
  readonly maxRepeatedWork: number;
}

/** The default {@link PdfLimits}. */
export const DEFAULT_PDF_LIMITS: ResolvedPdfLimits = {
  maxStreamSize: 256 * 1024 * 1024,
  maxTotalSize: 512 * 1024 * 1024,
  maxFilters: 8,
  maxRepeatedWork: 10_000_000,
};

/** Fill in every limit left out with its default. */
export const resolvePdfLimits = (limits: PdfLimits): ResolvedPdfLimits => ({
  maxStreamSize: settingOr(limits.maxStreamSize, DEFAULT_PDF_LIMITS.maxStreamSize),
  maxTotalSize: settingOr(limits.maxTotalSize, DEFAULT_PDF_LIMITS.maxTotalSize),
  maxFilters: settingOr(limits.maxFilters, DEFAULT_PDF_LIMITS.maxFilters),
  maxRepeatedWork: settingOr(limits.maxRepeatedWork, DEFAULT_PDF_LIMITS.maxRepeatedWork),
});

/** The failure of a filter whose output passes `limit` bytes. */
export const tooLarge = (filter: string, limit: number): PdfFilterError =>
  new PdfFilterError({
    filter,
    reason: `the data decodes to more than the ${limit} bytes allowed`,
    code: Option.some("LimitExceeded"),
  });

/** Whether a failure is a broken {@link PdfLimits}. */
export const isLimitError = (cause: unknown): boolean =>
  cause instanceof PdfFilterError && Option.isSome(cause.code);

/**
 * `Result.try` for a step a damaged file may fail and be read without. A
 * broken {@link PdfLimits} is not damage, and still throws.
 */
export const attemptRepairable = <A>(step: () => A): Result.Result<A, unknown> => {
  const result = Result.try(step);
  if (Result.isFailure(result) && isLimitError(result.failure)) throw result.failure;
  return result;
};
