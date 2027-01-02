/**
 * effect-document: keynote (read-only, experimental)
 *
 * Reads the slides of Apple Keynote (.key) presentations in the show's order:
 * titles, text, tables, images and presenter notes. A package without slide
 * objects (a partial one) is read as the text of its slide components.
 */

import * as Context from "effect/Context";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { type Block, document, Para, Slide, SlideShow, Str, TextBox } from "../schema/index.ts";
import {
  defineProfile,
  type Diagnostic,
  type Doc,
  type FeaturesOf,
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
import { componentPaths, decodeComponent, type IworkBundle } from "./bundle.ts";
import { type IworkError, withLocation } from "./errors.ts";
import { readImages, reportMalformed, tolerantly } from "./placed.ts";
import {
  attempt,
  eachComponent,
  IworkReaderOptions,
  loadObjects,
  openInput,
  reportFormatVersion,
  toParseError,
} from "./read.ts";
import { inShowOrder, NO_SHOW, readShow, slideIdOf } from "./show.ts";
import { isSlide, makeSlideReader, slideImages, SLIDE_TYPES } from "./slides.ts";
import { sniffKeynote } from "./sniff.ts";

export { sniffKeynote } from "./sniff.ts";
import { TSWP_STORAGE_ARCHIVE } from "./registry.ts";
import { makeTableReader, noLosses, reportTableLosses, TABLE_TYPES } from "./tables.ts";
import { storageParagraphs } from "./text.ts";
import { checked, settingOr } from "../io/settings.ts";

export { IworkReaderOptions } from "./read.ts";

/** The features the Keynote profile allows, as a list. */
export const keynoteFeatures = [
  "deck.slideShow",
  "deck.notes",
  // a slide the show skips
  "deck.hidden",
  // the name of the template slide
  "deck.layout",
  "shape.textBox",
  "shape.placeholder",
  "shape.table",
  "shape.picture",
  "shape.geometry",
  // its width and height
  "attr.keyValue.picture",
  "doc.resources",
  "block.para",
  "block.plain",
  "block.header",
  "block.bulletList",
  "block.orderedList",
  // placed in text
  "block.table",
  "inline.image",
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
] as const;

/** The Keynote (read) profile. */
export const Keynote = defineProfile("keynote", keynoteFeatures);
/** The features the Keynote profile allows, as a type: the phantom of its documents. */
export type KeynoteFeature = FeaturesOf<typeof Keynote>;

/** `Index/Slide-NNNN.iwa`, or a suffixed `Slide-NNNN-2.iwa` (a separate component). */
const SLIDE_COMPONENT = /\/Slide-\d+(?:-\d+)?\.iwa$/;

/** A storage's paragraphs, one `Para` each. */
const storageBlocks = (payload: Uint8Array): Block[] =>
  storageParagraphs(payload).map((line) => new Para({ content: [new Str({ text: line })] }));

/** The message types the reader keeps. */
const WANTED: ReadonlySet<number> = new Set([...SLIDE_TYPES, ...BODY_TYPES, ...TABLE_TYPES]);

/** A slide for each slide component, of its text, for a package without slide objects. */
const componentSlides = (
  bundle: IworkBundle,
  paths: ReadonlyArray<string>,
  options: IworkReaderOptions,
): Effect.Effect<ReadonlyArray<Slide>, DocumentParseError> =>
  Effect.map(
    eachComponent(
      "keynote",
      bundle,
      // loading the objects has reported those that can't be decoded
      paths.filter((path) => Result.isSuccess(decodeComponent(bundle, path))),
      options,
      (obj) =>
        obj.messages.flatMap((msg) =>
          TSWP_STORAGE_ARCHIVE.has(msg.type) ? storageBlocks(msg.payload) : [],
        ),
    ),
    (decoded) => {
      const slides = decoded.map(
        ({ items }) =>
          new Slide({
            shapes: Array.isReadonlyArrayNonEmpty(items) ? [new TextBox({ content: items })] : [],
          }),
      );
      return Array.isReadonlyArrayNonEmpty(slides) ? slides : [new Slide({ shapes: [] })];
    },
  );

const report = (
  code: string,
  detail: string,
  severity: Diagnostic["severity"] = "dropped-content",
): Effect.Effect<void> =>
  logDiagnostic({
    format: "keynote",
    stage: "read",
    code,
    severity,
    path: [],
    detail,
  });

/** Create a Keynote Reader. A component that fails to decode fails the read unless `lenient`. */
export const makeKeynoteReader = (given: IworkReaderOptions = {}): Reader<KeynoteFeature> => {
  const options = checked(IworkReaderOptions, given);
  const read = (input: Content): Effect.Effect<Doc<KeynoteFeature>, DocumentParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("keynote", input, options);
      yield* reportFormatVersion("keynote", bundle);
      const natural = componentPaths(bundle, (name) => SLIDE_COMPONENT.test(name));
      const show = yield* Result.match(readShow(bundle), {
        onSuccess: (found) => Effect.succeed(found),
        onFailure: (error) =>
          settingOr(options.lenient, false)
            ? Effect.as(
                Effect.logWarning(`keynote: reading slides in component order: ${error.message}`),
                NO_SHOW,
              )
            : Effect.fail(toParseError("keynote", error)),
      });
      const paths = inShowOrder(natural, show.slides);
      const objects = yield* loadObjects("keynote", bundle, options, WANTED);
      // the show's slides, then those it doesn't list
      const listed = Array.dedupe([
        ...show.slides,
        ...paths.flatMap((path) => Option.toArray(slideIdOf(path))),
      ]).filter((id) => isSlide(objects, id));
      if (Array.isReadonlyArrayEmpty(listed)) {
        const slides = yield* componentSlides(bundle, paths, options);
        return trustAs<KeynoteFeature>(document([new SlideShow({ size: show.size, slides })]));
      }
      const lenient = settingOr(options.lenient, false);
      const images = yield* readImages(
        "keynote",
        bundle,
        () => new Set([...placedImages(objects), ...slideImages(objects, listed)]),
        lenient,
      );
      const losses = noLosses();
      const malformed: IworkError[] = [];
      const readTable = tolerantly(makeTableReader(objects, losses, true), lenient, malformed);
      const body = makeBodyReader({ objects, images, readTable });
      const reader = makeSlideReader(objects, body);
      const slides = yield* Effect.forEach(
        listed,
        (id) => {
          const slide = attempt(() => reader.slide(id, show.hidden.has(id)));
          if (Result.isSuccess(slide)) return Effect.succeed([slide.success]);
          const failure = withLocation(slide.failure, { objectId: Option.some(id) });
          return lenient
            ? Effect.as(
                report(
                  "keynote.slideMalformed",
                  `leaving out a slide, which failed to decode: ${failure.message}`,
                ),
                [],
              )
            : Effect.fail(toParseError("keynote", failure));
        },
        { concurrency: 1 },
      );
      yield* reportTableLosses("keynote", losses);
      yield* reportMalformed("keynote", malformed);
      const skipped = reader.skipped() + body.skipped();
      if (skipped > 0)
        yield* report(
          "keynote.objectsSkipped",
          `${skipped} object(s) on slides (charts, movies, lines, shapes without text, missing images) are not read`,
        );
      const turned = reader.turned();
      if (turned > 0)
        yield* report(
          "keynote.rotationSkipped",
          `${turned} object(s) on slides are turned, or in a group that is, and are read upright`,
          "dropped-formatting",
        );

      return trustAs<KeynoteFeature>(
        document(
          [new SlideShow({ size: show.size, slides: Array.flatten(slides) })],
          {},
          body.resources(),
        ),
      );
    });
  return makeReader({ format: "keynote", profile: Keynote, read, readStream: Option.none() });
};

/** The Keynote profile (alias of {@link Keynote}). */
export const profile = Keynote;

/** The Keynote format bundle (read-only) for use with `convert`. */
export const format: Format<KeynoteFeature> = {
  id: "keynote",
  sniff: Option.some(sniffKeynote),
  extensions: ["key"],
  mimeTypes: ["application/vnd.apple.keynote"],
  readProfile: Keynote,
  writeProfile: Keynote,
  reader: Option.some(makeKeynoteReader()),
  writer: Option.none(),
};

/** A Keynote reader, as a service: a program that depends on it can have one provided. */
export class KeynoteReader extends Context.Service<KeynoteReader, Reader<KeynoteFeature>>()(
  "@thomasfosterau/effect-document/KeynoteReader",
) {
  /** The Keynote reader with its default options. */
  static readonly layer = Layer.sync(KeynoteReader, () => makeKeynoteReader());

  /** A Keynote reader with `options`. */
  static readonly layerWith = (options: IworkReaderOptions): Layer.Layer<KeynoteReader> =>
    Layer.sync(KeynoteReader, () => makeKeynoteReader(options));
}
