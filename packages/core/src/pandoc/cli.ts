/**
 * effect-document: the `pandoc` program
 *
 * A reader and a writer for every format the `pandoc` program knows, and
 * Pandoc's JSON filters. An entry of its own, as it starts processes.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import {
  bytes,
  type Content,
  contentToBytes,
  DocumentParseError,
  DocumentWriteError,
  type Format,
  logDiagnostics,
  makeReader,
  makeWriter,
  type ParseErrorCode,
  text,
} from "../io/index.ts";
import { checked, setting, settingOr } from "../io/settings.ts";
import { type Diagnostic, type Doc } from "../profile/index.ts";
import { optionField } from "../schema/attributes.ts";
import { Pandoc, type PandocFeature } from "./profile.ts";
import { makePandocReader } from "./reader.ts";
import { makePandocWriter } from "./writer.ts";

const errorText = (cause: unknown): string =>
  Predicate.isError(cause) ? cause.message : String(cause);

/** A program (`pandoc`, or a filter) that could not be started or that failed. */
export class PandocProcessError extends Schema.TaggedError<
  PandocProcessError,
  { readonly brand: unique symbol }
>()("PandocProcessError", {
  /** The program that was run. */
  program: Schema.String,
  /** What it exited with; none when it did not start or its output could not be read, which `cause` explains. */
  exitCode: optionField(Schema.Int),
  /** What it wrote to its standard error. */
  stderr: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {
  override get message(): string {
    return Option.match(this.exitCode, {
      onNone: () => `could not run ${this.program}: ${errorText(this.cause)}`,
      onSome: (code) => `${this.program} failed with exit code ${code}: ${this.stderr.trim()}`,
    });
  }
}

/**
 * The name of a format as `pandoc` takes it, with any extensions: `rst`,
 * `markdown-smart`, `html+raw_tex`. The path of a Lua reader or writer is not
 * one, as a name may come from a user and Lua is a program.
 */
export const PandocFormatName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]*(?:[+-][a-z][a-z0-9_]*)*$/, {
    expected: "the name of a Pandoc format, such as rst or markdown-smart",
  }),
);
/** The name of a format as `pandoc` takes it, as a type. */
export type PandocFormatName = typeof PandocFormatName.Type;

/** Options for {@link pandocFormat}. */
export const PandocFormatOptions = Schema.Struct({
  /** The program to run: a name to look up, or a path. Defaults to `pandoc`. */
  program: setting(Schema.String),
  /**
   * Whether `pandoc` runs with `--sandbox`, in which a document can't make it
   * read other files or the network (an RST `include`, an image's address).
   * Turn it off only for documents you trust. Some builds of `pandoc` can't
   * write DOCX, PPTX or EPUB in the sandbox. Defaults to `true`.
   */
  sandbox: setting(Schema.Boolean),
  /** Whether a whole document is written, with its metadata (`--standalone`), or a fragment. Defaults to `true`. */
  standalone: setting(Schema.Boolean),
  /** More arguments for reading, such as `--lua-filter=…`. They are not checked. */
  readArguments: setting(Schema.Array(Schema.String)),
  /** More arguments for writing, such as `--reference-doc=…`. They are not checked. */
  writeArguments: setting(Schema.Array(Schema.String)),
});
/** Options for {@link pandocFormat}, as a type. */
export type PandocFormatOptions = typeof PandocFormatOptions.Type;

type Spawner = ChildProcessSpawner.ChildProcessSpawner["Service"];

interface Output {
  readonly stdout: Uint8Array;
  readonly stderr: string;
}

/** Run a program over `input`. The process ends with the effect, so a timeout or an interruption stops it. */
const run = Effect.fn("effect-document/runPandocProcess")(function* (
  spawner: Spawner,
  program: string,
  args: ReadonlyArray<string>,
  input: Uint8Array,
): Effect.fn.Return<Output, PandocProcessError> {
  const [stdout, stderr, exitCode] = yield* spawner
    .spawn(ChildProcess.make(program, args, { stdin: Stream.make(input) }))
    .pipe(
      Effect.flatMap((handle) =>
        Effect.all(
          [
            Stream.runCollect(handle.stdout),
            Stream.mkString(Stream.decodeText(handle.stderr)),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        ),
      ),
      Effect.scoped,
      Effect.mapError((cause) => new PandocProcessError({ program, stderr: "", cause })),
    );
  if (exitCode !== 0)
    return yield* new PandocProcessError({ program, exitCode: Option.some(exitCode), stderr });

  return { stdout: joined(stdout), stderr };
});

const joined = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(Array.reduce(chunks, 0, (size, chunk) => size + chunk.byteLength));
  Array.reduce(chunks, 0, (at, chunk) => {
    out.set(chunk, at);
    return at + chunk.byteLength;
  });
  return out;
};

/** The start of a message of `pandoc --verbose`, whose next lines are indented. */
const MESSAGE = /^\[(WARNING|INFO)\] (.*(?:\n[ \t].*)*)/gm;

/** The messages that say content was left out; the other `INFO` ones only say what was done. */
const LEFT_OUT = /^(?:Skipped|Not rendering|Docx parser)/;

/** What `pandoc` said of the document, as diagnostics. Its missing translations are the sandbox's doing. */
const messages = (
  format: string,
  stage: Diagnostic["stage"],
  stderr: string,
): ReadonlyArray<Diagnostic> =>
  Array.fromIterable(stderr.matchAll(MESSAGE)).flatMap(
    ([, level, message = ""]): ReadonlyArray<Diagnostic> => {
      const isLeftOut = LEFT_OUT.test(message);
      if (!isLeftOut && (level === "INFO" || /translation/.test(message))) return [];
      return [
        {
          format,
          stage,
          code: isLeftOut ? "pandoc.skipped" : "pandoc.warning",
          severity: isLeftOut ? "dropped-content" : "converted",
          path: [],
          detail: message.replace(/\s+/g, " "),
        },
      ];
    },
  );

/** What kind of parse failure an exit code of `pandoc` is, where it says. */
const PARSE_ERRORS: ReadonlyMap<number, ParseErrorCode> = new Map([
  [21, "Unsupported"],
  [23, "Unsupported"],
  [64, "MalformedText"],
  [92, "MalformedText"],
  [94, "MalformedText"],
]);

/** The formats `pandoc` writes as a file that is not text. */
const BINARY = /^(?:docx|odt|pptx|epub[23]?|chunkedhtml)(?![a-z0-9_])/;

/**
 * A format read and written by the `pandoc` program, for use with `convert`:
 * any that `pandoc --list-input-formats` or `--list-output-formats` names. It
 * needs `pandoc` installed (version 2.15 or later for the sandbox), and the
 * platform's process spawner, such as `NodeServices.layer`. Throws a
 * `SchemaError` for what is not a {@link PandocFormatName}.
 *
 * What `pandoc` leaves out or warns of is a diagnostic, `pandoc.skipped` or
 * `pandoc.warning`. A failure's `cause` is a {@link PandocProcessError}.
 *
 * @example
 * ```ts
 * import * as NodeServices from "@effect/platform-node/NodeServices"
 * import * as Effect from "effect/Effect"
 * import { Io } from "@thomasfosterau/effect-document"
 * import * as Docx from "@thomasfosterau/effect-document/Docx"
 * import { pandocFormat } from "@thomasfosterau/effect-document/PandocCli"
 *
 * const program = Effect.gen(function* () {
 *   const rst = yield* pandocFormat("rst")
 *   return yield* Io.convert({ from: rst, to: Docx.format, input: Io.text("*hi*") })
 * })
 * Effect.runPromise(Effect.provide(program, NodeServices.layer))
 * ```
 */
export const pandocFormat = Effect.fn("effect-document/pandocFormat")(function* (
  name: PandocFormatName,
  given: PandocFormatOptions = {},
): Effect.fn.Return<Format<PandocFeature>, never, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const formatName = checked(PandocFormatName, name);
  const options = checked(PandocFormatOptions, given);
  const program = settingOr(options.program, "pandoc");
  const id = `pandoc:${formatName}`;
  const json = { reader: makePandocReader(), writer: makePandocWriter() };
  const shared = ["--verbose", ...(settingOr(options.sandbox, true) ? ["--sandbox"] : [])];
  const readArgs = [
    `--from=${formatName}`,
    "--to=json",
    ...shared,
    ...settingOr(options.readArguments, []),
  ];
  const writeArgs = [
    "--from=json",
    `--to=${formatName}`,
    "--output=-",
    ...(settingOr(options.standalone, true) ? ["--standalone"] : []),
    ...shared,
    ...settingOr(options.writeArguments, []),
  ];

  const read = Effect.fnUntraced(function* (
    content: Content,
  ): Effect.fn.Return<Doc<PandocFeature>, DocumentParseError> {
    const { stdout, stderr } = yield* run(spawner, program, readArgs, contentToBytes(content)).pipe(
      Effect.mapError(
        (cause) =>
          new DocumentParseError({
            format: id,
            reason: cause.message,
            code: Option.flatMap(cause.exitCode, (code) =>
              Option.fromUndefinedOr(PARSE_ERRORS.get(code)),
            ),
            cause,
          }),
      ),
    );
    yield* logDiagnostics(messages(id, "read", stderr));
    return yield* json.reader.read(bytes(stdout));
  });

  const write = Effect.fnUntraced(function* (
    doc: Doc<PandocFeature>,
  ): Effect.fn.Return<Content, DocumentWriteError> {
    const input = contentToBytes(yield* json.writer.write(doc));
    const { stdout, stderr } = yield* run(spawner, program, writeArgs, input).pipe(
      Effect.mapError(
        (cause) => new DocumentWriteError({ format: id, reason: cause.message, cause }),
      ),
    );
    yield* logDiagnostics(messages(id, "write", stderr));

    return BINARY.test(formatName) ? bytes(stdout) : text(new TextDecoder().decode(stdout));
  });

  return {
    id,
    sniff: Option.none(),
    extensions: [],
    mimeTypes: [],
    readProfile: Pandoc,
    writeProfile: Pandoc,
    reader: Option.some(
      makeReader({ format: id, profile: Pandoc, readStream: Option.none(), read }),
    ),
    writer: Option.some(makeWriter(id, Pandoc, write)),
  };
});

/** A Pandoc JSON filter: a program, and the format it is told the document is for. */
export const PandocFilter = Schema.Struct({
  /** The program to run: a name to look up, or a path. A script needs its interpreter: `python3`. */
  program: Schema.String,
  /** Its arguments, such as the script's path. */
  args: setting(Schema.Array(Schema.String)),
  /** The name of the format the result is for, its last argument, as `pandoc` passes it. Defaults to `json`. */
  target: setting(Schema.String),
});
/** A Pandoc JSON filter, as a type. */
export type PandocFilter = typeof PandocFilter.Type;

/**
 * Run a Pandoc JSON filter over a document: a program that reads Pandoc's
 * JSON and writes it back changed, as `pandoc --filter` runs it. `pandoc`
 * itself is not needed. The filter runs with all the rights of this process.
 *
 * @example
 * ```ts
 * import { runPandocFilter } from "@thomasfosterau/effect-document/PandocCli"
 * import { str, document, para } from "@thomasfosterau/effect-document/Document"
 * import { narrow } from "@thomasfosterau/effect-document/Profile"
 * import { Pandoc } from "@thomasfosterau/effect-document/Pandoc"
 * import * as Option from "effect/Option"
 *
 * const { document: doc } = narrow(document([para([str("hi")])]), Pandoc)
 * const shouted = runPandocFilter(doc, {
 *   program: "python3",
 *   args: Option.some(["shout.py"]),
 * })
 * ```
 */
export const runPandocFilter = Effect.fn("effect-document/runPandocFilter")(function* (
  doc: Doc<PandocFeature>,
  given: PandocFilter,
): Effect.fn.Return<
  Doc<PandocFeature>,
  PandocProcessError | DocumentParseError | DocumentWriteError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const filter = checked(PandocFilter, given);
  const args = [...settingOr(filter.args, []), settingOr(filter.target, "json")];
  const input = contentToBytes(yield* makePandocWriter().write(doc));
  const { stdout } = yield* run(spawner, filter.program, args, input);
  return yield* makePandocReader().read(bytes(stdout));
});
