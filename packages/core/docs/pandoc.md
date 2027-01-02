# Pandoc (`/Pandoc`, `/PandocCli`)

[Pandoc](https://pandoc.org)'s document model in its JSON form, which `pandoc -t json` writes and `pandoc -f json` reads: a reader and a writer for the `Pandoc` profile, which is every prose block and inline with ids, classes and key/value attributes. Through the `pandoc` program it connects this package to every format Pandoc converts (Markdown, HTML, LaTeX, EPUB, Org, Typst and so on). It needs no peer dependency, and doesn't run `pandoc` itself: [`/PandocCli`](#running-pandoc-pandoccli) does.

## Usage

```ts
import * as Effect from "effect/Effect";
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Pandoc from "@thomasfosterau/effect-document/Pandoc";

// then: pandoc -f json -t markdown
const docxToPandoc = (file: Uint8Array) =>
  Effect.map(
    Io.convert({ from: Docx.format, to: Pandoc.format, input: Io.bytes(file) }),
    ({ content }) => Io.contentToText(content),
  );
```

The reader takes API versions 1.22 to 1.24 (Pandoc 2.11 and later) and fails with an `"Unsupported"` `DocumentParseError` on any other. The writer writes `Pandoc.ApiVersion`, 1.23.1, which Pandoc 3.0 and later read.

## Mapping

Nodes with the same name map one to one: `Str`, `Emph`, `Para`, `LineBlock`, `Div`, `Span` and so on. An empty id, class list or title in Pandoc is none here. The rest:

| Pandoc | Document | Notes |
| --- | --- | --- |
| `CodeBlock` classes | `language`, then `attr.classes` | The first class is the language. A block with classes and no language therefore reads back with its first class as the language. |
| `Header` level | `level` | Levels past 6 read as 6 (`headingLevel`). |
| `OrderedList` attributes | `start`, `numberStyle`, `numberDelim` | A start of 1 and Pandoc's default style and delimiter read as none. |
| no list attributes | `attr` on a list | Written on a `Div` around the list (`listAttributes`), which reads back as a `Div`. |
| `Table` | `Table` | One body: several bodies, header columns, a body's own head rows, and attributes on rows and sections are flattened (`tableStructure`). A caption is one run of inlines (`captionText`). The writer adds a default column for cells past the declared ones, which Pandoc would drop. |
| short captions | none | Dropped (`shortCaption`). |
| `Cite` | `Cite`, `Citation` | `citationNoteNum` and `citationHash`, which Pandoc works out itself, are ignored and written as 0. |
| `Image`, `Link` | the same | A `resource:` URL is written as it is. The JSON has no media bag, so the resource is reported as dropped. |
| attributes | `attr.data` | Values are text; others are written as JSON text (`valueText`). A key given twice keeps its last value (`duplicateAttribute`). |
| `Meta` | `meta` | `MetaString`, `MetaInlines` and `MetaBlocks` read as strings, without their formatting (`metadataText`); `MetaBool`, `MetaList` and `MetaMap` as booleans, arrays and records. Strings are written as `MetaString`, numbers and dates as their text (`valueText`), and a value with no JSON form is dropped (`metadataDropped`). |
| `Null` (before 1.23) | nothing |  |

Each name in brackets is a diagnostic, with the code `pandoc-json.<name>`, that `convert` puts in its loss report. Worksheets, slides, comments and styling are outside the profile, so `convert` reports what it narrows them to.

## Running `pandoc` (`/PandocCli`)

`pandocFormat` makes a format of any name that `pandoc --list-input-formats` or `--list-output-formats` prints, for use with `convert` like the built-in ones. It needs `pandoc` 2.15 or later installed, and your platform's process spawner (`NodeServices.layer` from `@effect/platform-node` on Node.js).

```ts
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import { pandocFormat } from "@thomasfosterau/effect-document/PandocCli";

const program = Effect.gen(function* () {
  const rst = yield* pandocFormat("rst");
  return yield* Io.convert({ from: rst, to: Docx.format, input: Io.text("*hi*") });
}).pipe(Effect.timeout("30 seconds"));

Effect.runPromise(Effect.provide(program, NodeServices.layer));
```

- **Sandbox.** `pandoc` runs with `--sandbox`, in which a document can't make it read other files or the network, as an RST `include` otherwise does. Turn `sandbox` off only for documents you trust. Some builds of `pandoc` can't write DOCX, PPTX or EPUB in the sandbox.
- **Names.** A name that isn't a format name, such as the path of a Lua reader, throws a `SchemaError`. `readArguments` and `writeArguments` are passed on unchecked, so never build them from someone else's input.
- **Losses.** What `pandoc` says it left out is a `pandoc.skipped` diagnostic and its warnings are `pandoc.warning`, both in `convert`'s loss report. The JSON carries no files, so images inside a DOCX, ODT or EPUB read through `pandoc` are left out, and so are a document's own resources on the way out. Use this package's own reader or writer where it has one.
- **Failures.** The `cause` of the `DocumentParseError` or `DocumentWriteError` is a `PandocProcessError`, with the exit code and what `pandoc` printed. There is no time limit: add `Effect.timeout`, which also stops the process.

`runPandocFilter` runs a [JSON filter](https://pandoc.org/filters.html) over a document, without `pandoc`. The filter is a program with all the rights of yours. To run a Lua filter, pass `--lua-filter=…` in `readArguments` or `writeArguments`.

```ts
import * as Option from "effect/Option";
import { runPandocFilter } from "@thomasfosterau/effect-document/PandocCli";

const filtered = runPandocFilter(doc, {
  program: "python3",
  args: Option.some(["filter.py"]),
  target: Option.some("html"),
});
```

## API reference

### `@thomasfosterau/effect-document/Pandoc`

| Export | Kind | Description |
| --- | --- | --- |
| `format` | const | The Pandoc JSON format bundle (id `pandoc-json`), for use with `convert`. |
| `profile`, `Pandoc` | const | The Pandoc profile. |
| `pandocFeatures` | const | The features the Pandoc profile allows, as a list. |
| `PandocFeature` | type | The features the Pandoc profile allows, as a type. |
| `makePandocReader` | function | Create a Pandoc JSON Reader. |
| `PandocReaderOptions` | schema | Options for the reader: `maxDepth`, the deepest nesting read. |
| `makePandocWriter` | function | Create a Pandoc JSON Writer. |
| `sniffPandoc` | const | The Pandoc JSON sniffer for `detect`: an object with `pandoc-api-version`, `meta` and `blocks`. |
| `PandocReader`, `PandocWriter` | class | The reader and the writer as services. `layer` provides the default one, and the reader's `layerWith` one with options. |
| `ApiVersion` | const | The `pandoc-types` API version written. |
| `ReadableApiVersions` | const | The API versions read, by their first two numbers. |
| `PandocDocument`, `PandocBlock`, `PandocInline`, `PandocMetaValue`, `PandocAttr`, `PandocTarget`, `PandocCitation` | schema and type | Pandoc's model in its JSON form, for working with it directly. |
| `PandocTable`, `PandocTableBody`, `PandocTableEnd`, `PandocRow`, `PandocCell`, `PandocColSpec`, `PandocCaption`, `PandocAlignment`, `PandocListAttributes`, `PandocCitationMode` | type | The parts of the nodes above. |
| `PandocNode`, `PandocConstant` | type | A node with and without arguments. |
| `PandocInlines`, `PandocBlocks`, `PandocWrapper` | type | Runs of nodes, and the inlines that only wrap others. |

### `@thomasfosterau/effect-document/PandocCli`

| Export | Kind | Description |
| --- | --- | --- |
| `pandocFormat` | function | A format read and written by the `pandoc` program (id `pandoc:<name>`). |
| `PandocFormatName` | schema and type | The name of a format, with any extensions: `markdown-smart`. |
| `PandocFormatOptions` | schema and type | `program`, `sandbox`, `standalone`, `readArguments` and `writeArguments`. |
| `runPandocFilter` | function | Run a Pandoc JSON filter over a document. |
| `PandocFilter` | schema and type | A filter: its `program`, its `args`, and the `target` format it is told. |
| `PandocProcessError` | class | A program that could not be run or that failed: `program`, `exitCode`, `stderr`, `cause`. |
