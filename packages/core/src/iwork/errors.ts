/**
 * The codec's typed failure.
 *
 * Every layer (Snappy, IWA framing, Protobuf wire reader, archive stream,
 * bundle opener) fails with an `IworkError` and nothing else: malformed input
 * is never a `RangeError`, a silently short buffer or a bare `Error`. The error
 * carries where it happened (component path, object identifier, byte offset)
 * so a reader can report it, or skip just that component.
 */

import * as Option from "effect/Option";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ParseError } from "@thomasfosterau/effect-parse";
import { optionOf } from "../io/settings.ts";
import { optionField } from "../schema/attributes.ts";

/**
 * Why the codec failed:
 *
 * - `NotZip`: the input is not a zip archive.
 * - `NotIwork`: a zip, but not an iWork package: it has no `Index/*.iwa` components (e.g. a `.docx`).
 * - `LegacyIwork09Unsupported`: an iWork '09 package (`index.apxl` / `index.xml`, XML rather than IWA), not yet supported.
 * - `WrongIworkApp`: a document of another iWork app than the reader's (a `.key` read as Pages); `detail` names the app.
 * - `Encrypted`: a password-protected document (a top-level `.iwph` marker).
 * - `LimitExceeded`: a size, count or ratio limit was exceeded (a likely zip or Snappy bomb).
 * - `Truncated`: the data ends before a declared length.
 * - `Malformed`: the data is structurally invalid.
 * - `Io`: a package entry is missing, or reading it from a package directory failed.
 */
export const IworkErrorReason = Schema.Literals([
  "NotZip",
  "NotIwork",
  "LegacyIwork09Unsupported",
  "WrongIworkApp",
  "Encrypted",
  "LimitExceeded",
  "Truncated",
  "Malformed",
  "Io",
]);
export type IworkErrorReason = typeof IworkErrorReason.Type;

/** The codec's one failure: a reason, what went wrong, and where (see `message`). */
export class IworkError extends Schema.TaggedError<IworkError, { readonly brand: unique symbol }>()(
  "IworkError",
  {
    reason: IworkErrorReason,
    /** What went wrong, without the location (see `message` for both). */
    detail: Schema.String,
    /** The component (e.g. "Index/Document.iwa") being decoded. */
    component: optionField(Schema.String),
    /** The archived object being decoded. */
    objectId: optionField(Schema.BigInt),
    /** The byte offset of the problem, relative to the innermost input decoded. */
    offset: optionField(Schema.Finite),
    cause: Schema.optional(Schema.Unknown),
  },
) {
  override get message(): string {
    const where = Array.getSomes([
      this.component,
      Option.map(this.objectId, (id) => `object ${id}`),
      Option.map(this.offset, (offset) => `offset ${offset}`),
    ]);
    return Array.isReadonlyArrayNonEmpty(where)
      ? `${where.join(", ")}: ${this.detail}`
      : this.detail;
  }
}

/** Whether a caught value is the codec's {@link IworkError}. */
export const isIworkError = (input: unknown): input is IworkError => input instanceof IworkError;

/** Fail at an offset (a shorthand for the codec's many checks). */
export const codecError = (reason: IworkErrorReason, detail: string, offset?: number): IworkError =>
  new IworkError({ reason, detail, offset: Option.fromUndefinedOr(offset) });

/** Move an error's offset by `by` bytes (an inner buffer's position in its outer one). */
export const shiftOffset = (error: IworkError, by: number): IworkError =>
  by === 0 || Option.isNone(error.offset)
    ? error
    : new IworkError({ ...fields(error), offset: Option.some(error.offset.value + by) });

/** Fill in the component / object an error happened in, keeping any already set. */
export const withLocation = (
  error: IworkError,
  location: {
    readonly component?: Option.Option<string>;
    readonly objectId?: Option.Option<bigint>;
  },
): IworkError => {
  const component = Option.orElse(error.component, () => optionOf(location.component));
  const objectId = Option.orElse(error.objectId, () => optionOf(location.objectId));
  if (
    Option.isSome(component) === Option.isSome(error.component) &&
    Option.isSome(objectId) === Option.isSome(error.objectId)
  )
    return error;
  return new IworkError({ ...fields(error), component, objectId });
};

/** Convert an effect-parse error (from a framing grammar) into an `IworkError`. */
export const fromParseError = (error: ParseError.ParseError<unknown>): IworkError => {
  const what = Option.getOrElse(error.description, () => `expected ${error.expected.join(" or ")}`);
  const detail = Array.isReadonlyArrayNonEmpty(error.context)
    ? `${error.context.join(" in ")}: ${what}`
    : what;
  return new IworkError({
    // running out of input (a short take, or a failure at the very end) is truncation
    reason:
      error.kind === "Take" || Option.exists(error.input, (input) => error.offset >= input.length)
        ? "Truncated"
        : "Malformed",
    detail,
    offset: Option.some(error.offset),
    cause: error,
  });
};

/** Normalise a caught value: an `IworkError` passes through, anything else becomes `Malformed`. */
export const toIworkError = (cause: unknown): IworkError =>
  isIworkError(cause)
    ? cause
    : new IworkError({
        reason: "Malformed",
        detail: describeCause(cause),
        cause,
      });

const fields = (error: IworkError) => ({
  reason: error.reason,
  detail: error.detail,
  component: error.component,
  objectId: error.objectId,
  offset: error.offset,
  cause: error.cause,
});

/** A caught value's message (every error has one), else its string form. */
export const describeCause = (cause: unknown): string =>
  Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
    ? cause.message
    : String(cause);

/**
 * Run `f`, rethrowing a failure as `map` makes it: the synchronous codec's
 * boundary for re-positioning or classifying an inner layer's throw.
 */
export const rethrowing = <A>(transform: () => A, map: (cause: unknown) => IworkError): A => {
  const result = Result.try({ try: transform, catch: map });
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
};
