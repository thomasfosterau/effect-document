# Pandoc JSON (`/pandoc`)

[Pandoc](https://pandoc.org)'s document model in its JSON form, which `pandoc -t json` writes and `pandoc -f json` reads: a reader and a writer for the `Pandoc` profile, which is every prose block and inline with ids, classes and key/value attributes. Through the `pandoc` program it connects this package to every format Pandoc converts (Markdown, HTML, LaTeX, EPUB, Org, Typst and so on). It needs no peer dependency, and doesn't run `pandoc` itself.

## Usage

```ts
import * as Effect from "effect/Effect";
import { bytes, contentToText, convert } from "@thomasfosterau/effect-document";
import { Docx } from "@thomasfosterau/effect-document/ooxml";
import * as Pandoc from "@thomasfosterau/effect-document/pandoc";

// then: pandoc -f json -t markdown
const docxToPandoc = (file: Uint8Array) =>
  Effect.map(convert({ from: Docx.format, to: Pandoc.format, input: bytes(file) }), ({ content }) =>
    contentToText(content),
  );
```

The reader takes API versions 1.22 to 1.24 (Pandoc 2.11 and later) and fails with an `"Unsupported"` `ParseError` on any other. The writer writes `Pandoc.ApiVersion`, 1.23.1, which Pandoc 3.0 and later read.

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

## API reference

### `@thomasfosterau/effect-document/pandoc`

| Export | Kind | Description |
| --- | --- | --- |
| `format` | const | The Pandoc JSON format bundle (id `pandoc-json`), for use with `convert`. |
| `profile`, `Pandoc` | const | The Pandoc profile. |
| `pandocFeatures` | const | The features the Pandoc profile allows, as a list. |
| `PandocFeature` | type | The features the Pandoc profile allows, as a type. |
| `makePandocReader` | function | Create a Pandoc JSON Reader. |
| `PandocReaderOptions` | interface | Options for the reader: `maxDepth`, the deepest nesting read. |
| `makePandocWriter` | function | Create a Pandoc JSON Writer. |
| `sniffPandoc` | const | The Pandoc JSON sniffer for `detect`: an object with `pandoc-api-version`, `meta` and `blocks`. |
| `PandocReaderTag`, `PandocWriterTag` | const | The Context tags for the reader and the writer. |
| `PandocReaderLive`, `PandocWriterLive` | const | Layers providing the default reader and writer. |
| `ApiVersion` | const | The `pandoc-types` API version written. |
| `ReadableApiVersions` | const | The API versions read, by their first two numbers. |
| `PandocDocument`, `PandocBlock`, `PandocInline`, `PandocMetaValue`, `PandocAttr`, `PandocTarget`, `PandocCitation` | schema and type | Pandoc's model in its JSON form, for working with it directly. |
| `PandocTable`, `PandocTableBody`, `PandocTableEnd`, `PandocRow`, `PandocCell`, `PandocColSpec`, `PandocCaption`, `PandocAlignment`, `PandocListAttributes`, `PandocCitationMode` | type | The parts of the nodes above. |
| `PandocNode`, `PandocConstant` | type | A node with and without arguments. |
| `PandocInlines`, `PandocBlocks`, `PandocWrapper` | type | Runs of nodes, and the inlines that only wrap others. |
