/**
 * Format detection for import: which of the formats a caller passes
 * best explains some content, ranked, with a reason a UI can show. Each
 * format brings its own sniffer (`Format.sniff`); the core imports none, so
 * a caller pays only for the formats it passes, as with `convert`.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import { type Content, contentToBytes } from "./content.ts";
import { optionOf, settingOr } from "./settings.ts";

/** What a sniffer concluded: how sure it is (0 to 1), and why, in a few words a UI can show. */
export interface Sniff {
  /** How sure the sniffer is that the content is its format, from 0 (not at all) to 1 (certain). */
  readonly confidence: number;
  /** A short human-readable reason, such as `ZIP with xl/workbook.xml (spreadsheetml main)`. */
  readonly evidence: string;
}

/**
 * A format's recogniser: `Option.some` with its confidence when the
 * content looks like the format, `Option.none` when it doesn't. It looks at
 * the content only (a file name can lie), stays within the format reader's
 * resource limits, and never throws: anything it can't decode is not its
 * format.
 */
export type Sniffer = (content: Content) => Option.Option<Sniff>;

/** What a caller knows about the content besides its bytes: tie-breakers only, never the main signal. */
export interface DetectHints {
  /** The file name, whose extension breaks ties between equally sure sniffers. */
  readonly fileName?: Option.Option<string>;
  /** The declared MIME type, which breaks ties as the extension does. */
  readonly mimeType?: Option.Option<string>;
}

/** The formats {@link detect} chooses among: anything with an `id`, its extensions and MIME types and, to be a candidate, a `sniff`. */
export interface Detectable {
  readonly id: string;
  readonly sniff: Option.Option<Sniffer>;
  readonly extensions: ReadonlyArray<string>;
  readonly mimeTypes: ReadonlyArray<string>;
}

/** One format {@link detect} thinks the content may be. */
export interface Candidate<F extends Detectable> {
  /** The format, as the caller passed it, ready for `convert` or its reader. */
  readonly format: F;
  /** The sniffer's confidence, nudged by at most {@link HINT_WEIGHT} per matching hint. */
  readonly confidence: number;
  /** Why: the sniffer's reason, plus any hint that matched. */
  readonly evidence: string;
}

/** Options for {@link detect}: the formats to choose among, and the hints. */
export interface DetectOptions<F extends Detectable> {
  readonly formats: ReadonlyArray<F>;
  readonly hints?: Option.Option<DetectHints>;
}

/**
 * How much a matching extension or MIME type adds to a candidate's
 * confidence: enough to order two equally sure sniffers, never enough to
 * outrank a surer one, so a `.csv` that is really XLSX is detected as XLSX.
 */
export const HINT_WEIGHT = 0.001;

/** The lower-cased extension of a file name, without the dot, if it has one. */
const extensionOf = (fileName: string): Option.Option<string> => {
  const dot = fileName.lastIndexOf(".");
  return dot <= 0 || dot === fileName.length - 1
    ? Option.none()
    : Option.some(fileName.slice(dot + 1).toLowerCase());
};

/**
 * A sniffer's verdict, a throwing sniffer counting as `none`: detection never
 * fails. A throw is a bug in the sniffer, so it is logged.
 */
const runSniffer = (
  id: string,
  sniff: Sniffer,
  content: Content,
): Effect.Effect<Option.Option<Sniff>> =>
  Effect.sync(() => sniff(content)).pipe(
    Effect.tapDefect((defect) =>
      Effect.logWarning("a format's sniffer threw", defect).pipe(
        Effect.annotateLogs({ format: id }),
      ),
    ),
    Effect.catchDefect(() => Effect.succeed(Option.none<Sniff>())),
    Effect.map(Option.filter((state) => Number.isFinite(state.confidence) && state.confidence > 0)),
  );

const byConfidence = Order.mapInput(
  Order.flip(Order.Number),
  (current: { readonly confidence: number }) => current.confidence,
);

/**
 * The formats `content` may be, most likely first. Each format's
 * sniffer judges the content alone; a matching file extension or MIME type
 * in `hints` only breaks ties ({@link HINT_WEIGHT}). Formats without a
 * sniffer, or whose sniffer says no, are left out, so the result may be
 * empty. It never fails: a sniffer that throws counts as a no.
 *
 * ```ts
 * const [best] = yield* detect(bytes(data), {
 *   formats: [Csv.format, Xlsx.format, Docx.format, Pdf.format],
 *   hints: Option.some({ fileName: Option.some("report.xlsx") }),
 * });
 * ```
 */
export const detect = <F extends Detectable>(
  content: Content,
  options: DetectOptions<F>,
): Effect.Effect<ReadonlyArray<Candidate<F>>> => {
  // sniffers see the same bytes: text content is encoded once
  const input: Content = Predicate.isTagged(content, "Text")
    ? content
    : { _tag: "Bytes", bytes: contentToBytes(content) };
  const hints = settingOr<DetectHints>(options.hints, {});
  const ext = Option.flatMap(optionOf(hints.fileName), extensionOf);
  const mime = Option.map(optionOf(hints.mimeType), (message) => message.toLowerCase());
  const candidate = (format: F, sniff: Sniff): Candidate<F> => {
    const notes = Array.getSomes([
      Option.map(
        Option.filter(ext, (entry) => format.extensions.includes(entry)),
        (entry) => `extension .${entry}`,
      ),
      Option.map(
        Option.filter(mime, (message) => format.mimeTypes.includes(message)),
        (message) => `MIME type ${message}`,
      ),
    ]);
    return {
      format,
      confidence: Math.min(1, sniff.confidence + HINT_WEIGHT * notes.length),
      evidence: Array.isReadonlyArrayEmpty(notes)
        ? sniff.evidence
        : `${sniff.evidence}; ${notes.join(", ")}`,
    };
  };
  return Effect.forEach(
    options.formats,
    (format) =>
      Option.match(format.sniff, {
        onNone: () => Effect.succeed(Option.none<Candidate<F>>()),
        onSome: (sniff) =>
          Effect.map(
            runSniffer(format.id, sniff, input),
            Option.map((state) => candidate(format, state)),
          ),
      }),
    { concurrency: 1 },
  ).pipe(Effect.map((verdicts) => Array.sort(Array.getSomes(verdicts), byConfidence)));
};
