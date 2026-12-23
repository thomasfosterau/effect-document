/** Following references between a document's archived objects, once they are all loaded. */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { IworkObject } from "./archive.ts";
import { type Field, getAllBytes, getBytes, parseMessage } from "./protobuf.ts";
import { referenceAt } from "./resolver.ts";

/** A document's archived objects, by identifier. */
export type Objects = ReadonlyMap<bigint, IworkObject>;

/** The payload of an object's first message of one of `types`. */
export const payloadOf = (
  objects: Objects,
  id: Option.Option<bigint>,
  types: ReadonlySet<number>,
): Option.Option<Uint8Array> =>
  Option.flatMap(id, (key) =>
    Option.map(
      Arr.findFirst(objects.get(key)?.messages ?? [], (m) => types.has(m.type)),
      (m) => m.payload,
    ),
  );

/** The fields of the object of `types` that `fields`' reference `n` points to, or none. */
export const referenced = (
  objects: Objects,
  fields: ReadonlyArray<Field>,
  n: number,
  types: ReadonlySet<number>,
): ReadonlyArray<Field> =>
  Option.match(payloadOf(objects, referenceAt(fields, n), types), {
    onNone: () => [],
    onSome: parseMessage,
  });

/** An embedded message's fields, or none. */
export const embedded = (fields: ReadonlyArray<Field>, n: number): ReadonlyArray<Field> => {
  return Option.match(getBytes(fields, n), { onNone: () => [], onSome: parseMessage });
};

/** Every repeated embedded message's fields. */
export const embeddedAll = (fields: ReadonlyArray<Field>, n: number): ReadonlyArray<Field[]> =>
  getAllBytes(fields, n).map((bytes) => parseMessage(bytes));
