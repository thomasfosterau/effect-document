/**
 * The archived-object stream inside a decompressed `.iwa`.
 *
 * The stream is a sequence of records, each: a varint length, a `TSP.ArchiveInfo`
 * message (object identifier + one or more `TSP.MessageInfo`s giving each
 * payload's type id and byte length), then the payload messages back-to-back.
 *
 * We decode each object as `{ identifier, messages: [{ type, payload }] }` and
 * leave the payloads as raw bytes for callers to interpret with the generic
 * Protobuf reader (the type→message mapping is reverse-engineered, see
 * `registry.ts`). Every declared length is checked against the buffer.
 */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  codecError,
  type IworkError,
  rethrowing,
  shiftOffset,
  toIworkError,
  withLocation,
} from "./errors.ts";
import { type DechunkOptions, dechunk } from "./iwa.ts";
import {
  type Field,
  getAllBytes,
  getBigInt,
  getVarint,
  parseMessage,
  readVarint,
} from "./protobuf.ts";
import { FIELDS } from "./schema.generated.ts";

const ARCHIVE_INFO = FIELDS["TSP.ArchiveInfo"];
const MESSAGE_INFO = FIELDS["TSP.MessageInfo"];

/** One archived message: its `MessageInfo.type` id and raw payload. */
export interface IworkMessage {
  /** The reverse-engineered `MessageInfo.type` id. */
  readonly type: number;
  /** The raw payload bytes for this message. */
  readonly payload: Uint8Array;
}

/** One archived object: its document-unique identifier and the messages it is made of. */
export interface IworkObject {
  /** The object's document-unique identifier (a `uint64`, kept exact). */
  readonly identifier: bigint;
  readonly messages: ReadonlyArray<IworkMessage>;
}

/** Parse a message that is a view into `data`, with errors positioned in `data`. */
const parseIn = (data: Uint8Array, message: Uint8Array): Field[] =>
  rethrowing(
    () => parseMessage(message),
    (entry) => shiftOffset(toIworkError(entry), message.byteOffset - data.byteOffset),
  );

/**
 * Decode a decompressed object stream into its archived objects. Throws a
 * positioned `IworkError` on a truncated record or payload, or on an
 * `ArchiveInfo`/`MessageInfo` missing its identifier, type or length.
 */
export const decodeArchiveStream = (data: Uint8Array): IworkObject[] => {
  const objects: IworkObject[] = [];
  let pos = 0;
  while (pos < data.length) {
    const recordAt = pos;
    const lenRes = readVarint(data, pos);
    if (lenRes.value > data.length - lenRes.pos) {
      throw codecError(
        "Truncated",
        `ArchiveInfo needs ${lenRes.value} bytes, only ${data.length - lenRes.pos} left`,
        lenRes.pos,
      );
    }
    const archiveInfo = parseIn(data, data.subarray(lenRes.pos, lenRes.pos + lenRes.value));
    pos = lenRes.pos + lenRes.value;

    const identifier = getBigInt(archiveInfo, ARCHIVE_INFO.identifier);
    if (Option.isNone(identifier))
      throw codecError("Malformed", "ArchiveInfo has no identifier", recordAt);
    const messages: IworkMessage[] = [];
    for (const miBytes of getAllBytes(archiveInfo, ARCHIVE_INFO.message_infos)) {
      const mi = parseIn(data, miBytes);
      const type = getVarint(mi, MESSAGE_INFO.type);
      const length = getVarint(mi, MESSAGE_INFO.length);
      if (Option.isNone(type) || Option.isNone(length)) {
        const missing = Option.isNone(type) ? "type" : "length";
        throw withLocation(codecError("Malformed", `MessageInfo has no ${missing}`, recordAt), {
          objectId: identifier,
        });
      }
      const size = length.value;
      if (size > data.length - pos) {
        throw withLocation(
          codecError(
            "Truncated",
            `payload needs ${size} bytes, only ${data.length - pos} left`,
            pos,
          ),
          { objectId: identifier },
        );
      }
      messages.push({ type: type.value, payload: data.subarray(pos, pos + size) });
      pos += size;
    }
    objects.push({ identifier: identifier.value, messages });
  }
  return objects;
};

/** Decode an `.iwa` file (dechunk + parse the object stream). */
export const decodeIwa = (
  iwaBytes: Uint8Array,
  options?: DechunkOptions,
): Result.Result<IworkObject[], IworkError> =>
  Result.try({
    try: () => decodeArchiveStream(dechunk(iwaBytes, options)),
    catch: toIworkError,
  });
