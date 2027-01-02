/** The Jupyter writer: a document -> a notebook, with a cell for each `Div` of one and for what is between them. */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type Block,
  blocksToText,
  type Div,
  type Document,
  document,
  type Meta,
  type Resource,
  resourceIdOf,
  type Resources,
} from "../schema/index.ts";
import { type Diagnostic, type LossEntry, lossReport, narrow } from "../profile/index.ts";
import { DocumentWriteError, logDiagnostics, makeWriter, text, type Writer } from "../io/index.ts";
import { type PictureContent, pictureContent } from "../io/pictures.ts";
import { type Issues, logIssues } from "../markdown/notes.ts";
import { BlockWriter } from "../markdown/writer.ts";
import {
  ANY_FORMAT,
  ATTACHMENTS,
  AUTHORS,
  cellKind,
  dataOf,
  mediaTypeOf,
  outputKind,
} from "./conventions.ts";
import { isDeeper, MAX_JSON_DEPTH, writeJson } from "./json.ts";
import { type Json, JsonObject } from "./model.ts";
import { FORMAT, Notes } from "./notes.ts";
import { dataOfFile, linesOf, OutputWriter } from "./outputWriter.ts";
import { CellMarkdown, Jupyter, type JupyterFeature } from "./profile.ts";

/** The version whose cells have ids. */
const WITH_IDS = 5;

/** A cell before it has its id. */
interface CellJson {
  readonly id: Option.Option<string>;
  readonly members: JsonObject;
}

const idOf = ({ attr }: Div): Option.Option<string> => Option.flatMap(attr, ({ id }) => id);

const isCellId = (id: string): boolean => /^[\w-]{1,64}$/.test(id);

/** Whether a block outside a cell is raw text that Markdown has no place for. */
const isOwnCell = (block: Block): boolean =>
  Predicate.isTagged(block, "RawBlock") &&
  !CellMarkdown.fieldValues.some(
    ({ feature, oneOf }) => feature === "block.rawBlock" && oneOf.includes(block.format),
  );

/** Writes the cells of one notebook. */
class NotebookWriter {
  readonly notes = new Notes();
  readonly markdownIssues: Issues = new Map();
  /** What Markdown has no place for. */
  readonly losses: Array<LossEntry> = [];

  private readonly resources: Resources;
  private readonly language: Option.Option<string>;
  private readonly outputs: OutputWriter;

  constructor(resources: Resources, language: Option.Option<string>) {
    this.resources = resources;
    this.language = language;
    this.outputs = new OutputWriter({
      picture: (url) => this.picture(url),
      markdown: (blocks) => this.markdown(blocks, (url) => url),
    });
  }

  cells(blocks: ReadonlyArray<Block>): ReadonlyArray<CellJson> {
    const cells: Array<CellJson> = [];
    let between: Array<Block> = [];
    const end = (): void => {
      if (Array.isArrayNonEmpty(between)) cells.push(this.markdownCell(between, Option.none(), {}));
      between = [];
    };
    for (const block of blocks) {
      const kind = cellKind(block);
      if (Option.isSome(kind) && Predicate.isTagged(block, "Div")) {
        end();
        cells.push(...this.cell(block, kind.value));
      } else if (isOwnCell(block)) {
        end();
        cells.push(this.rawCell([block], Option.none(), {}));
      } else between.push(block);
    }
    end();
    return cells;
  }

  private cell(div: Div, kind: string): ReadonlyArray<CellJson> {
    return Match.value(kind).pipe(
      Match.withReturnType<ReadonlyArray<CellJson>>(),
      Match.when("code", () => this.codeCell(div)),
      Match.when("raw", () => [this.rawCell(div.content, idOf(div), dataOf(div))]),
      Match.orElse(() => [this.markdownCell(div.content, idOf(div), dataOf(div))]),
    );
  }

  private codeCell(div: Div): ReadonlyArray<CellJson> {
    const { execution_count = null, ...metadata } = dataOf(div);
    const [first] = div.content;
    const source =
      first !== undefined && Predicate.isTagged(first, "CodeBlock") ? first : undefined;
    if (
      source !== undefined &&
      Option.isSome(source.language) &&
      !Option.contains(this.language, source.language.value)
    )
      this.notes.add("cellLanguage");
    const outputs: Array<JsonObject> = [];
    const others: Array<Block> = [];
    for (const block of div.content.slice(source === undefined ? 0 : 1)) {
      const kind = outputKind(block);
      if (Option.isSome(kind) && Predicate.isTagged(block, "Div"))
        outputs.push(this.outputs.output(block, kind.value));
      else others.push(block);
    }
    if (Array.isArrayNonEmpty(others)) this.notes.add("codeCellContent");
    return [
      {
        id: idOf(div),
        members: {
          cell_type: "code",
          execution_count,
          metadata,
          source: linesOf(source?.text ?? ""),
          outputs,
        },
      },
      ...this.cells(others),
    ];
  }

  private rawCell(
    blocks: ReadonlyArray<Block>,
    id: Option.Option<string>,
    data: JsonObject,
  ): CellJson {
    const [first] = blocks;
    const format =
      first !== undefined && Predicate.isTagged(first, "RawBlock") ? first.format : ANY_FORMAT;
    const isNamed = format === ANY_FORMAT || "raw_mimetype" in data || "format" in data;
    const name = Option.match(mediaTypeOf(format), {
      onNone: () => ({ format }),
      onSome: (mediaType) => ({ raw_mimetype: mediaType }),
    });
    return {
      id,
      members: {
        cell_type: "raw",
        metadata: isNamed ? data : { ...data, ...name },
        source: linesOf(
          blocks
            .map((block) =>
              Predicate.isTagged(block, "RawBlock") ? block.text : blocksToText([block]),
            )
            .join("\n"),
        ),
      },
    };
  }

  private markdownCell(
    blocks: ReadonlyArray<Block>,
    id: Option.Option<string>,
    { [ATTACHMENTS]: others, ...metadata }: JsonObject,
  ): CellJson {
    const files = new Map<string, Resource>();
    for (const [name, url] of Object.entries(Predicate.isObject(others) ? others : {})) {
      const found = Predicate.isString(url) ? this.picture(url) : Option.none<PictureContent>();
      if (Option.isSome(found) && Predicate.isTagged(found.value, "File"))
        files.set(name, found.value.resource);
    }
    const source = this.markdown(blocks, (url) => {
      if (Option.isNone(resourceIdOf(url))) return url;
      const found = this.picture(url);
      return Option.isSome(found) && Predicate.isTagged(found.value, "File")
        ? `attachment:${attach(files, found.value.resource)}`
        : url;
    });
    const members = { cell_type: "markdown", metadata, source: linesOf(source) };
    const attachments = Object.fromEntries(
      Array.fromIterable(files).map(([name, file]) => [
        name,
        { [file.mediaType]: dataOfFile(file) },
      ]),
    );
    return { id, members: files.size === 0 ? members : { ...members, attachments } };
  }

  private picture(url: string): Option.Option<PictureContent> {
    const found = pictureContent(this.resources, url);
    if (Option.isNone(found)) this.notes.add("imageMissing");
    return found;
  }

  private markdown(blocks: ReadonlyArray<Block>, imageUrl: (url: string) => string): string {
    const doc = document(blocks);
    const held = CellMarkdown.is(doc) ? doc : this.narrowed(doc);
    return new BlockWriter({
      isGfm: true,
      bullet: "-",
      issues: this.markdownIssues,
      imageUrl,
    })
      .document(held.blocks)
      .trimEnd();
  }

  private narrowed(doc: Document): Document {
    const { document: held, loss } = narrow(doc, CellMarkdown);
    this.losses.push(...loss.entries);
    return held;
  }
}

/** The name under which a file is an attachment, with `files` having it. */
const attach = (files: Map<string, Resource>, file: Resource): string => {
  const own = Option.getOrElse(file.filename, () => "").replace(/^.*[\\/]/, "");
  const extension = file.mediaType.replace(/^.*\/|\+.*$/g, "");
  const name = own === "" ? `image.${extension}` : own;
  for (let count = 0; ; count++) {
    const candidate = count === 0 ? name : name.replace(/(?=\.[^.]*$|$)/, `-${count}`);
    const existing = files.get(candidate);
    if (existing === undefined) files.set(candidate, file);
    if (existing === undefined || existing === file) return candidate;
  }
};

/** The cells with an id each, which is the one they have if it can be. */
const withIds = (cells: ReadonlyArray<CellJson>, notes: Notes): ReadonlyArray<JsonObject> => {
  const used = new Set<string>();
  const own = cells.map(({ id }) => {
    const kept = Option.filter(id, (name) => isCellId(name) && !used.has(name));
    if (Option.isSome(kept)) used.add(kept.value);
    else if (Option.isSome(id)) notes.add("cellId");
    return kept;
  });
  let count = 0;
  const next = (): string => {
    do count += 1;
    while (used.has(`cell-${count}`));
    return `cell-${count}`;
  };
  return cells.map(({ members }, index) => ({
    ...members,
    id: Option.getOrElse(own[index] ?? Option.none(), next),
  }));
};

const isVersion = (value: Json): value is number =>
  Predicate.isNumber(value) && Number.isInteger(value) && value >= 0;

const textAt = (value: Meta, key: string): Option.Option<string> =>
  Option.liftPredicate(value[key], Predicate.isString);

const decodeObject = Schema.decodeUnknownOption(JsonObject);

const objectAt = (value: Meta, key: string): JsonObject =>
  Option.getOrElse(decodeObject(value[key]), () => ({}));

/** The language of the code cells, if the notebook's metadata doesn't say it. */
const languageOfCode = (blocks: ReadonlyArray<Block>): Option.Option<string> =>
  Array.findFirst(blocks, (block) =>
    Predicate.isTagged(block, "Div") && Option.contains(cellKind(block), "code")
      ? Option.flatMap(Array.head(block.content), (source) =>
          Predicate.isTagged(source, "CodeBlock") ? source.language : Option.none(),
        )
      : Option.none(),
  );

/** The notebook's own metadata, with the document's title and authors and the code's language if it lacks them. */
const metadataOf = (doc: Document) => {
  const own = objectAt(doc.meta, "jupyter");
  const known = Option.orElse(textAt(objectAt(own, "language_info"), "name"), () =>
    textAt(objectAt(own, "kernelspec"), "language"),
  );
  const found = Option.isSome(known) ? Option.none<string>() : languageOfCode(doc.blocks);
  const given = Record.getSomes({
    title: Option.map(textAt(doc.meta, "title"), (title): Json => title),
    authors: Option.map(textAt(doc.meta, "author"), (names): Json =>
      names.split(AUTHORS).map((name) => ({ name })),
    ),
    language_info: Option.map(found, (name): Json => ({ name })),
  });
  return {
    language: Option.orElse(known, () => found),
    metadata: Record.remove(Record.remove({ ...given, ...own }, "nbformat"), "nbformat_minor"),
  };
};

const notebookOf = (doc: Document, writer: NotebookWriter, metadata: JsonObject): string => {
  const cells = writer.cells(doc.blocks);
  const given = objectAt(doc.meta, "jupyter")["nbformat_minor"] ?? null;
  const hasIds = cells.some(({ id }) => Option.isSome(id));
  const minor = !isVersion(given) ? WITH_IDS : hasIds ? Math.max(WITH_IDS, given) : given;
  const notebook = {
    cells: minor < WITH_IDS ? cells.map(({ members }) => members) : withIds(cells, writer.notes),
    metadata,
    nbformat: 4,
    nbformat_minor: minor,
  };
  if (isDeeper(notebook, MAX_JSON_DEPTH))
    throw new DocumentWriteError({
      format: FORMAT,
      reason: `The notebook's metadata nests more than ${MAX_JSON_DEPTH} levels deep`,
    });
  return `${writeJson(notebook)}\n`;
};

/** What the cells lost in becoming Markdown, a diagnostic for each kind. */
const lossDiagnostics = (losses: ReadonlyArray<LossEntry>): ReadonlyArray<Diagnostic> =>
  lossReport(losses).summary.map((item) => ({
    format: FORMAT,
    stage: "write",
    code: `${FORMAT}.nonConforming`,
    severity: item.severity,
    path: [],
    detail: `a Markdown cell has no place for it: ${item.feature} ${item.action} ${item.count} time(s)`,
  }));

/** Create a writer of Jupyter notebooks, of version 4.5 unless the document was read from an older one. */
export const makeJupyterWriter = (): Writer<JupyterFeature> =>
  makeWriter(FORMAT, Jupyter, (doc) =>
    Effect.gen(function* () {
      const { language, metadata } = metadataOf(doc);
      const writer = new NotebookWriter(
        Option.getOrElse(doc.resources, () => ({})),
        language,
      );
      const notebook = yield* Effect.try({
        try: () => notebookOf(doc, writer, metadata),
        catch: (cause) =>
          cause instanceof DocumentWriteError
            ? cause
            : // the only other throw is a stack overflow
              new DocumentWriteError({
                format: FORMAT,
                reason: "Document nests too deep to write",
                cause,
              }),
      });
      yield* logDiagnostics(lossDiagnostics(writer.losses));
      yield* logIssues(FORMAT, "write", writer.markdownIssues);
      yield* writer.notes.log("write");

      return text(notebook);
    }),
  );

/** A writer of Jupyter notebooks, as a service: a program that depends on it can have one provided. */
export class JupyterWriter extends Context.Service<JupyterWriter, Writer<JupyterFeature>>()(
  "@thomasfosterau/effect-document/JupyterWriter",
) {
  /** The Jupyter writer. */
  static readonly layer = Layer.sync(JupyterWriter, () => makeJupyterWriter());
}
