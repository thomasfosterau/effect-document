# EPUB (`/Epub`)

A reader for the books of EPUB 2 and 3, and a writer of EPUB 3. Their pages are HTML, read and written as [`/Html`](html.md) does. It needs the `@thomasfosterau/effect-xml` peer.

## Usage

```ts
import * as Option from "effect/Option";
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Epub from "@thomasfosterau/effect-document/Epub";

declare const docx: Uint8Array;

// a book of a Word file, with a page for each section as well as each chapter
const toBook = Io.convert({
  from: Docx.format,
  to: Epub.makeFormat({ writer: Option.some({ splitLevel: Option.some(2) }) }),
  input: Io.bytes(docx),
});
```

## Reading

The pages are read in the order the book gives them, as one document. A link from one page to another is a link to a place in the document (`#id`), and a note may be in another file than its reference. Where two pages have the same id, the later one's has its file's name before it.

- **Metadata**: `title`, `author` (several with `"; "` between them), `lang`, `identifier`, `description`, `publisher`, `rights`, `keywords`, `created` and `modified`. `cover-image` is the address of the cover's picture, in the media bag.
- **Pictures**: every picture shown is in the media bag. A page that is only a picture is a paragraph with it, and so is a drawing around one, as covers have.
- **Mistakes that books often have**: pages that are no well-formed XML are read as a browser reads them. The package and the container must be XML.

The table of contents is not read, as the headings say what it does. Neither are style sheets, so bold and italics that only a class gives are lost, nor fonts, sound and video.

A book with pages that are encrypted (DRM) fails with `Encrypted`. `limits` are against zip bombs; `maxDepth` and `maxRepeated` are the HTML reader's.

## Writing

Each heading of level 1 starts a new page. `splitLevel` is the lowest level that does, and 0 puts everything on one page. The notes of a page are at its end.

- **Contents**: the headings of levels 1 to 3, as EPUB 3 has them and as EPUB 2 does.
- **Metadata**: a book must have a title, a language, an identifier and the time it was changed. Without them it has its first heading, `und`, a UUID made from its text, and 1980, so the same document is always the same bytes. The reader leaves out the language and the time.
- **Pictures** are files in the book: PNG, JPEG, GIF, SVG and WebP, which every reading system shows. Any other kind, and one that is not in the document, is its alternate text, with an `epub.imageMissing` diagnostic. A cover that can't be written is reported as `epub.coverMissing`.
- **Links** to a place that is not in the document, or to a file outside the book, are kept but are no links, as they would make the book invalid. The reader turns them back.
- **Equations** are MathML, with their TeX in it.
- `css` is a style sheet for all pages.

What a document holds can't run in the book, as with the HTML writer: raw HTML is kept and not shown (`epub.rawNotShown`), and links to scripts are no links (`epub.unsafeAddress`).

## API reference

### `@thomasfosterau/effect-document/Epub`

| Export | Kind | Description |
| --- | --- | --- |
| `format` | const | The EPUB format bundle, for use with `convert`. |
| `makeFormat` | function | Create a format bundle with reader and writer options. |
| `EpubFormatOptions` | interface | `reader` and `writer`. |
| `profile`, `Epub` | const | The EPUB profile, which has the features of HTML's. |
| `epubFeatures` | const | The features the profile allows, as a list. |
| `EpubFeature` | type | The same, as a type. |
| `makeEpubReader` | function | Create an EPUB Reader. |
| `EpubReaderOptions` | schema | `maxDepth`, `maxRepeated` and `limits`. |
| `EpubReader` | class | The reader as a service: `EpubReader.layer` provides the default one, and `EpubReader.layerWith(options)` one with options. |
| `makeEpubWriter` | function | Create an EPUB Writer. |
| `EpubWriterOptions` | schema | `splitLevel`, `css` and `compressionLevel`. |
| `EpubWriter` | class | The writer as a service, with the same two layers. |
| `sniffEpub` | const | The sniffer for `detect`: a ZIP that says it is a book. |
