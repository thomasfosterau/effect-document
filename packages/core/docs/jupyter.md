# Jupyter (`/Jupyter`)

A reader and a writer for Jupyter notebooks (`.ipynb`, nbformat 4). It needs the `@thomasfosterau/effect-parse` peer, as its cells are [Markdown](markdown.md).

## Usage

```ts
import * as Option from "effect/Option";
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Jupyter from "@thomasfosterau/effect-document/Jupyter";

declare const notebook: string;

const toDocx = Io.convert({ from: Jupyter.format, to: Docx.format, input: Io.text(notebook) });

// the text and the code alone
const withoutOutputs = Jupyter.makeJupyterReader({ outputs: Option.some("none") });
```

## Cells

A cell is a `Div`, as Pandoc has it: its classes are `cell` and its kind, its id is the cell's, and its `data` the cell's metadata.

- **Markdown** (`cell markdown`): the blocks of its text, read as GitHub's Markdown. An image that is an attachment has its file in the media bag. Attachments that only raw HTML shows are in `data.attachments`, by name.
- **Code** (`cell code`): a `CodeBlock` in the notebook's language, then a `Div` for each output. `data.execution_count` is its number.
- **Raw** (`cell raw`): a `RawBlock` of the format that the metadata names, or `ipynb`.

The notebook's own metadata is `meta.jupyter`, and its title and authors are `meta.title` and `meta.author` too.

## Outputs

An output's `Div` has the classes `output` and its kind: `stream` with `stdout` or `stderr`, `execute_result`, `display_data`, or `error` with `ename` and `evalue` in its `data`. Text is a `CodeBlock`, without the colours that terminals show.

Results usually come in several forms. `outputs` says which are read:

- `"best"`, the default, is the form that every format can show: Markdown, a picture or an equation, and otherwise the text. HTML and LaTeX are beside the text, as `RawBlock`s. What is left out is counted in an `ipynb.outputForms` diagnostic.
- `"all"` is every form. Use it to write the notebook again with nothing missing.
- `"none"` leaves the outputs out.

Forms that are JSON are code blocks with the language `json`. Scripts and PDFs are not read (`ipynb.outputSkipped`).

## Writing

The writer makes the cells back from those `Div`s. What is outside them goes in Markdown cells, one for all the blocks between two other cells. A raw block that Markdown has no place for is a raw cell. Files that a cell's images show are its attachments.

Cells without an id get one (`cell-1`), unless the notebook was of a version before 4.5, which has none. The JSON is in Jupyter's own order and with its indents, so a notebook in version control changes only where its content does, and where its Markdown has another way to write the same.

Ids, classes and `Div`s inside a cell are left out, as Markdown has none (`ipynb.nonConforming`).

## Limits

Notebooks of version 3 and before are refused (`Unsupported`): `jupyter nbconvert --to notebook` makes one of version 4. `maxDepth` and `maxRepeated` are as in [Markdown](markdown.md#reading), for all the cells together. JSON that nests more than 200 deep is refused.

Nothing in a notebook is run or fetched.

## API reference

### `@thomasfosterau/effect-document/Jupyter`

| Export | Kind | Description |
| --- | --- | --- |
| `format` | const | The Jupyter format bundle (id `ipynb`), for use with `convert`. |
| `makeFormat` | function | Create a format bundle with reader options. |
| `JupyterFormatOptions` | interface | `reader`. |
| `profile`, `Jupyter` | const | The Jupyter profile: GitHub's Markdown, in `Div`s with attributes, with a media bag. |
| `jupyterFeatures` | const | The features the profile allows, as a list. |
| `JupyterFeature` | type | The same, as a type. |
| `makeJupyterReader` | function | Create a Jupyter Reader. |
| `JupyterReaderOptions` | schema | `outputs`, `maxDepth` and `maxRepeated`. |
| `JupyterReader` | class | The reader as a service: `JupyterReader.layer` provides the default one, and `JupyterReader.layerWith(options)` one with options. |
| `makeJupyterWriter` | function | Create a Jupyter Writer. |
| `JupyterWriter` | class | The writer as a service, with `JupyterWriter.layer`. |
| `sniffJupyter` | const | The sniffer for `detect`: a JSON object with `nbformat` 4 and `cells`. |
