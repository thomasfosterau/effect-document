/** The outputs of a code cell: what was printed, what was shown in which forms, and errors. */

import * as Array from "effect/Array";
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
  Div,
  Image,
  Math as Equation,
  Para,
  RawBlock,
  Resource,
} from "../schema/index.ts";
import type { MediaBag } from "../io/pictures.ts";
import { MARKDOWN, OUTPUT } from "./conventions.ts";
import type { Json, JsonObject, Lines, MimeBundle, Output } from "./model.ts";
import type { Notes } from "./notes.ts";

export const textOf = (lines: Lines): string =>
  Predicate.isString(lines) ? lines : lines.join("");

const isLines = Schema.is(Schema.Union([Schema.String, Schema.Array(Schema.String)]));
const encodeJson = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
const decodeBase64 = Schema.decodeOption(Schema.Uint8ArrayFromBase64);

/** What a terminal does with its text, such as colour it. */
const TERMINAL_CODE =
  // oxlint-disable-next-line no-control-regex -- the codes start with a control character
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\^_])/g;

/** A file of a notebook: text for a drawing, and otherwise base64. */
export const fileOf = (mediaType: string, value: Json, filename?: string) => {
  if (!isLines(value)) return Option.none<Resource>();
  const text = textOf(value);
  const bytes = mediaType.endsWith("+xml")
    ? Option.some(new TextEncoder().encode(text))
    : decodeBase64(text.replaceAll(/\s/g, ""));
  return Option.map(
    Option.filter(bytes, ({ length }) => length !== 0),
    (content) =>
      new Resource({ mediaType, bytes: content, filename: Option.fromUndefinedOr(filename) }),
  );
};

/** Which of an output's forms are read. */
export const OutputForms = Schema.Literals(["best", "all", "none"]);
export type OutputForms = typeof OutputForms.Type;

/** What the reader of outputs needs of the one that reads the notebook. */
export interface OutputContext {
  readonly forms: OutputForms;
  readonly media: MediaBag;
  readonly notes: Notes;
  readonly markdown: (source: string) => ReadonlyArray<Block>;
}

/** One form of an output. */
interface Form {
  /** `shown` in any format, `raw` for the formats that have it, or only `text`. */
  readonly kind: "shown" | "raw" | "text" | "data";
  readonly blocks: ReadonlyArray<Block>;
}

const textForm = (text: string): Form => ({
  kind: "text",
  blocks: [new CodeBlock({ text, language: Option.none() })],
});

const latexForm = (text: string): Form => {
  const [, display] = /^\$\$([^$]+)\$\$$/.exec(text) ?? [];
  const [, inline] = /^\$([^$]+)\$$/.exec(text) ?? [];
  const source = display ?? inline;
  return source === undefined
    ? { kind: "raw", blocks: [new RawBlock({ format: "latex", text })] }
    : {
        kind: "shown",
        blocks: [
          new Para({
            content: [
              new Equation({
                mathType: display === undefined ? "inline" : "display",
                text: source,
              }),
            ],
          }),
        ],
      };
};

const jsonForm = (mediaType: string, value: Json): Option.Option<Form> =>
  Option.map(Result.getSuccess(encodeJson(value)), (text) => ({
    kind: "data",
    blocks: [
      new CodeBlock({
        text,
        language: Option.some("json"),
        attr:
          mediaType === "application/json"
            ? Option.none()
            : Option.some(Attributes.make({ data: Option.some({ mediaType }) })),
      }),
    ],
  }));

/** Reads the outputs of the cells of one notebook. */
export class OutputReader {
  private readonly context: OutputContext;

  constructor(context: OutputContext) {
    this.context = context;
  }

  output(output: Output): ReadonlyArray<Block> {
    if (this.context.forms === "none") return [];
    const metadata = output.metadata ?? {};
    const count = output.execution_count;
    return Match.value(output.output_type).pipe(
      Match.withReturnType<ReadonlyArray<Block>>(),
      Match.when("stream", () => [
        this.div(["stream", output.name ?? "stdout"], metadata, [
          textForm(this.plain(textOf(output.text ?? ""))),
        ]),
      ]),
      Match.when("error", () => [
        this.div(
          ["error"],
          { ...metadata, ename: output.ename ?? "", evalue: output.evalue ?? "" },
          [textForm(this.plain(this.traceback(output)))],
        ),
      ]),
      Match.whenOr("execute_result", "display_data", (kind) => [
        this.div(
          [kind],
          Predicate.isNumber(count) ? { ...metadata, execution_count: count } : metadata,
          this.forms(output.data ?? {}),
        ),
      ]),
      Match.orElse(() => {
        this.context.notes.add("outputSkipped");
        return [];
      }),
    );
  }

  private traceback({ traceback = [], ename = "", evalue = "" }: Output): string {
    const text = Predicate.isString(traceback) ? traceback : traceback.join("\n");
    return text === "" ? [ename, evalue].filter((part) => part !== "").join(": ") : text;
  }

  private plain(text: string): string {
    const without = text.replaceAll(TERMINAL_CODE, "");
    if (without !== text) this.context.notes.add("colours");
    return without;
  }

  private div(kinds: ReadonlyArray<string>, data: JsonObject, forms: ReadonlyArray<Form>): Block {
    return new Div({
      attr: Option.some(
        Attributes.make({
          classes: Option.some([OUTPUT, ...kinds]),
          data: Option.liftPredicate(data, Predicate.not(Record.isEmptyRecord)),
        }),
      ),
      content: forms.flatMap(({ blocks }) => blocks),
    });
  }

  /** The forms of an output that are read, the best of them first. */
  private forms(bundle: MimeBundle): ReadonlyArray<Form> {
    const forms = Object.entries(bundle).flatMap(([mediaType, value]) => {
      const form = this.form(mediaType, value);
      if (Option.isNone(form)) this.context.notes.add("outputSkipped");
      return Option.toArray(form);
    });
    const ranked = (["shown", "raw", "text", "data"] as const).map((kind) =>
      forms.filter((form) => form.kind === kind),
    );
    if (this.context.forms === "all") return ranked.flat();
    const [shown = [], raw = [], text = [], data = []] = ranked;
    const best = Array.isReadonlyArrayNonEmpty(shown)
      ? shown.slice(0, 1)
      : // what only some formats have, with what each can show
        [...raw, ...text];
    const read = Array.isReadonlyArrayNonEmpty(best) ? best : data.slice(0, 1);
    if (read.length < forms.length) this.context.notes.add("outputForms");
    return read;
  }

  private form(mediaType: string, value: Json): Option.Option<Form> {
    if (mediaType.endsWith("json")) return jsonForm(mediaType, value);
    if (mediaType.startsWith("image/"))
      return Option.map(fileOf(mediaType, value), (file) => ({
        kind: "shown",
        blocks: [
          new Para({
            content: [
              new Image({
                alt: [],
                target: { url: this.context.media.add(file), title: Option.none() },
              }),
            ],
          }),
        ],
      }));
    if (!isLines(value)) return Option.none();
    const text = textOf(value);
    return Match.value(mediaType).pipe(
      Match.withReturnType<Option.Option<Form>>(),
      Match.when("text/plain", () => Option.some(textForm(this.plain(text)))),
      Match.when("text/latex", () => Option.some(latexForm(text))),
      Match.when("text/html", () =>
        Option.some({ kind: "raw", blocks: [new RawBlock({ format: "html", text })] }),
      ),
      Match.when("text/markdown", () =>
        Option.some({
          kind: "shown",
          blocks: [
            new Div({
              attr: Option.some(Attributes.make({ classes: Option.some([MARKDOWN]) })),
              content: this.context.markdown(text),
            }),
          ],
        }),
      ),
      Match.when("text/x-rst", () =>
        Option.some({ kind: "raw", blocks: [new RawBlock({ format: "rst", text })] }),
      ),
      Match.orElse(() => Option.none()),
    );
  }
}
