/**
 * A `Reader<F>` parses a format into a document restricted to that format's
 * profile. The return type `Doc<F>` carries the profile statically, so the
 * compiler knows exactly which subset of the schema a given format produces.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type Doc, type Profile } from "../profile/profile.ts";
import { DEFAULT_MAX_NESTING_DEPTH, nestingDepth } from "../schema/depth.ts";
import type { Document } from "../schema/document.ts";
import type { Feature } from "../schema/feature.ts";
import { DocumentParseError } from "./errors.ts";
import type { Content } from "./content.ts";
import { contentAttributes } from "./trace.ts";

/** Parses `Content` into a document of its format's profile, failing with a `DocumentParseError`. */
export interface Reader<F extends Feature> {
  /** The format this reader parses (e.g. "csv", "xlsx"). */
  readonly format: string;
  /** The profile this reader's output conforms to. */
  readonly profile: Profile<F>;
  /** Parse source content into a profile-restricted document. */
  readonly read: (input: Content) => Effect.Effect<Doc<F>, DocumentParseError>;
  /**
   * Stream raw rows without materializing the whole document (tabular formats
   * where streaming is natural, e.g. CSV), if this reader can.
   */
  readonly readStream: Option.Option<
    (input: Content) => Stream.Stream<ReadonlyArray<string>, DocumentParseError>
  >;
}

/** A `Reader` for some (existentially-quantified) profile. */
export type AnyReader = Reader<Feature>;

/** A {@link Reader} whose reads are each traced, in a span named `<format>.read`. */
export const makeReader = <F extends Feature>(reader: Reader<F>): Reader<F> => ({
  ...reader,
  read: (input) =>
    Effect.withSpan(reader.read(input), `${reader.format}.read`, {
      attributes: contentAttributes(reader.format, input),
    }),
  readStream: Option.map(
    reader.readStream,
    (stream) => (input) =>
      Stream.withSpan(stream(input), `${reader.format}.readStream`, {
        attributes: contentAttributes(reader.format, input),
      }),
  ),
});

/**
 * Fail with a `"LimitExceeded"` DocumentParseError when a document nests deeper than
 * `maxDepth` (default {@link DEFAULT_MAX_NESTING_DEPTH}); otherwise succeed
 * with it unchanged. Readers apply this to untrusted input so callers never
 * receive a document too deep for the toolkit's recursive operations.
 */
export const limitNestingDepth = <D extends Document>(
  format: string,
  doc: D,
  maxDepth: number = DEFAULT_MAX_NESTING_DEPTH,
): Effect.Effect<D, DocumentParseError> => {
  const depth = nestingDepth(doc, maxDepth);
  return depth > maxDepth
    ? Effect.fail(
        new DocumentParseError({
          format,
          code: Option.some("LimitExceeded"),
          reason: `Document nests more than ${maxDepth} levels deep (maxDepth)`,
        }),
      )
    : Effect.succeed(doc);
};
