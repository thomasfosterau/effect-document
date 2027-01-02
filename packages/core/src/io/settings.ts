/** Reading the `Option` members of an options object, whose absence means the same as `Option.none()`. */

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** An options member as an `Option`: absent is `none`. */
export const optionOf = <A>(member?: Option.Option<A>): Option.Option<A> => member ?? Option.none();

/** An options member's value, or `fallback` when it is absent or `none`. */
// oxlint-disable-next-line effect/prefer-option-over-null -- reads an optional member, so this is where its absence becomes an `Option`
export const settingOr = <A>(member: Option.Option<A> | undefined, fallback: A): A =>
  Option.getOrElse(optionOf(member), () => fallback);

/**
 * An options member as a schema: left out, or an `Option`. In JSON it is the
 * plain value, so options can come from a file or a command line.
 */
export const setting = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.OptionFromUndefinedOr(schema));

/** A number that is zero or more: a limit, a count or a length. `Infinity` is no limit. */
// oxlint-disable-next-line effecttsgo/schema-number -- an infinite limit is meant, and the check refuses NaN
export const NonNegative = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
export type NonNegative = typeof NonNegative.Type;

/** A number more than zero, such as a font's size. */
export const Positive = Schema.Finite.check(Schema.isGreaterThan(0));
export type Positive = typeof Positive.Type;

/** The options a reader or writer is made with, checked by their schema: throws a `SchemaError` that says what is wrong. */
export const checked = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  options: S["Type"],
): S["Type"] => Schema.decodeUnknownSync(Schema.toType(schema))(options);
