/** The Jupyter reader: a notebook -> a document with a `Div` for each cell. */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  Attributes,
  type Block,
  CodeBlock,
  DEFAULT_MAX_NESTING_DEPTH,
  Div,
  document,
  type Meta,
  RawBlock,
} from "../schema/index.ts";
import { type Doc, trustAs } from "../profile/index.ts";
import {
  DocumentParseError,
  limitNestingDepth,
  makeReader,
  type ParseErrorCode,
  type Reader,
} from "../io/index.ts";
import { withText } from "../io/decode.ts";
import { MediaBag } from "../io/pictures.ts";
import { checked, limitSetting, setting, settingOr } from "../io/settings.ts";
import { type Issues, logIssues } from "../markdown/notes.ts";
import { DEFAULT_MAX_REPEATED, github, readBlocks } from "../markdown/reader.ts";
import { ANY_FORMAT, ATTACHMENTS, AUTHORS, CELL, rawFormatOf } from "./conventions.ts";
import { isDeeper, MAX_JSON_DEPTH } from "./json.ts";
import {
  type Cell,
  isJsonArray,
  type Json,
  type JsonObject,
  type MimeBundle,
  Notebook,
} from "./model.ts";
import { FORMAT, Notes } from "./notes.ts";
import { fileOf, OutputForms, OutputReader, textOf } from "./outputs.ts";
import { Jupyter, type JupyterFeature } from "./profile.ts";

/** Options for the Jupyter reader. */
export const JupyterReaderOptions = Schema.Struct({
  /**
   * Which forms of an output are read. `"best"`, the default, is the one that
   * any format can show (Markdown, a picture or an equation, and otherwise
   * text), and HTML or LaTeX beside its text. `"all"` is each of them, which a
   * notebook needs to be written as it was, and `"none"` leaves the outputs out.
   */
  outputs: setting(OutputForms),
  /** The deepest nesting read; a deeper document fails with a `"LimitExceeded"` error. Default 128. */
  maxDepth: limitSetting,
  /**
   * How much longer than the notebook the document may be, in UTF-16 code units,
   * for a footnote or a link's definition used many times over. Default 10,000,000.
   */
  maxRepeated: limitSetting,
});
export type JupyterReaderOptions = typeof JupyterReaderOptions.Type;

interface Settings {
  readonly outputs: OutputForms;
  readonly maxDepth: number;
  readonly maxRepeated: number;
}

const failure = (code: ParseErrorCode, reason: string, cause?: unknown): DocumentParseError =>
  new DocumentParseError({ format: FORMAT, code: Option.some(code), reason, cause });

const parseJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const decodeNotebook = Schema.decodeUnknownResult(Notebook);

/** The notebook in `text`, if it is one that the reader takes. */
const notebookIn = (text: string): Result.Result<Notebook, DocumentParseError> =>
  Result.gen(function* () {
    const json = yield* Result.mapError(parseJson(text.replace(/^\uFEFF/, "")), (cause) =>
      failure("MalformedText", "The input is not JSON", cause),
    );
    if (!Predicate.isObject(json) || json["nbformat"] === undefined)
      return yield* Result.fail(
        failure("WrongFormat", "The JSON is not a notebook: it has no `nbformat`"),
      );
    if (json["nbformat"] !== 4)
      return yield* Result.fail(
        failure(
          "Unsupported",
          "Only notebooks of version 4 are read: `jupyter nbconvert --to notebook` makes one of an older one",
        ),
      );
    if (isDeeper(json, MAX_JSON_DEPTH))
      return yield* Result.fail(
        failure("LimitExceeded", `The JSON nests more than ${MAX_JSON_DEPTH} levels deep`),
      );
    return yield* Result.mapError(decodeNotebook(json), (cause) =>
      failure("MalformedText", `The JSON is not a valid notebook: ${cause.message}`, cause),
    );
  });

const textAt = (value: Json, key: string): Option.Option<string> =>
  Predicate.isObject(value)
    ? Option.filter(Option.liftPredicate(value[key], Predicate.isString), (text) => text !== "")
    : Option.none();

/** The language of a notebook's code. */
const languageOf = ({ metadata = {} }: Notebook): Option.Option<string> =>
  Option.orElse(textAt(metadata["language_info"] ?? null, "name"), () =>
    textAt(metadata["kernelspec"] ?? null, "language"),
  );

/** An address as it is written in Markdown, where a name's spaces are `%20`. */
const decoded = (name: string): string =>
  Option.getOrElse(Option.liftThrowable(() => decodeURIComponent(name))(), () => name);

/** Reads the cells of one notebook. */
class NotebookReader {
  readonly media = new MediaBag();
  readonly notes = new Notes();
  readonly markdownIssues: Issues = new Map();
  /** The limit that a cell met, once one does: the cells after it are not read. */
  failure: Option.Option<DocumentParseError> = Option.none();
  private repeated = 0;

  private readonly language: Option.Option<string>;
  private readonly settings: Settings;
  private readonly outputs: OutputReader;

  constructor(language: Option.Option<string>, settings: Settings) {
    this.language = language;
    this.settings = settings;
    this.outputs = new OutputReader({
      forms: settings.outputs,
      media: this.media,
      notes: this.notes,
      markdown: (source) => this.markdown(source, (url) => url),
    });
  }

  cell(cell: Cell): Block {
    const data = cell.metadata ?? {};
    return Match.value(cell.cell_type).pipe(
      Match.withReturnType<Block>(),
      Match.when("markdown", () => this.markdownCell(cell, data)),
      Match.when("code", () =>
        this.div(
          cell,
          Predicate.isNumber(cell.execution_count)
            ? { ...data, execution_count: cell.execution_count }
            : data,
          [
            new CodeBlock({ language: this.language, text: textOf(cell.source) }),
            ...(cell.outputs ?? []).flatMap((output) => this.outputs.output(output)),
          ],
        ),
      ),
      Match.orElse((kind) => {
        if (kind !== "raw") this.notes.add("cellSkipped");
        return this.div({ ...cell, cell_type: "raw" }, data, [this.raw(cell)]);
      }),
    );
  }

  private div(
    { id = "", cell_type }: Cell,
    data: JsonObject,
    content: ReadonlyArray<Block>,
  ): Block {
    return new Div({
      attr: Option.some(
        Attributes.make({
          id: Option.liftPredicate(id, (text) => text !== ""),
          classes: Option.some([CELL, cell_type]),
          data: Option.liftPredicate(data, Predicate.not(Record.isEmptyRecord)),
        }),
      ),
      content,
    });
  }

  private raw({ metadata, source }: Cell): Block {
    const named = [metadata?.["raw_mimetype"], metadata?.["format"]].find(Predicate.isString);
    return new RawBlock({
      format: rawFormatOf(named ?? ANY_FORMAT),
      text: textOf(source),
    });
  }

  private markdownCell(cell: Cell, data: JsonObject): Block {
    const attachments = this.attachments(cell.attachments ?? {});
    const shown = new Set<string>();
    const content = this.markdown(textOf(cell.source), (url) => {
      const name = url.startsWith("attachment:") ? url.slice("attachment:".length) : "";
      const key = attachments[name] === undefined ? decoded(name) : name;
      const address = attachments[key];
      if (address === undefined) return url;
      shown.add(key);
      return address;
    });
    // ones that raw HTML shows, or nothing does
    const others = Object.entries(attachments).filter(([name]) => !shown.has(name));
    return this.div(
      cell,
      Array.isReadonlyArrayNonEmpty(others)
        ? { ...data, [ATTACHMENTS]: Object.fromEntries(others) }
        : data,
      content,
    );
  }

  /** The address in the media bag of each attachment. */
  private attachments(
    bundles: Readonly<Record<string, MimeBundle>>,
  ): Readonly<Record<string, string>> {
    return Record.filterMap(bundles, (bundle, name) => {
      const [file, ...others] = Object.entries(bundle).flatMap(([mediaType, value]) =>
        Option.toArray(fileOf(mediaType, value, name)),
      );
      if (file === undefined || Array.isReadonlyArrayNonEmpty(others))
        this.notes.add("attachmentForms");
      return file === undefined ? Result.failVoid : Result.succeed(this.media.add(file));
    });
  }

  private markdown(source: string, imageUrl: (url: string) => string): ReadonlyArray<Block> {
    if (Option.isSome(this.failure)) return [];
    const { maxDepth, maxRepeated } = this.settings;
    const read = readBlocks(source, {
      format: FORMAT,
      extensions: github,
      html: Option.none(),
      maxLength: Option.none(),
      maxDepth,
      // the cells of a notebook have one limit together
      maxRepeated: Math.max(0, maxRepeated - this.repeated),
      issues: this.markdownIssues,
      imageUrl,
    });
    if (Result.isFailure(read)) {
      this.failure = Option.some(read.failure);
      return [];
    }
    this.repeated += read.success.repeated;
    return read.success.blocks;
  }
}

/** The notebook's metadata, all of it under `jupyter` and its title and authors for other formats to have. */
const metaOf = ({ metadata = {}, nbformat, nbformat_minor = 0 }: Notebook): Meta => {
  const jupyter = { ...metadata, nbformat, nbformat_minor };
  const { authors = [] } = metadata;
  const names = isJsonArray(authors)
    ? authors.flatMap((author) => Option.toArray(textAt(author, "name")))
    : [];
  return Record.getSomes({
    jupyter: Option.some<unknown>(jupyter),
    title: textAt(metadata, "title"),
    author: Option.liftPredicate(names.join(AUTHORS), (text) => text !== ""),
  });
};

const readNotebook = (text: string, settings: Settings) =>
  Effect.gen(function* () {
    const notebook = yield* Effect.fromResult(notebookIn(text));
    const reader = new NotebookReader(languageOf(notebook), settings);
    const blocks = notebook.cells.map((cell) => reader.cell(cell));
    if (Option.isSome(reader.failure)) return yield* reader.failure.value;
    const doc: Doc<JupyterFeature> = trustAs(
      document(blocks, metaOf(notebook), reader.media.resources),
    );
    yield* logIssues(FORMAT, "read", reader.markdownIssues);
    yield* reader.notes.log("read");

    return yield* limitNestingDepth(FORMAT, doc, settings.maxDepth);
  });

/** Create a reader of Jupyter notebooks. */
export const makeJupyterReader = (given: JupyterReaderOptions = {}): Reader<JupyterFeature> => {
  const options = checked(JupyterReaderOptions, given);
  const settings: Settings = {
    outputs: settingOr(options.outputs, "best"),
    maxDepth: settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH),
    maxRepeated: settingOr(options.maxRepeated, DEFAULT_MAX_REPEATED),
  };
  return makeReader({
    format: FORMAT,
    profile: Jupyter,
    readStream: Option.none(),
    read: (content) => withText(FORMAT, content, (text) => readNotebook(text, settings)),
  });
};

/** A reader of Jupyter notebooks, as a service: a program that depends on it can have one provided. */
export class JupyterReader extends Context.Service<JupyterReader, Reader<JupyterFeature>>()(
  "@thomasfosterau/effect-document/JupyterReader",
) {
  /** The Jupyter reader with its default options. */
  static readonly layer = Layer.sync(JupyterReader, () => makeJupyterReader());

  /** A Jupyter reader with `options`. */
  static readonly layerWith = (options: JupyterReaderOptions): Layer.Layer<JupyterReader> =>
    Layer.sync(JupyterReader, () => makeJupyterReader(options));
}
