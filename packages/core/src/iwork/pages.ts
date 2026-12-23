/**
 * effect-document: pages (read-only, experimental)
 *
 * Reads the body text of Apple Pages (.pages) documents: the storage that
 * `TP.DocumentArchive.body_storage` points to, one paragraph per line.
 * Styling, headings, lists and tables are not yet reconstructed. There are no
 * public Pages fixtures, so this is unvalidated against real files.
 */

import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  type Block,
  type Content,
  defineProfile,
  type Doc,
  document,
  type FeaturesOf,
  type Format,
  logDiagnostic,
  makeReaderTag,
  Para,
  type ParseError,
  type Reader,
  Str,
  trustAs,
} from "../index.ts";
import { componentPaths, decodeComponent, type IworkBundle } from "./bundle.ts";
import type { IworkError } from "./errors.ts";
import { parseMessage } from "./protobuf.ts";
import {
  eachComponent,
  type IworkReaderOptions,
  openInput,
  reportFormatVersion,
  toParseError,
} from "./read.ts";
import { makeObjectResolver, referenceAt } from "./resolver.ts";
import { sniffPages } from "./sniff.ts";

export { sniffPages } from "./sniff.ts";
import {
  DOCUMENT_COMPONENT,
  STORAGE_KIND,
  TP_DOCUMENT_ARCHIVE,
  TP_DOCUMENT_BODY_STORAGE_FIELD,
  TSWP_STORAGE_ARCHIVE,
} from "./registry.ts";
import { attachmentCount, storageKind, storageParagraphs } from "./text.ts";
import { settingOr } from "../io/settings.ts";

export type { IworkReaderOptions } from "./read.ts";

/** The features the Pages profile allows, as a list. */
export const pagesFeatures = [
  "block.para",
  "block.plain",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
] as const;

/** The Pages (read) profile. */
export const Pages = defineProfile("pages", pagesFeatures);
/** The features the Pages profile allows, as a type: the phantom of its documents. */
export type PagesFeature = FeaturesOf<typeof Pages>;

/** A storage's text paragraphs, one `Para` each. */
const storageBlocks = (payload: Uint8Array): Block[] =>
  storageParagraphs(payload).map((line) => new Para({ content: [new Str({ text: line })] }));

/** The storages of a document that say they aren't body text: the fallback leaves them out. */
const NOT_BODY: ReadonlySet<number> = new Set([
  STORAGE_KIND.HEADER,
  STORAGE_KIND.FOOTNOTE,
  STORAGE_KIND.NOTE,
  STORAGE_KIND.CELL,
  STORAGE_KIND.TABLEOFCONTENTS,
]);

/** The payload of the document's body storage; `None` when it has none (a page-layout document). */
const bodyStorage = (bundle: IworkBundle): Result.Result<Option.Option<Uint8Array>, IworkError> =>
  Result.flatMap(decodeComponent(bundle, DOCUMENT_COMPONENT), (objects) => {
    const bodyId = Arr.findFirst(
      objects.flatMap((o) => o.messages),
      (m) => m.type === TP_DOCUMENT_ARCHIVE,
    ).pipe(
      Option.flatMap((m) => referenceAt(parseMessage(m.payload), TP_DOCUMENT_BODY_STORAGE_FIELD)),
    );
    if (Option.isNone(bodyId)) return Result.succeed(Option.none());
    return Result.flatMap(makeObjectResolver(bundle), (resolver) =>
      Result.map(resolver.resolve(bodyId.value), (found) =>
        Option.flatMap(found, (o) =>
          Option.map(
            Arr.findFirst(o.messages, (m) => TSWP_STORAGE_ARCHIVE.has(m.type)),
            (m) => m.payload,
          ),
        ),
      ),
    );
  });

/** Report what the body holds that this reader leaves out: tables, images and other inline objects. */
const reportAttachments = (payload: Uint8Array): Effect.Effect<void> =>
  Effect.suspend(() => {
    const count = attachmentCount(payload);
    return count === 0
      ? Effect.void
      : logDiagnostic({
          format: "pages",
          stage: "read",
          code: "pages.attachmentsSkipped",
          severity: "dropped-content",
          path: [],
          detail: `${count} object(s) placed in the text (tables, images, shapes) are not read`,
        });
  });

/**
 * Create a Pages Reader. A document without body text (a page-layout one) is
 * read as the text of its text boxes, template text included, and reported.
 * A component that fails to decode fails the read unless `lenient`.
 */
export const makePagesReader = (options: IworkReaderOptions = {}): Reader<PagesFeature> => {
  /** Every storage that may be body text, in component order. */
  const readTextBoxes = (bundle: IworkBundle) =>
    Effect.andThen(
      logDiagnostic({
        format: "pages",
        stage: "read",
        code: "pages.noBody",
        severity: "converted",
        path: [],
        detail:
          "the document has no readable body text; reading its text boxes, whose order is unknown and which may include template text",
      }),
      eachComponent(
        "pages",
        bundle,
        componentPaths(bundle, () => true),
        options,
        (obj) =>
          obj.messages.flatMap((msg) =>
            TSWP_STORAGE_ARCHIVE.has(msg.type) &&
            !Option.exists(storageKind(msg.payload), (kind) => NOT_BODY.has(kind))
              ? storageBlocks(msg.payload)
              : [],
          ),
      ).pipe(Effect.map((decoded) => decoded.flatMap(({ items }) => items))),
    );

  const read = (input: Content): Effect.Effect<Doc<PagesFeature>, ParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("pages", input, options);
      yield* reportFormatVersion("pages", bundle);
      const body = bodyStorage(bundle);
      if (Result.isFailure(body) && !settingOr(options.lenient, false))
        return yield* toParseError("pages", body.failure);
      const storage = Option.flatten(Result.getSuccess(body));
      if (Option.isNone(storage))
        return trustAs<PagesFeature>(document(yield* readTextBoxes(bundle)));
      yield* reportAttachments(storage.value);
      return trustAs<PagesFeature>(document(storageBlocks(storage.value)));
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
