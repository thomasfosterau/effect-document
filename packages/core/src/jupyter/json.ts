/** JSON as Jupyter writes it, so that a notebook changes only where its content does. */

import * as Array from "effect/Array";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { isJsonArray, type Json } from "./model.ts";

/** The deepest JSON that is read and written: what programs make is a few levels deep. */
export const MAX_JSON_DEPTH = 200;

/** Whether arrays and objects nest more than `limit` deep, without recursion over them. */
export const isDeeper = (json: unknown, limit: number): boolean => {
  let level: ReadonlyArray<unknown> = [json];
  for (let depth = 0; Array.isReadonlyArrayNonEmpty(level); depth++) {
    if (depth > limit) return true;
    level = level.flatMap((value): Array<unknown> =>
      Predicate.isObjectKeyword(value) ? Object.values(value) : [],
    );
  }
  return false;
};

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const byKey = Order.mapInput(Order.String, ([key]: readonly [string, Json]) => key);

/** JSON with the keys in order, and a space for each level. */
export const writeJson = (value: Json, indent = ""): string => {
  const inside = `${indent} `;
  const block = (open: string, items: ReadonlyArray<string>, close: string): string =>
    Array.isReadonlyArrayEmpty(items)
      ? open + close
      : `${open}\n${items.map((item) => inside + item).join(",\n")}\n${indent}${close}`;
  if (isJsonArray(value))
    return block(
      "[",
      value.map((item) => writeJson(item, inside)),
      "]",
    );
  if (!Predicate.isObject(value)) return encode(value);
  const entries: ReadonlyArray<readonly [string, Json]> = Object.entries(value);
  return block(
    "{",
    Array.sort(entries, byKey).map(([key, held]) => `${encode(key)}: ${writeJson(held, inside)}`),
    "}",
  );
};
