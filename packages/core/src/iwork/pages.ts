/**
 * effect-document: pages (read-only, experimental)
 *
 * Reads the body of Apple Pages (.pages) documents, the storage that
 * `TP.DocumentArchive.body_storage` points to: headings, lists, character
 * styling, links, footnotes, and the tables, images and text boxes placed in
 * the text.
 */

import * as Context from "effect/Context";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { document } from "../schema/index.ts";
import {
  defineProfile,
  type Doc,
  type FeaturesOf,
  type LossSeverity,
  trustAs,
} from "../profile/index.ts";
import {
  type Content,
  type Format,
  logDiagnostic,
  type DocumentParseError,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { BODY_TYPES, makeBodyReader, placedImages } from "./body.ts";
import type { IworkError } from "./errors.ts";
import { type Objects, payloadOf } from "./objects.ts";
import { readImages, reportMalformed, tolerantly } from "./placed.ts";
import { parseMessage } from "./protobuf.ts";
import {
  attempt,
  IworkReaderOptions,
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
import { makeTableReader, noLosses, reportTableLosses, TABLE_TYPES } from "./tables.ts";
import { storageKind } from "./text.ts";
import { checked, settingOr } from "../io/settings.ts";

export { IworkReaderOptions } from "./read.ts";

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
  Array.findFirst(
    globalThis.Array.from(objects.values()).flatMap((iworkObject) => iworkObject.messages),
    (iworkMessage) => iworkMessage.type === TP_DOCUMENT_ARCHIVE,
  ).pipe(
    Option.flatMap((iworkMessage) =>
      referenceAt(parseMessage(iworkMessage.payload), TP_DOCUMENT_BODY_STORAGE_FIELD),
    ),
    Option.filter((id) => Option.isSome(payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE))),
  );

/** Every storage that may be body text, in component order. */
const textBoxes = (objects: Objects): ReadonlyArray<bigint> =>
  globalThis.Array.from(objects.keys()).filter((id) =>
    Option.exists(
      payloadOf(objects, Option.some(id), TSWP_STORAGE_ARCHIVE),
      (payload) => !Option.exists(storageKind(payload), (kind) => NOT_BODY.has(kind)),
    ),
  );

const report = (code: string, severity: LossSeverity, detail: string): Effect.Effect<void> =>
  logDiagnostic({ format: "pages", stage: "read", code, severity, path: [], detail });

/**
 * Create a Pages Reader. A document without body text (a page-layout one) is
 * read as the text of its text boxes, template text included, and reported.
 * A component, table or image that fails to decode fails the read unless
 * `lenient`.
 */
export const makePagesReader = (given: IworkReaderOptions = {}): Reader<PagesFeature> => {
  const options = checked(IworkReaderOptions, given);
  const lenient = settingOr(options.lenient, false);

  const read = (input: Content): Effect.Effect<Doc<PagesFeature>, DocumentParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("pages", input, options);
      yield* reportFormatVersion("pages", bundle);
      const objects = yield* loadObjects("pages", bundle, options, WANTED);
      const images = yield* readImages("pages", bundle, () => placedImages(objects), lenient);
      const losses = noLosses();
      const malformed: IworkError[] = [];
      const reader = makeBodyReader({
        objects,
        images,
        readTable: tolerantly(makeTableReader(objects, losses, true), lenient, malformed),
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
      yield* reportTableLosses("pages", losses);
      yield* reportMalformed("pages", malformed);
      if (reader.skipped() > 0)
        yield* report(
          "pages.attachmentsSkipped",
          "dropped-content",
          `${reader.skipped()} object(s) placed in the text (charts, shapes, movies, missing images) are not read`,
        );

      return trustAs<PagesFeature>(document(blocks.success, {}, reader.resources()));
    });
  return makeReader({ format: "pages", profile: Pages, read, readStream: Option.none() });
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

/** A Pages reader, as a service: a program that depends on it can have one provided. */
export class PagesReader extends Context.Service<PagesReader, Reader<PagesFeature>>()(
  "@thomasfosterau/effect-document/PagesReader",
) {
  /** The Pages reader with its default options. */
  static readonly layer = Layer.sync(PagesReader, () => makePagesReader());

  /** A Pages reader with `options`. */
  static readonly layerWith = (options: IworkReaderOptions): Layer.Layer<PagesReader> =>
    Layer.sync(PagesReader, () => makePagesReader(options));
}
