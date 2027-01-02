/** The outputs of a code cell, from the `Div`s that the reader makes of them. */

import * as Array from "effect/Array";
import * as Base64 from "effect/encoding/Base64";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  AttrValue,
  type Block,
  blocksToText,
  type CodeBlock,
  type Div,
  type Inline,
  type Resource,
} from "../schema/index.ts";
import type { PictureContent } from "../io/pictures.ts";
import type { Json, JsonObject } from "./model.ts";
import { dataOf, isMarkdownOutput, mediaTypeOf } from "./conventions.ts";

/** Text as a notebook has it: its lines, each with its line end. */
export const linesOf = (text: string): ReadonlyArray<string> =>
  text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** A file as a notebook has it: text for a drawing, and otherwise base64. */
export const dataOfFile = ({ mediaType, bytes }: Resource): Json =>
  mediaType.endsWith("+xml") ? linesOf(new TextDecoder().decode(bytes)) : Base64.encode(bytes);

/** What is in one form of an output: its media type and its data. */
type Form = readonly [mediaType: string, value: Json];

const parseJson = Schema.decodeOption(Schema.fromJsonString(AttrValue));

const textIn = (blocks: ReadonlyArray<Block>): string =>
  blocks
    .map((block) => (Predicate.isTagged(block, "CodeBlock") ? block.text : blocksToText([block])))
    .join("\n");

const codeForm = ({ attr, language, text }: CodeBlock): Form => {
  const named = Option.flatMap(attr, ({ data }) => data).pipe(
    Option.flatMap(({ mediaType }) => Option.liftPredicate(mediaType, Predicate.isString)),
  );
  const json = Option.contains(language, "json") ? parseJson(text) : Option.none();
  return Option.match(json, {
    onNone: () => ["text/plain", linesOf(text)],
    onSome: (value) => [Option.getOrElse(named, () => "application/json"), value],
  });
};

/** What the writer of outputs needs of the one that writes the notebook. */
export interface OutputWriterContext {
  readonly picture: (url: string) => Option.Option<PictureContent>;
  readonly markdown: (blocks: ReadonlyArray<Block>) => string;
}

/** Writes the outputs of the cells of one notebook. */
export class OutputWriter {
  private readonly context: OutputWriterContext;

  constructor(context: OutputWriterContext) {
    this.context = context;
  }

  output(div: Div, [kind = "", name = "stdout"]: ReadonlyArray<string>): JsonObject {
    const data = dataOf(div);
    const { execution_count = null, ename = "", evalue = "" } = data;
    // what an output has of its own, and not as metadata
    const metadata = Record.remove(data, "execution_count");
    return Match.value(kind).pipe(
      Match.withReturnType<JsonObject>(),
      Match.when("stream", () => ({
        output_type: kind,
        name,
        text: linesOf(textIn(div.content)),
      })),
      Match.when("error", () => ({
        output_type: kind,
        ename,
        evalue,
        traceback: textIn(div.content).split("\n"),
      })),
      Match.when("execute_result", () => ({
        output_type: kind,
        execution_count,
        metadata,
        data: this.bundle(div.content),
      })),
      Match.orElse(() => ({
        output_type: "display_data",
        metadata,
        data: this.bundle(div.content),
      })),
    );
  }

  /** Each block as the form it was read from, and any other as Markdown. */
  private bundle(blocks: ReadonlyArray<Block>): JsonObject {
    const bundle: Record<string, Json> = {};
    const others: Array<Block> = [];
    for (const block of blocks) {
      const form = this.form(block);
      if (Option.isSome(form) && bundle[form.value[0]] === undefined)
        bundle[form.value[0]] = form.value[1];
      else others.push(block);
    }
    const [only, ...more] = others;
    if (only === undefined) return bundle;
    const content =
      Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Div") && isMarkdownOutput(only)
        ? only.content
        : others;
    return { ...bundle, "text/markdown": linesOf(this.context.markdown(content)) };
  }

  private form(block: Block): Option.Option<Form> {
    return Match.value(block).pipe(
      Match.withReturnType<Option.Option<Form>>(),
      Match.tags({
        CodeBlock: (code) => Option.some(codeForm(code)),
        RawBlock: ({ format, text }) =>
          Option.map(
            Option.filter(mediaTypeOf(format), (mediaType) => mediaType !== "text/markdown"),
            (mediaType) => [mediaType, linesOf(text)],
          ),
        Para: ({ content }) => this.inline(content),
        Plain: ({ content }) => this.inline(content),
      }),
      Match.orElse(() => Option.none()),
    );
  }

  /** A picture or an equation that is all of a paragraph. */
  private inline([only, ...more]: ReadonlyArray<Inline>): Option.Option<Form> {
    if (only === undefined || Array.isReadonlyArrayNonEmpty(more)) return Option.none();
    if (Predicate.isTagged(only, "Math")) {
      const ends = only.mathType === "display" ? "$$" : "$";
      return Option.some(["text/latex", linesOf(ends + only.text + ends)]);
    }
    return Predicate.isTagged(only, "Image")
      ? Option.flatMap(this.context.picture(only.target.url), (found) =>
          Predicate.isTagged(found, "File") && found.resource.mediaType.startsWith("image/")
            ? Option.some<Form>([found.resource.mediaType, dataOfFile(found.resource)])
            : Option.none(),
        )
      : Option.none();
  }
}
