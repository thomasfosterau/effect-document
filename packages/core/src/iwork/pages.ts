/**
 * effect-document: pages (read-only, experimental)
 *
 * Reads the body of Apple Pages (.pages) documents, the storage that
 * `TP.DocumentArchive.body_storage` points to: headings, lists, character
 * styling, links, footnotes, and the tables, images and text boxes placed in
 * the text.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  type Content,
  defineProfile,
  type Doc,
  document,
  type FeaturesOf,
  type Format,
  imageInfo,
  logDiagnostic,
  type LossSeverity,
  makeReaderTag,
  type ParseError,
  type Reader,
  Resource,
  trustAs,
} from "../index.ts";
import { BODY_TYPES, makeBodyReader, placedImages } from "./body.ts";
import type { IworkBundle } from "./bundle.ts";
import { type IworkError, withLocation } from "./errors.ts";
import { dataInfoOf, readPackageMetadata } from "./metadata.ts";
import { type Objects, payloadOf } from "./objects.ts";
import { parseMessage } from "./protobuf.ts";
import {
  attempt,
  type IworkReaderOptions,
  loadObjects,
  openInput,
  reportFormatVersion,
  toParseError,
} from "./read.ts";
import { referenceAt } from "./resolver.ts";
import { sniffPages } from "./sniff.ts";

export { sniffPages } from "./sniff.ts";
import {
  STORAGE_KIND,
  TP_DOCUMENT_ARCHIVE,
  TP_DOCUMENT_BODY_STORAGE_FIELD,
  TSWP_STORAGE_ARCHIVE,
} from "./registry.ts";
import {
  EMPTY_TABLE,
  makeTableReader,
  noLosses,
  type NumbersTable,
  reportTableLosses,
  TABLE_TYPES,
} from "./tables.ts";
import { storageKind } from "./text.ts";
import { settingOr } from "../io/settings.ts";

export type { IworkReaderOptions } from "./read.ts";

/** The features the Pages profile allows, as a list. */
export const pagesFeatures = [
  "block.para",
  "block.plain",
  "block.header",
  "block.bulletList",
  "block.orderedList",
  "block.table",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
  "inline.emph",
  "inline.strong",
  "inline.underline",
  "inline.strikeout",
  "inline.superscript",
  "inline.subscript",
  "inline.smallCaps",
  "inline.link",
  "inline.image",
  "inline.note",
] as const;

/** The Pages (read) profile. */
export const Pages = defineProfile("pages", pagesFeatures);
/** The features the Pages profile allows, as a type: the phantom of its documents. */
export type PagesFeature = FeaturesOf<typeof Pages>;

/** The storages of a document that say they aren't body text: the fallback leaves them out. */
const NOT_BODY: ReadonlySet<number> = new Set([
  STORAGE_KIND.HEADER,
  STORAGE_KIND.FOOTNOTE,
  STORAGE_KIND.NOTE,
  STORAGE_KIND.CELL,
  STORAGE_KIND.TABLEOFCONTENTS,
]);

/** The message types the reader keeps. */
const WANTED: ReadonlySet<number> = new Set([TP_DOCUMENT_ARCHIVE, ...BODY_TYPES, ...TABLE_TYPES]);

/** The identifier of the document's body storage; `None` when it has none (a page-layout document). */
const bodyStorage = (objects: Objects): Option.Option<bigint> =>
  Arr.findFirst(
    Array.from(objects.values()).flatMap((o) => o.messages),
    (m) => m.type === TP_DOCUMENT_ARCHIVE,
  ).pipe(
    Option.flatMap((m) => referenceAt(parseMessage(m.payload), TP_DOCUMENT_BODY_STORAGE_FIELD)),
    Option.filter((id) => Option.isSome(payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE))),
  );

/** Every storage that may be body text, in component order. */
const textBoxes = (objects: Objects): ReadonlyArray<bigint> =>
  Array.from(objects.keys()).filter((id) =>
    Option.exists(
      payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE),
      (payload) => !Option.exists(storageKind(payload), (kind) => NOT_BODY.has(kind)),
    ),
  );

/** The media types of the images Pages holds that `imageInfo` doesn't know. */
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

const report = (code: string, severity: LossSeverity, detail: string): Effect.Effect<void> =>
  logDiagnostic({ format: "pages", stage: "read", code, severity, path: [], detail });

/**
 * Create a Pages Reader. A document without body text (a page-layout one) is
 * read as the text of its text boxes, template text included, and reported.
 * A component, table or image that fails to decode fails the read unless
 * `lenient`.
 */
export const makePagesReader = (options: IworkReaderOptions = {}): Reader<PagesFeature> => {
  const lenient = settingOr(options.lenient, false);

  /** `readTable`, noting a malformed table in `malformed` and leaving it empty when `lenient`. */
  const tolerantly =
    (readTable: ReturnType<typeof makeTableReader>, malformed: IworkError[]) =>
    (id: bigint): Option.Option<NumbersTable> => {
      const table = attempt(() => readTable(id));
      if (Result.isSuccess(table)) return table.success;
      const failure = withLocation(table.failure, { objectId: Option.some(id) });
      if (!lenient) throw failure;
      malformed.push(failure);
      return Option.some(EMPTY_TABLE);
    };

  /** The data files of the images placed in the text; the ones the package doesn't hold are left out. */
  const readImages = (bundle: IworkBundle, objects: Objects) =>
    Effect.gen(function* () {
      const placed = Array.from(placedImages(objects));
      if (Arr.isReadonlyArrayEmpty(placed)) return new Map<bigint, Resource>();
      const metadata = readPackageMetadata(bundle);
      if (Result.isFailure(metadata) && !lenient)
        return yield* toParseError("pages", metadata.failure);
      const infos = Option.flatten(Result.getSuccess(metadata));
      const files = placed.flatMap((id) =>
        Arr.fromOption(
          Option.flatMap(infos, (m) => dataInfoOf(m, id)).pipe(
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
                  filename: Option.liftPredicate(name, (n) => n !== ""),
                }),
              ] as const),
            ),
            Effect.catch((e) =>
              lenient ? Effect.succeedNone : Effect.fail(toParseError("pages", e)),
            ),
          ),
        { concurrency: 1 },
      );
      return new Map(Arr.getSomes(read));
    });

  const read = (input: Content): Effect.Effect<Doc<PagesFeature>, ParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("pages", input, options);
      yield* reportFormatVersion("pages", bundle);
      const objects = yield* loadObjects("pages", bundle, options, WANTED);
      const images = yield* readImages(bundle, objects);
      const losses = noLosses();
      const malformed: IworkError[] = [];
      const reader = makeBodyReader({
        objects,
        images,
        readTable: tolerantly(makeTableReader(objects, losses), malformed),
      });
      const body = bodyStorage(objects);
      if (Option.isNone(body))
        yield* report(
          "pages.noBody",
          "converted",
          "the document has no readable body text; reading its text boxes, whose order is unknown and which may include template text",
        );
      const storages = Option.match(body, {
        onNone: () => textBoxes(objects),
        onSome: (id): ReadonlyArray<bigint> => [id],
      });
      const blocks = attempt(() => storages.flatMap(reader.blocks));
      if (Result.isFailure(blocks)) return yield* toParseError("pages", blocks.failure);
      // rich text cells are read as rich text here
      yield* reportTableLosses("pages", { ...losses, richText: 0 });
      yield* Effect.forEach(
        malformed,
        (e) =>
          report(
            "pages.tableMalformed",
            "dropped-content",
            `leaving out a table, which failed to decode: ${e.message}`,
          ),
        { concurrency: 1, discard: true },
      );
      if (reader.skipped() > 0)
        yield* report(
          "pages.attachmentsSkipped",
          "dropped-content",
          `${reader.skipped()} object(s) placed in the text (charts, shapes, movies, missing images) are not read`,
        );
      return trustAs<PagesFeature>(document(blocks.success, {}, reader.resources()));
    });
  return { format: "pages", profile: Pages, read, readStream: Option.none() };
};

/** The Pages profile (alias of {@link Pages}). */
export const profile = Pages;

/** The Pages format bundle (read-only) for use with `convert`. */
export const format: Format<PagesFeature> = {
  id: "pages",
  sniff: Option.some(sniffPages),
  extensions: ["pages"],
  mimeTypes: ["application/vnd.apple.pages"],
  readProfile: Pages,
  writeProfile: Pages,
  reader: Option.some(makePagesReader()),
  writer: Option.none(),
};

/** The Context tag for the Pages reader, so a program can depend on a Pages reader and have one provided. */
export const PagesReaderTag = makeReaderTag<PagesFeature>("pages");
/** A Layer providing the default Pages reader for {@link PagesReaderTag}. */
export const PagesReaderLive = Layer.succeed(PagesReaderTag, makePagesReader());
