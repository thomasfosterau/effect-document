/**
 * The PDF Reader: .pdf bytes -> a prose document in the PDF profile.
 *
 * Opens the file (repairing a damaged cross-reference table if need be),
 * extracts each page's positioned text, and builds headings, paragraphs,
 * lists, code blocks and quotes from the structure tree of a tagged PDF (see
 * `text/structure`), or else infers them from the layout (see `text/layout`);
 * inline styling always comes from the fonts. Pictures (see `pictures.ts`) go between the blocks,
 * or where the structure tree has them. The document information dictionary becomes the metadata
 * (`title`, `author`, `subject`, `keywords`, `creator`, `producer`, `created`, `modified`).
 *
 * An encrypted file is read when it opens without a password or the one given. A page that paints images but has no text
 * layer (a scan) yields its pictures alone unless the reader is given an OCR engine (see
 * `ocr.ts`); the pages still without text are listed in the document's
 * `pagesWithoutText` metadata.
 */

import * as Context from "effect/Context";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type Block, document, DEFAULT_MAX_NESTING_DEPTH, type Meta } from "../schema/index.ts";
import { type Doc, type Diagnostic, trustAs } from "../profile/index.ts";
import {
  type Content,
  limitNestingDepth,
  logDiagnostics,
  DocumentParseError,
  SourcePosition,
  type ParseErrorCode,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { describeCause } from "./describe.ts";
import { PdfFile } from "./cos/file.ts";
import { PdfSyntaxError } from "./cos/parser.ts";
import { attemptRepairable, PdfFilterError, PdfLimits } from "./cos/limits.ts";
import { PdfEncryptedError } from "./cos/encrypted.ts";
import { isString, latin1ToBytes, type PdfDict } from "./cos/objects.ts";
import { readPdfDate } from "./dates.ts";
import { decodeTextString } from "./text/encodings.ts";
import { withAnchors } from "./text/anchors.ts";
import { isAnnotationMcid } from "./text/annotations.ts";
import { type PageText, type ShownText, type TextGlyph, extractText } from "./text/extract.ts";
import type { Picture } from "./text/pictures.ts";
import { withoutRotatedText } from "./text/direction.ts";
import { withoutFurniture } from "./text/furniture.ts";
import { layoutBlocks, ReadingOrder, structureBlocks } from "./text/layout.ts";
import { withDrawnLines } from "./text/rules.ts";
import { readStructure } from "./text/structure.ts";
import { readOutline } from "./text/outline.ts";
import { OcrEngine, type OcrEngineShape, ocrGlyphs, toOcrImage } from "./ocr.ts";
import { NO_PICTURES, pageList, readPictures } from "./pictures.ts";
import { Pdf, type PdfFeature } from "./profile.ts";
import { checked, limitSetting, optionOf, setting, settingOr } from "../io/settings.ts";

/** PDF bytes from content; text is taken one byte per character (Latin-1). */
export const pdfBytes = (input: Content): Uint8Array =>
  Predicate.isTagged(input, "Bytes") ? input.bytes : latin1ToBytes(input.text);

const META_KEYS = [
  ["Title", "title"],
  ["Author", "author"],
  ["Subject", "subject"],
  ["Keywords", "keywords"],
  ["Creator", "creator"],
  ["Producer", "producer"],
] as const;

const DATE_META_KEYS = [
  ["CreationDate", "created"],
  ["ModDate", "modified"],
] as const;

/** A text string of `dict`, trimmed; empty when there is none. */
const textAt = (file: PdfFile, dict: PdfDict, key: string): string =>
  Option.match(Option.liftPredicate(file.lookup(dict, key), isString), {
    onNone: () => "",
    onSome: (pdfString) => decodeTextString(pdfString.bytes).trim(),
  });

/** The document information dictionary, and the language of the text, as metadata. */
export const readMeta = (file: PdfFile): Meta => {
  const info = Option.toArray(file.info);
  const texts = info.flatMap((dict) =>
    META_KEYS.map(([key, name]) => [name, textAt(file, dict, key)] as const),
  );
  const dates = info.flatMap((dict) =>
    DATE_META_KEYS.map(
      ([key, name]) =>
        [name, Option.getOrElse(readPdfDate(textAt(file, dict, key)), () => "")] as const,
    ),
  );
  const lang = ["lang", textAt(file, file.catalog, "Lang")] as const;
  return Record.fromEntries([...texts, ...dates, lang].filter(([, text]) => text !== ""));
};

/**
 * A PDF failure's `DocumentParseError` code: `LimitExceeded` when the parser
 * refused input nested too deeply or the file went past the
 * {@link PdfLimits}, `MalformedBinary` for any other syntax or
 * filter failure, `Encrypted` for an encrypted file.
 */
const pdfCode = (cause: unknown): Option.Option<ParseErrorCode> =>
  cause instanceof PdfSyntaxError || cause instanceof PdfFilterError
    ? Option.orElseSome(cause.code, () => "MalformedBinary")
    : cause instanceof PdfEncryptedError
      ? Option.some("Encrypted")
      : Option.none();

/** Where in the file a PDF failure happened: a syntax error's offset. */
const pdfPosition = (cause: unknown): Option.Option<SourcePosition> =>
  cause instanceof PdfSyntaxError
    ? Option.some(SourcePosition.make({ offset: Option.some(cause.offset) }))
    : Option.none();

/**
 * Open a PDF, failing with a `DocumentParseError` if it can't be read or its password is missing,
 * or if its streams decode past `limits`, which reading its text keeps to as well.
 * An encrypted file is read when it opens without a password, or with `password`.
 */
export const openPdf = (
  input: Content,
  limits: PdfLimits = {},
  password: Redacted.Redacted = Redacted.make(""),
): Effect.Effect<PdfFile, DocumentParseError> =>
  Effect.try({
    try: () => PdfFile.open(pdfBytes(input), limits, password),
    catch: (cause) =>
      new DocumentParseError({
        format: "pdf",
        reason: describeCause(cause),
        code: pdfCode(cause),
        position: pdfPosition(cause),
        cause,
      }),
  }).pipe(
    Effect.flatMap((file) =>
      Option.match(file.locked, {
        onNone: () => Effect.succeed(file),
        onSome: (reason) =>
          Effect.fail(
            new DocumentParseError({
              format: "pdf",
              reason: `the PDF is encrypted, and ${reason}`,
              code: Option.some("Encrypted"),
            }),
          ),
      }),
    ),
  );

/** What the reader reads unless told otherwise. */
const SHOWN: ShownText = { annotations: true, hiddenLayers: false };

/** The positioned text of every page. */
export const readPages = (file: PdfFile, shown: ShownText = SHOWN): PageText[] =>
  extractText(file, shown);

/** The text of layers that are not shown, as one `pdf.hiddenLayers` diagnostic. */
const hiddenText = (pages: ReadonlyArray<PageText>): ReadonlyArray<Diagnostic> => {
  const numbers = pages.flatMap((page, index) => (page.hiddenGlyphs > 0 ? [index + 1] : []));
  const count = pages.reduce((total, page) => total + page.hiddenGlyphs, 0);
  return count === 0
    ? []
    : [
        {
          format: "pdf",
          stage: "read",
          code: "pdf.hiddenLayers",
          severity: "dropped-content",
          path: [],
          detail: `characters in layers that are not shown: ${count} left out (${pageList(numbers)})`,
        },
      ];
};

/** What the pages show that can't be read as text, as one `pdf.unreadableText` diagnostic. */
const unreadableText = (pages: ReadonlyArray<PageText>): ReadonlyArray<Diagnostic> => {
  const numbers = pages.flatMap((page, index) => (page.lostGlyphs > 0 ? [index + 1] : []));
  const count = pages.reduce((total, page) => total + page.lostGlyphs, 0);
  return count === 0
    ? []
    : [
        {
          format: "pdf",
          stage: "read",
          code: "pdf.unreadableText",
          severity: "dropped-content",
          path: [],
          detail: `characters the file gives no text for: ${count} left out (${pageList(numbers)})`,
        },
      ];
};

/** The furniture of the pages that is not read, as one `pdf.pageFurniture` diagnostic. */
const leftOut = (texts: ReadonlyArray<string>): ReadonlyArray<Diagnostic> =>
  Array.isReadonlyArrayEmpty(texts)
    ? []
    : [
        {
          format: "pdf",
          stage: "read",
          code: "pdf.pageFurniture",
          severity: "dropped-content",
          path: [],
          detail: `running headers, footers and page numbers left out: ${texts
            .slice(0, 5)
            .map((text) => `"${text}"`)
            .join(", ")}${texts.length > 5 ? ` and ${texts.length - 5} more` : ""}`,
        },
      ];

/** Whether a page has any visible text. */
const hasText = (page: PageText): boolean =>
  // a stamp on a scan is no text of the page's
  page.glyphs.some(
    ({ mcid, text }) => text.trim() !== "" && !Option.exists(mcid, isAnnotationMcid),
  );

/**
 * The 1-based numbers of the pages that paint images but have no text: the
 * scanned pages a reader without OCR (or whose engine found nothing) could
 * not read.
 */
export const pagesWithoutText = (pages: ReadonlyArray<PageText>): number[] =>
  pages.flatMap((page, index) =>
    !hasText(page) && Array.isReadonlyArrayNonEmpty(page.images) ? [index + 1] : [],
  );

/**
 * A textless page with the words `engine` recognises in its images as its
 * text; a page with text, or without images, is returned as is.
 */
const recognizePage = (
  file: PdfFile,
  engine: OcrEngineShape,
  page: PageText,
  index: number,
): Effect.Effect<PageText, DocumentParseError> => {
  if (hasText(page) || Array.isReadonlyArrayEmpty(page.images)) return Effect.succeed(page);
  // one image at a time: OCR engines are heavy, and the order is the reading order
  return Effect.forEach(
    page.images,
    (placed) =>
      Option.match(toOcrImage(file, placed.stream), {
        // an image no engine could take (an indexed colour space, say) adds no text
        onNone: (): Effect.Effect<ReadonlyArray<TextGlyph>> => Effect.succeed([]),
        onSome: (image) =>
          engine.recognize(image).pipe(
            Effect.map((words) => ocrGlyphs(words, placed.matrix, image.width, image.height)),
            Effect.mapError(
              (cause) =>
                new DocumentParseError({
                  format: "pdf",
                  reason: `OCR failed on page ${index + 1}: ${cause.reason}`,
                  cause,
                }),
            ),
          ),
      }),
    { concurrency: 1 },
  ).pipe(
    Effect.map((glyphs) => ({
      ...page,
      glyphs: [...glyphs.flat(), ...page.glyphs],
      // what an image says is read instead of the image
      images: page.images.filter((_, at) => Array.isReadonlyArrayEmpty(glyphs[at] ?? [])),
    })),
  );
};

const isOcrEngine = (value: unknown): value is OcrEngineShape =>
  Predicate.hasProperty(value, "recognize") && Predicate.isFunction(value.recognize);

/** Options for the PDF reader: its limits, the password, the OCR engine, and how the text of a page is read. */
export const PdfReaderOptions = Schema.Struct({
  /** Limits on stream size, total size, filters and repeated work; see `PdfLimits`. */
  limits: setting(PdfLimits),
  /**
   * The password of an encrypted file, its user's or its owner's. Without one
   * only the files that open without a password are read: those marked as not
   * to be printed, copied from or changed.
   */
  password: setting(Schema.RedactedFromValue(Schema.String)),
  /**
   * The deepest nesting (e.g. lists inside lists) the reader accepts before
   * failing with a `"LimitExceeded"` DocumentParseError. Defaults to
   * `DEFAULT_MAX_NESTING_DEPTH` (128).
   */
  maxDepth: limitSetting,
  /**
   * The OCR engine for pages that paint images but have no text layer: each
   * image such a page paints is recognised, in painting order, and the words
   * become the page's text. Pages that have text are never sent. Without
   * one, those pages read as their pictures alone. Either way, the pages left without text
   * are listed in the document's `pagesWithoutText` metadata (1-based page
   * numbers), which is absent when there are none.
   */
  ocr: setting(Schema.declare(isOcrEngine)),
  /**
   * What to do with text that runs in another direction than the rest of its
   * page, such as the labels of an axis or a diagonal watermark: `"read"` it
   * (the default), each run as a paragraph, or `"skip"` it. Vertical writing
   * is always read.
   */
  rotatedText: setting(Schema.Literals(["read", "skip"])),
  /**
   * The order to read the text of an untagged page in: `"content"`, the order
   * the file shows it in (the default), which is right for almost all files,
   * or `"layout"`, down the page and one column after another, for files whose
   * producer jumps about the page.
   */
  readingOrder: setting(ReadingOrder),
  /**
   * What to do with the running headers, footers and page numbers of an
   * untagged file: `"skip"` them (the default), reported as a
   * `pdf.pageFurniture` diagnostic, or `"read"` each as a paragraph. A tagged
   * file says itself what is no content, which is never read.
   */
  pageFurniture: setting(Schema.Literals(["skip", "read"])),
  /**
   * What to do with the text of annotations, which is drawn over the page: the
   * values of form fields, text boxes and stamps. `"read"` it (the default),
   * or `"skip"` it, for the page alone.
   */
  annotations: setting(Schema.Literals(["read", "skip"])),
  /**
   * What to do with the text of layers (optional content) that a viewer
   * doesn't show until they are turned on: `"skip"` it (the default), reported
   * as a `pdf.hiddenLayers` diagnostic, or `"read"` it with the rest.
   */
  hiddenLayers: setting(Schema.Literals(["skip", "read"])),
  /**
   * What to do with the pictures of a page: `"read"` them (the default), each
   * into the document's media bag, or `"skip"` them, which saves their work.
   * Images that belong to the page rather than its text (backgrounds, a logo
   * on every page) are left out either way, reported as a
   * `pdf.pageDecoration` diagnostic, unless `pageFurniture` is `"read"`.
   */
  images: setting(Schema.Literals(["read", "skip"])),
});
export type PdfReaderOptions = typeof PdfReaderOptions.Type;

/** Create a PDF Reader. */
export const makePdfReader = (given: PdfReaderOptions = {}): Reader<PdfFeature> => {
  const options = checked(PdfReaderOptions, given);
  const ocr = optionOf(options.ocr);
  const order = settingOr(options.readingOrder, "content");
  const skipFurniture = settingOr(options.pageFurniture, "skip") === "skip";
  const readsImages = settingOr(options.images, "read") === "read";
  const skipRotated = settingOr(options.rotatedText, "read") === "skip";
  const shown: ShownText = {
    annotations: settingOr(options.annotations, "read") === "read",
    hiddenLayers: settingOr(options.hiddenLayers, "skip") === "read",
  };
  const read = (input: Content): Effect.Effect<Doc<PdfFeature>, DocumentParseError> =>
    Effect.gen(function* () {
      const file = yield* openPdf(
        input,
        settingOr(options.limits, {}),
        settingOr(options.password, Redacted.make("")),
      );
      const extracted = yield* attempt(() => readPages(file, shown));
      yield* logDiagnostics([...unreadableText(extracted), ...hiddenText(extracted)]);
      const pages = Option.isNone(ocr)
        ? extracted
        : yield* Effect.forEach(
            extracted,
            (page, index) => recognizePage(file, ocr.value, page, index),
            {
              concurrency: 1,
            },
          );
      const meta = Array.match(pagesWithoutText(pages), {
        onEmpty: () => readMeta(file),
        onNonEmpty: (missing) => ({ ...readMeta(file), pagesWithoutText: missing }),
      });
      const { pictures, resources, diagnostics } = readsImages
        ? yield* attempt(() => readPictures(file, pages, !skipFurniture))
        : NO_PICTURES;
      const { blocks, furniture } = yield* attempt(() =>
        readBlocks(
          file,
          skipRotated ? pages.map(withoutRotatedText) : pages,
          { order, skipFurniture },
          pictures,
        ),
      );
      yield* logDiagnostics([...leftOut(furniture), ...diagnostics]);
      const doc = trustAs<PdfFeature>(document(blocks, meta, resources));
      return yield* limitNestingDepth(
        "pdf",
        doc,
        settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH),
      );
    });
  return makeReader({ format: "pdf", profile: Pdf, read, readStream: Option.none() });
};

/**
 * A document's blocks: from its structure tree when it is a tagged PDF whose
 * tree owns its text, else inferred from the layout.
 */
export const readBlocks = (
  file: PdfFile,
  pages: ReadonlyArray<PageText>,
  { order, skipFurniture }: { readonly order: ReadingOrder; readonly skipFurniture: boolean },
  pictures: ReadonlyArray<Picture> = [],
): { readonly blocks: Block[]; readonly furniture: ReadonlyArray<string> } =>
  // a tree the reader trips over is no worse than no tree: the layout still reads
  Result.getSuccess(
    attemptRepairable(() =>
      Option.flatMap(
        readStructure(
          file,
          file.pages().map((page) => page.ref),
        ),
        (tree) => {
          const shown = withAnchors(file, { pages: pages.map(withDrawnLines), pictures });
          return structureBlocks(shown.pages, tree, shown.pictures);
        },
      ),
    ),
  ).pipe(
    Option.flatten,
    Option.map((blocks) => ({ blocks, furniture: [] })),
    Option.getOrElse(() => {
      const content = skipFurniture ? withoutFurniture(pages) : { pages, texts: [] };
      const shown = withAnchors(file, {
        pages: content.pages.map(withDrawnLines),
        pictures,
      });
      const outline = Result.getOrElse(
        attemptRepairable(() => readOutline(file)),
        () => [],
      );
      return {
        blocks: layoutBlocks(shown.pages, outline, order, shown.pictures),
        furniture: content.texts,
      };
    }),
  );

/** Run a synchronous step of the reader, turning a throw into a `DocumentParseError`. */
const attempt = <A>(transform: () => A): Effect.Effect<A, DocumentParseError> =>
  Effect.try({
    try: transform,
    catch: (cause) =>
      new DocumentParseError({
        format: "pdf",
        reason: describeCause(cause),
        code: pdfCode(cause),
        position: pdfPosition(cause),
        cause,
      }),
  });

/** A PDF reader, as a service: a program that depends on it can have one provided. */
export class PdfReader extends Context.Service<PdfReader, Reader<PdfFeature>>()(
  "@thomasfosterau/effect-document/PdfReader",
) {
  /** The PDF reader with its default options. */
  static readonly layer = Layer.sync(PdfReader, () => makePdfReader());

  /** A PDF reader with `options`. */
  static readonly layerWith = (options: PdfReaderOptions): Layer.Layer<PdfReader> =>
    Layer.sync(PdfReader, () => makePdfReader(options));

  /** A PDF reader with `options` that reads scanned pages with the {@link OcrEngine} it requires. */
  static readonly layerWithOcr = (
    options: PdfReaderOptions = {},
  ): Layer.Layer<PdfReader, never, OcrEngine> =>
    Layer.effect(
      PdfReader,
      Effect.map(OcrEngine, (ocr) => makePdfReader({ ...options, ocr: Option.some(ocr) })),
    );
}
