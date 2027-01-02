# @thomasfosterau/effect-document

A type-safe, profile-based universal document schema for [Effect](https://effect.website) 4: one AST for prose, spreadsheets and presentations, **profiles** that name subsets of it, readers and writers typed by their format's profile, and conversion that reports exactly what was lost.

> [!CAUTION]
> Experimental and pre-1.0, largely written with Claude Code. The API may change between minor versions.

## Install

```sh
pnpm add effect @thomasfosterau/effect-document
# for /csv, /rtf, /ooxml, /iwork, /Jupyter or /Markdown:
pnpm add @thomasfosterau/effect-parse
pnpm add @thomasfosterau/effect-xml # XLSX, DOCX, PPTX, HTML and EPUB
```

`effect` (`^4.2.0`) is a peer dependency; `@thomasfosterau/effect-parse` (`^0.11.0`) is an optional peer, needed only by the formats written on it, and `@thomasfosterau/effect-xml` (`^0.9.1`) one needed only by XLSX, DOCX, PPTX, HTML and EPUB.

## Example

```ts
import * as Effect from "effect/Effect";
import { Io } from "@thomasfosterau/effect-document";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";

const roundTrip = Effect.gen(function* () {
  const { content: workbook } = yield* Io.convert({
    from: Csv.format,
    to: Xlsx.format,
    input: Io.text("product,price\nLaptop,999.99\n"),
  });
  const { content, loss } = yield* Io.convert({
    from: Xlsx.format,
    to: Csv.format,
    input: workbook,
  });
  return { csv: Io.contentToText(content), lossless: loss.isLossless };
});
```

## Entry points

No format is on the root entry, so importing it loads none of them.

| Entry | What it is |
| --- | --- |
| `.`: the namespaces `Document`, `Profile`, `Profiles` and `Io`, each also a subpath (`/Document`, …) | The document schema, profiles with `widen` / `narrow` and loss reports, and the `Reader` / `Writer` / `Format` / `convert` pipeline |
| `/Csv` | CSV and TSV |
| `/Xlsx`, `/Docx`, `/Pptx` | XLSX, DOCX and PPTX |
| `/Rtf` | RTF |
| `/Html` | HTML, as browsers read it |
| `/Epub` | EPUB 2 and 3 books; writes EPUB 3 |
| `/Jupyter` | Jupyter notebooks (`.ipynb`) |
| `/Pdf` (also `/PdfCos`) | PDF, on a self-contained PDF object layer |
| `/Pandoc` | Pandoc's JSON document model |
| `/PandocCli` | Every format the `pandoc` program knows, by running it, and Pandoc JSON filters |
| `/Pages`, `/Numbers`, `/Keynote` (also `/IworkCodec`) | Experimental, read-only Keynote, Pages and Numbers |
| `/Markdown` | Markdown as GitHub renders it, and CommonMark; also their typed syntax tree |
| `/Encoding` | Text encoding detection and strict decoding |

The lowercase subpaths (`/csv`, `/ooxml`, `/ooxml/xlsx`, `/pdf/cos` and so on) are deprecated names for the same modules, and go in the next minor version.

## Guides

- [Documents, profiles and conversion](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/guide.md)
- [Formats and the feature support matrix](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/formats.md): [CSV](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/csv.md), [OOXML](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/ooxml.md), [RTF](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/rtf.md), [HTML](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/html.md), [EPUB](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/epub.md), [Jupyter](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/jupyter.md), [PDF](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/pdf.md), [Pandoc JSON](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/pandoc.md), [iWork](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/iwork.md), [Markdown](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/markdown.md)
- [API reference](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/api.md) and [performance](https://github.com/thomasfosterau/effect-document/blob/trunk/packages/core/docs/performance.md)

## License

MIT
