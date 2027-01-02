/**
 * What the Pages, Numbers and Keynote readers share: opening the bundle,
 * walking components object by object, and turning an `IworkError` into the
 * reader's `DocumentParseError` without losing where it happened.
 */

import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import {
  type Content,
  contentToBytes,
  logDiagnostic,
  DocumentParseError,
  SourcePosition,
  type ParseErrorCode,
} from "../io/index.ts";
import { appOf, type IworkApp } from "./app.ts";
import type { IworkObject } from "./archive.ts";
import {
  BundleLimits,
  componentPaths,
  decodeComponent,
  type IworkBundle,
  openBundle,
} from "./bundle.ts";
import {
  codecError,
  type IworkError,
  type IworkErrorReason,
  isIworkError,
  withLocation,
} from "./errors.ts";
import { readPackageMetadata } from "./metadata.ts";
import type { Objects } from "./objects.ts";
import { setting, settingOr } from "../io/settings.ts";

/** Options shared by the Pages, Numbers and Keynote readers. */
export const IworkReaderOptions = Schema.Struct({
  /**
   * Skip a component that fails to decode instead of failing the whole read,
   * reporting it as an `iwork.componentSkipped` diagnostic (a warning
   * log record that `convert` collects into its report). Defaults to false.
   */
  lenient: setting(Schema.Boolean),
  /** Zip-bomb limits for opening the bundle (see `BundleLimits`). */
  limits: setting(BundleLimits),
});
export type IworkReaderOptions = typeof IworkReaderOptions.Type;

/** The `DocumentParseError` code of each codec failure; an I/O failure has none. */
const IWORK_CODE = {
  NotZip: "InvalidContainer",
  NotIwork: "WrongFormat",
  LegacyIwork09Unsupported: "Unsupported",
  WrongIworkApp: "WrongFormat",
  Encrypted: "Encrypted",
  LimitExceeded: "LimitExceeded",
  Truncated: "MalformedBinary",
  Malformed: "MalformedBinary",
} as const satisfies Record<Exclude<IworkErrorReason, "Io">, ParseErrorCode>;

const iworkCode = (reason: IworkErrorReason): Option.Option<ParseErrorCode> =>
  reason === "Io" ? Option.none() : Option.some(IWORK_CODE[reason]);

/** Where a codec failure happened, as a `DocumentParseError` position (none when unknown). */
const iworkPosition = (error: IworkError): Option.Option<SourcePosition> =>
  Option.isNone(error.component) && Option.isNone(error.objectId) && Option.isNone(error.offset)
    ? Option.none()
    : Option.some(
        SourcePosition.make({
          component: error.component,
          object: Option.map(error.objectId, String),
          offset: error.offset,
        }),
      );

/**
 * An `IworkError` as the `DocumentParseError` a reader fails with, its cause kept; the
 * message names the component, object and offset.
 */
export const toParseError = (format: string, error: IworkError): DocumentParseError =>
  new DocumentParseError({
    format,
    reason: `Failed to read ${format}: ${error.reason}: ${error.message}`,
    code: iworkCode(error.reason),
    position: iworkPosition(error),
    cause: error,
  });

const APP_NAME: Record<IworkApp, string> = {
  keynote: "Keynote",
  numbers: "Numbers",
  pages: "Pages",
};

/** Fail when the document's root says another app than `format`'s made it. */
const checkApp = (
  format: IworkApp,
  bundle: IworkBundle,
): Result.Result<IworkBundle, IworkError> => {
  const found = appOf(bundle);
  return found.certain && found.app !== format
    ? Result.fail(
        codecError(
          "WrongIworkApp",
          `this is a ${APP_NAME[found.app]} document, not a ${APP_NAME[format]} one`,
        ),
      )
    : Result.succeed(bundle);
};

/** Open the input as a bundle of the app `format` reads. */
export const openInput = (
  format: IworkApp,
  input: Content,
  options: IworkReaderOptions = {},
): Effect.Effect<IworkBundle, DocumentParseError> =>
  Effect.suspend(() =>
    Effect.fromResult(
      Result.mapError(
        Result.flatMap(openBundle(contentToBytes(input), options), (bundle) =>
          checkApp(format, bundle),
        ),
        (error) => toParseError(format, error),
      ),
    ),
  );

/** A range of `fileFormatVersion` major versions, inclusive. */
interface VersionRange {
  readonly min: number;
  readonly max: number;
}

/**
 * The `fileFormatVersion` majors each reader is known to read. Provisional:
 * they are the majors of the documents it has been run on, the vendored fixtures and the corpora
 * (`corpora.json`), and widen as more are. Numbers' version follows the app's
 * (11.0.3 to 26.4.0 across numbers-parser's test files, all read); Keynote's
 * fixture is 3.2.13. Pages has been run on too few documents for a range, so it
 * is not checked.
 */
const KNOWN_FORMAT_VERSIONS = {
  keynote: Option.some({ min: 3, max: 3 }),
  numbers: Option.some({ min: 11, max: 26 }),
  pages: Option.none(),
} satisfies Record<IworkApp, Option.Option<VersionRange>>;

/** The major version of a dotted `fileFormatVersion` (`"11.0.3"` is 11), if it has one. */
const majorOf = (version: string): Option.Option<number> => {
  const major = Number.parseInt(version, 10);
  return Number.isSafeInteger(major) ? Option.some(major) : Option.none();
};

/**
 * Report, as an `iwork.unknownFormatVersion` diagnostic (a `notice`: nothing
 * is lost), a document whose `fileFormatVersion` major is outside the range
 * {@link KNOWN_FORMAT_VERSIONS} gives its format; the read goes on either way,
 * since the message layouts it reads seldom change between versions. Nothing
 * is reported for a format without a range, a package without metadata or a
 * version, or metadata that fails to decode (the reader does not need it, and
 * a reader that does, through the resolver, reports that itself).
 */
export const reportFormatVersion = (format: IworkApp, bundle: IworkBundle): Effect.Effect<void> =>
  Effect.suspend(() => {
    const range: Option.Option<VersionRange> = KNOWN_FORMAT_VERSIONS[format];
    const metadata = readPackageMetadata(bundle);
    if (Option.isNone(range) || Result.isFailure(metadata)) return Effect.void;
    const known = range.value;
    const version = Option.map(
      metadata.success,
      (packageMetadata) => packageMetadata.fileFormatVersion,
    );
    return Option.match(Option.flatMap(version, majorOf), {
      onNone: () => Effect.void,
      onSome: (major) =>
        major >= known.min && major <= known.max
          ? Effect.void
          : logDiagnostic({
              format,
              stage: "read",
              code: "iwork.unknownFormatVersion",
              severity: "notice",
              path: [],
              detail: `fileFormatVersion ${Option.getOrElse(version, () => "")} is outside the versions this reader is known to read (majors ${known.min} to ${known.max}); reading it anyway`,
            }),
    });
  });

/**
 * Decode each named component and `visit` its objects in order, collecting
 * what the visitor returns per component. A failure (in the codec or the
 * visitor) carries the component and object; in lenient mode that component
 * is skipped with a warning and left out of the result.
 */
export const eachComponent = <A>(
  format: string,
  bundle: IworkBundle,
  names: ReadonlyArray<string>,
  options: IworkReaderOptions,
  visit: (obj: IworkObject) => ReadonlyArray<A>,
): Effect.Effect<Array<ComponentItems<A>>, DocumentParseError> =>
  Effect.forEach(
    names,
    (name): Effect.Effect<ReadonlyArray<ComponentItems<A>>, DocumentParseError> => {
      const result = visitComponent(bundle, name, visit);
      if (Result.isSuccess(result)) return Effect.succeed([{ name, items: result.success }]);
      if (settingOr(options.lenient, false))
        return Effect.as(
          logDiagnostic({
            format,
            stage: "read",
            code: "iwork.componentSkipped",
            severity: "dropped-content",
            path: [name],
            detail: `skipping component ${name}, which failed to decode: ${result.failure.message}`,
          }),
          [],
        );
      return Effect.fail(toParseError(format, result.failure));
    },
    { concurrency: 1 },
  ).pipe(Effect.map(Array.flatten));

/** Every object of the bundle with a message of one of `types`, by identifier. */
export const loadObjects = (
  format: string,
  bundle: IworkBundle,
  options: IworkReaderOptions,
  types: ReadonlySet<number>,
): Effect.Effect<Objects, DocumentParseError> =>
  Effect.map(
    eachComponent(
      format,
      bundle,
      componentPaths(bundle, () => true),
      options,
      (obj) => (obj.messages.some((message) => types.has(message.type)) ? [obj] : []),
    ),
    (decoded) =>
      new Map(
        decoded.flatMap(({ items }) => items.map((item) => [item.identifier, item] as const)),
      ),
  );

/** One component's visited items, from {@link eachComponent}. */
export interface ComponentItems<A> {
  readonly name: string;
  readonly items: A[];
}

const visitComponent = <A>(
  bundle: IworkBundle,
  name: string,
  visit: (obj: IworkObject) => ReadonlyArray<A>,
): Result.Result<A[], IworkError> => {
  const decoded = decodeComponent(bundle, name);
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure);
  const items: A[] = [];
  for (const obj of decoded.success) {
    const visited = Result.try({ try: () => visit(obj), catch: (entry) => entry });
    if (Result.isFailure(visited)) {
      // only codec failures are expected here; anything else is a bug (a defect)
      if (!isIworkError(visited.failure)) throw visited.failure;
      return Result.fail(
        withLocation(visited.failure, {
          component: Option.some(name),
          objectId: Option.some(obj.identifier),
        }),
      );
    }
    for (const item of visited.success) items.push(item);
  }
  return Result.succeed(items);
};

/** Run synchronous codec work, its `IworkError` a failure; anything else it throws is a bug (a defect). */
export const attempt = <A>(work: () => A): Result.Result<A, IworkError> => {
  const result = Result.try({ try: work, catch: (entry) => entry });
  if (Result.isSuccess(result)) return Result.succeed(result.success);
  if (!isIworkError(result.failure)) throw result.failure;
  return Result.fail(result.failure);
};
