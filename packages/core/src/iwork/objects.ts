/** Following references between a document's archived objects, once they are all loaded. */

import * as Array from "effect/Array";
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
      Array.findFirst(objects.get(key)?.messages ?? [], (iworkMessage) =>
        types.has(iworkMessage.type),
      ),
      (iworkMessage) => iworkMessage.payload,
    ),
  );

/** The fields of the object of `types` that `fields`' reference `count` points to, or none. */
export const referenced = (
  objects: Objects,
  fields: ReadonlyArray<Field>,
  count: number,
  types: ReadonlySet<number>,
): ReadonlyArray<Field> =>
  Option.match(payloadOf(objects, referenceAt(fields, count), types), {
    onNone: () => [],
    onSome: parseMessage,
  });

/** An embedded message's fields, or none. */
export const embedded = (fields: ReadonlyArray<Field>, count: number): ReadonlyArray<Field> => {
  return Option.match(getBytes(fields, count), { onNone: () => [], onSome: parseMessage });
};

/** Every repeated embedded message's fields. */
export const embeddedAll = (fields: ReadonlyArray<Field>, count: number): ReadonlyArray<Field[]> =>
  getAllBytes(fields, count).map((bytes) => parseMessage(bytes));
