import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import {
  Attributes,
  type AttrValue,
  type Block,
  codeBlock,
  Div,
  document,
  type Document,
  header,
  image,
  Math,
  Note,
  para,
  rawBlock,
  Resource,
  resourceUrl,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import {
  type JupyterFeature,
  type JupyterReaderOptions,
  makeJupyterReader,
  makeJupyterWriter,
} from "../../src/jupyter/index.ts";

type Json = AttrValue;

const JsonText = Schema.fromJsonString(Schema.Unknown);
const toJson = Schema.encodeSync(JsonText);
const fromJson = Schema.decodeUnknownSync(JsonText);

const notebook = (cells: ReadonlyArray<Json>, minor = 5, metadata: Json = {}) =>
  toJson({ nbformat: 4, nbformat_minor: minor, metadata, cells });

const read = (source: string, options: JupyterReaderOptions = {}) =>
  makeJupyterReader(options).read(text(source));

const write = (doc: Document) =>
  Effect.map(makeJupyterWriter().write(trustAs<JupyterFeature>(doc)), contentToText);

/** The code of a diagnostic, without the format's name. */
const codes = (diagnostics: ReadonlyArray<{ readonly code: string }>) =>
  diagnostics.map(({ code }) => code.replace("ipynb.", ""));

const div = (
  classes: ReadonlyArray<string>,
  content: ReadonlyArray<Block>,
  data: Readonly<Record<string, Json>> = {},
  id = "",
) =>
  new Div({
    attr: Option.some(
      Attributes.make({
        id: Option.liftPredicate(id, (name) => name !== ""),
        classes: Option.some(classes),
        data: Option.liftPredicate(data, (values) => !Record.isEmptyReadonlyRecord(values)),
      }),
    ),
    content,
  });

const PNG = "iVBORw0KGgo=";

/** A file with the name that Word gives its pictures. */
const file = (...bytes: ReadonlyArray<number>) =>
  new Resource({
    mediaType: "image/png",
    bytes: Uint8Array.from(bytes),
    filename: Option.some("media/a.png"),
  });

/** A code cell with one output in several forms. */
const withForms = (data: Json) =>
  notebook([
    {
      cell_type: "code",
      id: "a",
      metadata: {},
      execution_count: 1,
      source: "x",
      outputs: [{ output_type: "display_data", metadata: {}, data }],
    },
  ]);

/** The blocks in the first output of the first cell. */
const firstOutput = ({ blocks }: Document): ReadonlyArray<Block> => {
  const [cell] = blocks;
  const [, output] = cell instanceof Div ? cell.content : [];
  return output instanceof Div ? output.content : [];
};

describe("reading notebooks", () => {
  it.effect("each cell is a Div of its kind, with its metadata", () =>
    Effect.gen(function* () {
      const doc = yield* read(
        notebook(
          [
            {
              cell_type: "markdown",
              id: "intro",
              metadata: { tags: ["a"] },
              source: ["# Title\n", "\n", "Some **text**[^1]\n\n[^1]: Note"],
            },
            {
              cell_type: "code",
              id: "one",
              metadata: { scrolled: true },
              execution_count: 2,
              source: "print(1)",
              outputs: [{ output_type: "stream", name: "stderr", text: ["1\n", "2"] }],
            },
            {
              cell_type: "raw",
              id: "r",
              metadata: { format: "text/restructuredtext" },
              source: "x",
            },
          ],
          5,
          {
            kernelspec: { language: "python" },
            title: "T",
            authors: [{ name: "A" }, { name: "B" }],
          },
        ),
      );
      expect(doc.blocks).toEqual([
        div(
          ["cell", "markdown"],
          [
            header(1, [str("Title")]),
            para([
              str("Some "),
              strong([str("text")]),
              new Note({ content: [para([str("Note")])] }),
            ]),
          ],
          { tags: ["a"] },
          "intro",
        ),
        div(
          ["cell", "code"],
          [
            codeBlock("print(1)", "python"),
            div(["output", "stream", "stderr"], [codeBlock("1\n2")]),
          ],
          { scrolled: true, execution_count: 2 },
          "one",
        ),
        div(["cell", "raw"], [rawBlock("rst", "x")], { format: "text/restructuredtext" }, "r"),
      ]);
      expect(doc.meta).toMatchObject({ title: "T", author: "A; B" });
    }),
  );

  it.effect("an attachment is a file that the cell's image shows, or raw HTML may", () =>
    Effect.gen(function* () {
      const doc = yield* read(
        notebook([
          {
            cell_type: "markdown",
            id: "a",
            metadata: {},
            source: "![](attachment:my%20file.png)\n\n<img src='attachment:b.svg'>",
            attachments: {
              "my file.png": { "image/png": PNG },
              "b.svg": { "image/svg+xml": "<svg/>" },
            },
          },
        ]),
      );
      const bag = Object.entries(Option.getOrElse(doc.resources, () => ({})));
      expect(bag.map(([, { mediaType, filename }]) => [mediaType, filename])).toEqual([
        ["image/png", Option.some("my file.png")],
        ["image/svg+xml", Option.some("b.svg")],
      ]);
      const [png = "", svg = ""] = bag.map(([id]) => resourceUrl(id));
      expect(doc.blocks).toEqual([
        div(
          ["cell", "markdown"],
          [para([image(png)]), rawBlock("html", "<img src='attachment:b.svg'>")],
          { attachments: { "b.svg": svg } },
          "a",
        ),
      ]);
    }),
  );

  const html = rawBlock("html", "<b>1</b>");
  const markdown = div(["markdown"], [para([strong([str("1")])])]);
  it.effect.each<
    readonly [name: string, data: Json, best: ReadonlyArray<Block>, all: ReadonlyArray<Block>]
  >([
    [
      "HTML beside the text that other formats can show",
      { "text/html": "<b>1</b>", "text/plain": "1" },
      [html, codeBlock("1")],
      [html, codeBlock("1")],
    ],
    [
      "Markdown before anything else",
      { "text/plain": "1", "text/html": "<b>1</b>", "text/markdown": "**1**" },
      [markdown],
      [markdown, html, codeBlock("1")],
    ],
    [
      "an equation in LaTeX",
      { "text/latex": "$$x$$", "text/plain": "x" },
      [para([new Math({ mathType: "display", text: "x" })])],
      [para([new Math({ mathType: "display", text: "x" })]), codeBlock("x")],
    ],
    [
      "JSON where there is nothing else",
      { "application/json": { a: [1] } },
      [codeBlock('{"a":[1]}', "json")],
      [codeBlock('{"a":[1]}', "json")],
    ],
  ])("the best form of an output is %s", ([, data, best, all]) =>
    Effect.gen(function* () {
      expect(firstOutput(yield* read(withForms(data)))).toEqual(best);
      expect(firstOutput(yield* read(withForms(data), { outputs: Option.some("all") }))).toEqual(
        all,
      );
    }),
  );

  it.effect("what is left out is reported", () =>
    Effect.gen(function* () {
      const [doc, diagnostics] = yield* collectDiagnostics(
        read(
          notebook([
            {
              cell_type: "code",
              id: "a",
              metadata: {},
              execution_count: null,
              source: "",
              outputs: [
                { output_type: "stream", name: "stdout", text: "\u001b[31mred\u001b[0m" },
                { output_type: "error", ename: "E", evalue: "bad", traceback: [] },
                {
                  output_type: "display_data",
                  metadata: {},
                  data: {
                    "image/png": PNG,
                    "text/plain": "<Figure>",
                    "application/javascript": "x",
                  },
                },
              ],
            },
            { cell_type: "heading", id: "b", metadata: {}, source: "h" },
          ]),
        ),
      );
      expect(firstOutput(doc)).toEqual([codeBlock("red")]);
      expect(codes(diagnostics).toSorted()).toEqual([
        "cellSkipped",
        "colours",
        "outputForms",
        "outputSkipped",
      ]);
    }),
  );

  it.effect.each<readonly [name: string, source: string, code: string]>([
    ["text that is not JSON", "{", "MalformedText"],
    ["JSON of another kind", "{}", "WrongFormat"],
    ["a notebook of version 3", `{"nbformat":3,"worksheets":[]}`, "Unsupported"],
    ["a notebook whose cells are none", `{"nbformat":4,"cells":[1]}`, "MalformedText"],
    [
      "metadata too deep to read",
      `{"nbformat":4,"cells":[],"metadata":{"a":${"[".repeat(50_000)}${"]".repeat(50_000)}}}`,
      "LimitExceeded",
    ],
    [
      "Markdown too deep to read",
      notebook([{ cell_type: "markdown", source: "> ".repeat(1000) + "a" }]),
      "LimitExceeded",
    ],
  ])("%s is refused", ([, source, code]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read(source));
      expect(error.code).toEqual(Option.some(code));
    }),
  );

  it.effect("the cells have one limit together on what footnotes repeat", () =>
    Effect.gen(function* () {
      const source = `${"[^a]".repeat(20)}\n\n[^a]: ${"x".repeat(100)}`;
      const cells = Array.makeBy(10, () => ({ cell_type: "markdown", source }));
      const options = { maxRepeated: Option.some(5000) };
      yield* read(notebook(cells.slice(0, 1)), options);
      const error = yield* Effect.flip(read(notebook(cells), options));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
    }),
  );
});

describe("writing notebooks", () => {
  it.effect("a notebook that was read is written as it was", () =>
    Effect.gen(function* () {
      const source = {
        cells: [
          {
            attachments: { "a.png": { "image/png": PNG } },
            cell_type: "markdown",
            id: "a",
            metadata: { tags: ["x"] },
            source: ["# Title\n", "\n", "![b](attachment:a.png)"],
          },
          {
            cell_type: "code",
            execution_count: 1,
            id: "b",
            metadata: {},
            outputs: [
              { name: "stdout", output_type: "stream", text: ["1\n"] },
              {
                data: { "image/png": PNG, "text/html": ["<b>\n", "</b>"], "text/plain": ["x"] },
                execution_count: 1,
                metadata: { needs_background: "light" },
                output_type: "execute_result",
              },
              {
                data: { "application/vnd.x+json": { a: 1 }, "text/markdown": ["`a`"] },
                metadata: {},
                output_type: "display_data",
              },
              { ename: "E", evalue: "bad", output_type: "error", traceback: ["a", "b"] },
            ],
            source: ["print(1)\n", "x"],
          },
          {
            cell_type: "raw",
            id: "c",
            metadata: { raw_mimetype: "text/latex" },
            source: ["\\pagebreak"],
          },
        ],
        metadata: { language_info: { name: "python" } },
        nbformat: 4,
        nbformat_minor: 5,
      };
      const written = yield* write(yield* read(toJson(source), { outputs: Option.some("all") }));
      expect(fromJson(written)).toEqual(source);
      // and in the order and with the indents that Jupyter writes
      expect(written.startsWith('{\n "cells": [\n  {\n   "attachments": {\n')).toBe(true);
      expect(written.endsWith('"nbformat": 4,\n "nbformat_minor": 5\n}\n')).toBe(true);
    }),
  );

  it.effect(
    "what is in no cell is in cells of its own, and ids are an id's letters and unique",
    () =>
      Effect.gen(function* () {
        const [written, diagnostics] = yield* collectDiagnostics(
          write(
            document(
              [
                para([str("a")]),
                para([str("b")]),
                div(["cell", "code"], [codeBlock("1", "r"), para([str("c")])], {}, "cell-1"),
                rawBlock("rtf", "{}"),
                div(["cell", "markdown"], [], {}, "cell-1"),
              ],
              { title: "T" },
            ),
          ),
        );
        const metadata = {};
        expect(fromJson(written)).toEqual({
          cells: [
            { cell_type: "markdown", id: "cell-2", metadata, source: ["a\n", "\n", "b"] },
            {
              cell_type: "code",
              execution_count: null,
              id: "cell-1",
              metadata,
              outputs: [],
              source: ["1"],
            },
            { cell_type: "markdown", id: "cell-3", metadata, source: ["c"] },
            { cell_type: "raw", id: "cell-4", metadata: { format: "rtf" }, source: ["{}"] },
            { cell_type: "markdown", id: "cell-5", metadata, source: [] },
          ],
          metadata: { language_info: { name: "r" }, title: "T" },
          nbformat: 4,
          nbformat_minor: 5,
        });
        expect(codes(diagnostics)).toEqual(["codeCellContent", "cellId"]);
      }),
  );

  it.effect("files of one name are attached under two", () =>
    Effect.gen(function* () {
      const written = yield* write(
        document(
          [para([image(resourceUrl("x")), image(resourceUrl("y")), image(resourceUrl("x"))])],
          {},
          { x: file(1), y: file(2) },
        ),
      );
      expect(fromJson(written)).toMatchObject({
        cells: [
          {
            attachments: { "a.png": { "image/png": "AQ==" }, "a-1.png": { "image/png": "Ag==" } },
            source: ["![](attachment:a.png)![](attachment:a-1.png)![](attachment:a.png)"],
          },
        ],
      });
    }),
  );

  it.effect("what Markdown has no place for in a cell is reported", () =>
    Effect.gen(function* () {
      const [written, diagnostics] = yield* collectDiagnostics(
        write(document([div(["note"], [para([str("a")])]), rawBlock("latex", "\\x")])),
      );
      expect(fromJson(written)).toMatchObject({ cells: [{ source: ["a\n", "\n", "\\x"] }] });
      expect(Array.dedupe(codes(diagnostics))).toEqual(["nonConforming"]);
    }),
  );

  it.effect("a notebook of a version without ids has none", () =>
    Effect.gen(function* () {
      const cells = [{ cell_type: "markdown", metadata: {}, source: ["a"] }];
      const written = yield* write(yield* read(notebook(cells, 2)));
      expect(fromJson(written)).toEqual({ cells, metadata: {}, nbformat: 4, nbformat_minor: 2 });
    }),
  );
});
