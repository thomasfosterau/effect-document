/** Common ways of reading a message's scalar: against a constant, or defaulting to proto2's zero. */

import * as Option from "effect/Option";
import { type Field, getVarint } from "./protobuf.ts";

/** Whether a field's first varint is `value`. */
export const isVarint = (fields: ReadonlyArray<Field>, count: number, value: number): boolean =>
  Option.contains(getVarint(fields, count), value);

/** A field's first varint, or 0 when it is absent. */
export const varintOr0 = (fields: ReadonlyArray<Field>, count: number): number =>
  Option.getOrElse(getVarint(fields, count), () => 0);
