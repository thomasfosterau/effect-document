/** What Pages and Keynote share of the images and tables placed in a document. */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { imageInfo, Resource } from "../schema/index.ts";
import { logDiagnostic, type DocumentParseError } from "../io/index.ts";
import type { IworkApp } from "./app.ts";
import type { IworkBundle } from "./bundle.ts";
import { type IworkError, withLocation } from "./errors.ts";
import { dataInfoOf, readPackageMetadata } from "./metadata.ts";
import { attempt, toParseError } from "./read.ts";
import { EMPTY_TABLE, type makeTableReader, type NumbersTable } from "./tables.ts";

/** The media types of the images iWork holds that `imageInfo` doesn't know. */
const EXTENSION_TYPES = new Map([
  ["bmp", "image/bmp"],
  ["heic", "image/heic"],
  ["heif", "image/heif"],
  ["pdf", "application/pdf"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["webp", "image/webp"],
]);

/** An image's media type: what its bytes say, or else its file's extension. */
const mediaTypeOf = (bytes: Uint8Array, fileName: string): string =>
  Option.match(imageInfo(bytes), {
    onNone: () =>
      EXTENSION_TYPES.get(fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase()) ??
      "application/octet-stream",
    onSome: (info) => info.mediaType,
  });

/** Reads a table as {@link makeTableReader}'s reader does, noting a malformed one in `malformed` and leaving it empty when `lenient`. */
export const tolerantly =
  (readTable: ReturnType<typeof makeTableReader>, lenient: boolean, malformed: IworkError[]) =>
  (id: bigint): Option.Option<NumbersTable> => {
    const table = attempt(() => readTable(id));
    if (Result.isSuccess(table)) return table.success;
    const failure = withLocation(table.failure, { objectId: Option.some(id) });
    if (!lenient) throw failure;
    malformed.push(failure);
    return Option.some(EMPTY_TABLE);
  };

/** Report the tables {@link tolerantly} left out. */
export const reportMalformed = (
  format: IworkApp,
  malformed: ReadonlyArray<IworkError>,
): Effect.Effect<void> =>
  Effect.forEach(
    malformed,
    (error) =>
      logDiagnostic({
        format,
        stage: "read",
        code: `${format}.tableMalformed`,
        severity: "dropped-content",
        path: [],
        detail: `leaving out a table, which failed to decode: ${error.message}`,
      }),
    { concurrency: 1, discard: true },
  );

/** The data files with the ids `placedIn` finds, or none when a malformed object stops it and `lenient`; the ones the package doesn't hold are left out. */
export const readImages = (
  format: IworkApp,
  bundle: IworkBundle,
  placedIn: () => ReadonlySet<bigint>,
  lenient: boolean,
): Effect.Effect<ReadonlyMap<bigint, Resource>, DocumentParseError> =>
  Effect.gen(function* () {
    const found = attempt(placedIn);
    if (Result.isFailure(found) && !lenient) return yield* toParseError(format, found.failure);
    const placed = Result.getOrElse(found, (): ReadonlySet<bigint> => new Set());
    if (placed.size === 0) return new Map<bigint, Resource>();
    const metadata = readPackageMetadata(bundle);
    if (Result.isFailure(metadata) && !lenient)
      return yield* toParseError(format, metadata.failure);
    const infos = Option.flatten(Result.getSuccess(metadata));
    const files = globalThis.Array.from(placed).flatMap((id) =>
      Array.fromOption(
        Option.flatMap(infos, (packageMetadata) => dataInfoOf(packageMetadata, id)).pipe(
          Option.flatMap((info) =>
            Option.map(
              Option.filter(info.path, (path) => bundle.entries.includes(path)),
              (path) => ({ id, path, name: info.preferredFileName }),
            ),
          ),
        ),
      ),
    );
    const read = yield* Effect.forEach(
      files,
      ({ id, path, name }) =>
        bundle.readEntry(path).pipe(
          Effect.map((bytes) =>
            Option.some([
              id,
              new Resource({
                bytes,
                mediaType: mediaTypeOf(bytes, path),
                filename: Option.liftPredicate(name, (text) => text !== ""),
              }),
            ] as const),
          ),
          Effect.catch((error) =>
            lenient ? Effect.succeedNone : Effect.fail(toParseError(format, error)),
          ),
        ),
      { concurrency: 1 },
    );

    return new Map(Array.getSomes(read));
  });
