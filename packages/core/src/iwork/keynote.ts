/**
 * effect-document: keynote (read-only, experimental)
 *
 * Reads text from Apple Keynote (.key) presentations: each `Slide-*.iwa`
 * component becomes a slide, and its `TSWP.StorageArchive` text is extracted
 * into a text-box of paragraphs. Slides follow the show's slide tree,
 * through the object resolver; a package without one keeps its components'
 * numeric order.
 * Styling and exact title/body roles are not yet reconstructed.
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
  makeReaderTag,
  Para,
  type ParseError,
  type Reader,
  Slide,
  SlideShow,
  Str,
  TextBox,
  trustAs,
} from "../index.ts";
import { componentPaths } from "./bundle.ts";
import {
  eachComponent,
  type IworkReaderOptions,
  openInput,
  reportFormatVersion,
  toParseError,
} from "./read.ts";
import { inShowOrder, showOrder } from "./show.ts";
import { sniffKeynote } from "./sniff.ts";

export { sniffKeynote } from "./sniff.ts";
import { TSWP_STORAGE_ARCHIVE } from "./registry.ts";
import { storageParagraphs } from "./text.ts";
import { settingOr } from "../io/settings.ts";

export type { IworkReaderOptions } from "./read.ts";

/** The features the Keynote profile allows, as a list. */
export const keynoteFeatures = [
  "deck.slideShow",
  "shape.textBox",
  "block.para",
  "block.plain",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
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

/** Create a Keynote Reader. A component that fails to decode fails the read unless `lenient`. */
export const makeKeynoteReader = (options: IworkReaderOptions = {}): Reader<KeynoteFeature> => {
  const read = (input: Content): Effect.Effect<Doc<KeynoteFeature>, ParseError> =>
    Effect.gen(function* () {
      const bundle = yield* openInput("keynote", input, options);
      yield* reportFormatVersion("keynote", bundle);
      const natural = componentPaths(bundle, (n) => SLIDE_COMPONENT.test(n));
      const order = yield* Result.match(showOrder(bundle), {
        onSuccess: (ids) => Effect.succeed(ids),
        onFailure: (e) =>
          settingOr(options.lenient, false)
            ? Effect.as(
                Effect.logWarning(`keynote: reading slides in component order: ${e.message}`),
                Option.none<ReadonlyArray<bigint>>(),
              )
            : Effect.fail(toParseError("keynote", e)),
      });
      const paths = Option.match(order, {
        onNone: () => natural,
        onSome: (ids) => inShowOrder(natural, ids),
      });
      const decoded = yield* eachComponent("keynote", bundle, paths, options, (obj) =>
        obj.messages.flatMap((msg) =>
          TSWP_STORAGE_ARCHIVE.has(msg.type) ? storageBlocks(msg.payload) : [],
        ),
      );
      const slides = decoded.map(
        ({ items }) =>
          new Slide({
            shapes: Arr.isReadonlyArrayNonEmpty(items) ? [new TextBox({ content: items })] : [],
          }),
      );
      if (Arr.isReadonlyArrayEmpty(slides)) slides.push(new Slide({ shapes: [] }));
      return trustAs<KeynoteFeature>(document([new SlideShow({ slides })]));
    });
  return { format: "keynote", profile: Keynote, read, readStream: Option.none() };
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

/** The Context tag for the Keynote reader, so a program can depend on a Keynote reader and have one provided. */
export const KeynoteReaderTag = makeReaderTag<KeynoteFeature>("keynote");
/** A Layer providing the default Keynote reader for {@link KeynoteReaderTag}. */
export const KeynoteReaderLive = Layer.succeed(KeynoteReaderTag, makeKeynoteReader());
