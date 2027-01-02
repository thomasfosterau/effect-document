---
"@thomasfosterau/effect-document": minor
---

**Breaking:** the root entry exports namespaces, the errors are renamed, and readers and writers are `Context.Service` classes.

To upgrade:

- The root entry exports the namespaces `Document` (nodes, builders, sheets, slides), `Profile`, `Profiles` and `Io` (`convert`, `text`, `detect`, errors) instead of every name in them. Write `import { Io } from "@thomasfosterau/effect-document"` and `Io.convert(…)`, or keep the bare names with `import { convert } from "@thomasfosterau/effect-document/Io"`.
- Subpaths are PascalCase, one for each format: `/Csv`, `/Xlsx`, `/Docx`, `/Pptx`, `/Rtf`, `/Pdf`, `/PdfCos`, `/Pandoc`, `/Pages`, `/Numbers`, `/Keynote`, `/IworkCodec` and `/Encoding`. The lowercase ones (`/csv`, `/ooxml`, `/ooxml/xlsx`, …) still work, are deprecated, and go in the next minor version.
- `ParseError` is now `DocumentParseError`, and `WriteError` is `DocumentWriteError`, as effect-parse and Effect's own modules have a `ParseError` too. The `_tag`s changed with them, so `catchTag("ParseError", …)` becomes `catchTag("DocumentParseError", …)`.
- `CsvReaderTag` is now the class `CsvReader`, `CsvReaderLive` is `CsvReader.layer`, and `makeCsvReaderLayer(options)` is `CsvReader.layerWith(options)`. Every format's reader and writer has the same three, where only CSV and XLSX took options before.
- `PdfOcrReaderLive` is now `PdfReader.layerWithOcr()`, which also takes the reader's other options. `OcrEngine` is a class.
- `makeReaderTag` and `makeWriterTag` are gone: declare a `Context.Service` class for a reader of your own.

New:

- The options of every reader and writer are schemas, such as `CsvReaderOptions`. They are checked when the reader or writer is made, and decode from plain JSON.
- Every read and write has a span, such as `csv.read`, with the format and the size of the content.
- `makeReader` adds that span to a reader of your own.
