/** Reading the `Option` members of an options object, whose absence means the same as `Option.none()`. */

import * as Option from "effect/Option";

/** An options member as an `Option`: absent is `none`. */
export const optionOf = <A>(member?: Option.Option<A>): Option.Option<A> => member ?? Option.none();

/** An options member's value, or `fallback` when it is absent or `none`. */
// oxlint-disable-next-line effect/prefer-option-over-null -- reads an optional member, so this is where its absence becomes an `Option`
export const settingOr = <A>(member: Option.Option<A> | undefined, fallback: A): A =>
  Option.getOrElse(optionOf(member), () => fallback);
