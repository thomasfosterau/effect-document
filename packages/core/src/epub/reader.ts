/** EPUB → document: the pages of a book, in the order its package gives them. */

import { parseDocument } from "@thomasfosterau/effect-xml/Html";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { document, Resource } from "../schema/index.ts";
import { type Doc, trustAs } from "../profile/index.ts";
import {
  bytes,
  type Content,
  contentToBytes,
  DocumentParseError,
  limitNestingDepth,
  logDiagnostics,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { MediaBag } from "../io/pictures.ts";
import { checked, limitSetting, setting, settingOr } from "../io/settings.ts";
import { skippedContent } from "../io/skipped.ts";
import { parsePage } from "../html/parse.ts";
import { pageLimits, readPage } from "../html/reader.ts";
import { ZipError, ZipLimits, ZipReader } from "../zip/archive.ts";
import { COVER, FORMAT } from "./conventions.ts";
import { failure, type Item, readPackage } from "./package.ts";
import { type BookPage, joinPages } from "./pages.ts";
import { Epub, type EpubFeature } from "./profile.ts";
import { toHtml } from "./xhtml.ts";

/** Options for the EPUB reader. */
export const EpubReaderOptions = Schema.Struct({
  /** The deepest nesting read; a deeper document fails with a `"LimitExceeded"` error. Default 128. */
  maxDepth: limitSetting,
  /**
   * How many elements a book may gain by notes that are referred to more than
   * once, as each reference has the note's text. Default 1,000,000.
   */
  maxRepeated: limitSetting,
  /** Limits against zip bombs. */
  limits: setting(ZipLimits),
});
export type EpubReaderOptions = typeof EpubReaderOptions.Type;

/** A page that is only a picture, as its `html` element. */
const picturePage = (path: string) =>
  parseDocument(
    `<body><p><img src="${encodeURI(`/${path}`).replaceAll('"', "%22")}"></p></body>`,
  ).pipe(
    Effect.map(({ documentElement }) => documentElement),
    Effect.orDie,
  );

/** What a book is read from. */
interface Source {
  readonly zip: ZipReader;
  readonly media: MediaBag;
  readonly types: ReadonlyMap<string, string>;
}

/** The address in the document's media bag of the picture at `path`. */
const pictureAt =
  ({ zip, media, types }: Source) =>
  (path: string): Option.Option<string> =>
    Option.map(
      Option.all({
        mediaType: Option.fromUndefinedOr(types.get(path)),
        bytes: zip.bytes(path),
      }),
      (file) => media.add(new Resource(file)),
    );

const pageAt = Effect.fnUntraced(function* ({ zip }: Source, item: Item, maxDepth: number) {
  const { path, mediaType } = item;
  if (mediaType.startsWith("image/")) return { path, root: yield* picturePage(path) };
  const content = zip.bytes(path);
  if (Option.isNone(content)) return yield* failure("MissingPart", `missing page: ${path}`, path);
  const root = yield* parsePage(bytes(content.value), maxDepth, FORMAT, toHtml);

  return { path, root };
});

/** What is thrown while an archive is read, as an error of the reader's. */
const readFailure = (cause: unknown): DocumentParseError => {
  if (cause instanceof DocumentParseError) return cause;
  return cause instanceof ZipError
    ? failure(cause.kind, cause.message, "", cause)
    : new DocumentParseError({
        format: FORMAT,
        reason: `Failed to read epub: ${String(cause)}`,
        cause,
      });
};

const readBook = Effect.fnUntraced(function* (input: Content, options: EpubReaderOptions) {
  const limits = pageLimits(options);
  const zip = new ZipReader(contentToBytes(input), settingOr(options.limits, {}));
  const book = yield* readPackage(zip);
  const media = new MediaBag();
  const source: Source = {
    zip,
    media,
    types: new Map(book.items.map(({ path, mediaType }) => [path, mediaType])),
  };
  // the contents say again what the headings do
  const read = book.pages.filter(({ properties }) => !properties.includes("nav"));
  zip.prefetch(read.map(({ path }) => path));
  const pages: ReadonlyArray<BookPage> = yield* Effect.forEach(
    read,
    (item) => pageAt(source, item, limits.maxDepth),
    { concurrency: 1 },
  );
  const cover = Option.flatMap(book.cover, ({ path }) => pictureAt(source)(path));
  const blocks = yield* readPage(joinPages(pages, pictureAt(source)), {
    ...limits,
    format: FORMAT,
    media,
  });
  yield* logDiagnostics(
    skippedContent(FORMAT, read.length < book.pages.length ? ["tables of contents"] : []),
  );
  const meta = Option.match(cover, {
    onNone: () => book.meta,
    onSome: (url) => ({ ...book.meta, [COVER]: url }),
  });
  const doc: Doc<EpubFeature> = trustAs(document(blocks, meta, media.resources));

  return yield* limitNestingDepth(FORMAT, doc, limits.maxDepth);
});

/** Create an EPUB Reader. */
export const makeEpubReader = (given: EpubReaderOptions = {}): Reader<EpubFeature> => {
  const options = checked(EpubReaderOptions, given);
  return makeReader({
    format: FORMAT,
    profile: Epub,
    readStream: Option.none(),
    read: (input) =>
      Effect.suspend(() => readBook(input, options)).pipe(
        Effect.catchDefect((defect) => Effect.fail(readFailure(defect))),
      ),
  });
};

/** An EPUB reader, as a service: a program that depends on it can have one provided. */
export class EpubReader extends Context.Service<EpubReader, Reader<EpubFeature>>()(
  "@thomasfosterau/effect-document/EpubReader",
) {
  /** The EPUB reader with its default options. */
  static readonly layer = Layer.sync(EpubReader, () => makeEpubReader());

  /** An EPUB reader with `options`. */
  static readonly layerWith = (options: EpubReaderOptions): Layer.Layer<EpubReader> =>
    Layer.sync(EpubReader, () => makeEpubReader(options));
}
