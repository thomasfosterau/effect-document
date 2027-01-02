# PDF (`/Pdf`)

PDF: a reader and writer for the `Pdf` profile, on top of a self-contained PDF object layer (`/PdfCos`), with [fflate](https://www.npmjs.com/package/fflate) for `/FlateDecode`.

## Usage

```ts
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Document, Profile } from "@thomasfosterau/effect-document";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";

const program = Effect.gen(function* () {
  const doc = Profile.trustAs<Pdf.PdfFeature>(
    Document.document([
      Document.header(1, [Document.str("Title")]),
      Document.para([Document.str("Body text.")]),
    ]),
  );
  const pdf = yield* Pdf.makePdfWriter({ pageSize: Option.some("letter") }).write(doc); // Bytes
  const back = yield* Pdf.makePdfReader().read(pdf); // Doc<PdfFeature>
  return Document.blocksToText(back.blocks); // "Title\nBody text."
});
```

**Reading** recovers prose from the page layout: headings (ranked by font size), paragraphs (including ones broken across pages), bullet/ordered/nested lists, code blocks (runs of monospaced lines, indentation kept), bold, italic, underlined and struck out text (by the lines drawn under and through it, or the tags; the line under a link is left out), superscripts and subscripts (smaller text above or below the line, or what the tags shift from it), inline code and links (from link annotations), plus the document information dictionary as metadata (`title`, `author`, `subject`, `keywords`, `creator`, `producer`, and `created` and `modified` as W3CDTF dates) and the document's language as `lang`. A tagged PDF (one with a structure tree, as Word, LibreOffice, Chrome and this package's writer produce) is read from its tags instead: headings at their tagged level, paragraphs, lists (ordered or bulleted by their numbering or labels), code blocks, block quotes and tables (with their head, foot, caption, merged cells and alignments) come from the structure elements, through the file's `/RoleMap`, and only the inline styling still comes from the fonts. As Tagged PDF specifies, only a soft hyphen (U+00AD) at a tagged line end joins a word across lines; a plain hyphen there is text, and the space after it is kept. The reader falls back to the layout when the tree is missing, unreadable, or owns less than 98% of the visible text; there, a heading whose text is a bookmark's title takes its level from the outline's depth, and the rest are ranked by size. It handles simple and composite (Type 0) fonts, `/ToUnicode` CMaps, standard and custom encodings, `/ActualText`, Form XObjects and rotated pages. Vertical writing is read down its columns, from right to left. Text that runs in another direction than the rest of its page, such as the labels of an axis, makes paragraphs of its own; `rotatedText: Option.some("skip")` leaves it out, as it may be a watermark. Rotated text that the file marks as an artifact is always left out. Hebrew and Arabic are read in their logical order, whichever way the file shows them. An untagged page is read in the order the file shows its text, which is right for almost all files; `readingOrder: Option.some("layout")` reads it by the places of its lines instead, one column after another, for a file whose columns come out mixed. The running headers, footers and page numbers of an untagged file are left out and listed in a `pdf.pageFurniture` diagnostic: what repeats at the same height of three pages (or of both, in a file of two) near their top or bottom edge, a number that goes up with the page, and what the file marks as an artifact there. `pageFurniture: Option.some("read")` reads them. The text that annotations show over the page is read with it: the values of form fields, each on the line it is filled in on (or where the tags have it), then text boxes and stamps; `annotations: Option.some("skip")` leaves it out. A note that only opens in a window of its own is not read. Text in layers (optional content) that are hidden when the file is opened is left out and counted in a `pdf.hiddenLayers` diagnostic, unless `hiddenLayers: Option.some("read")` asks for it. A font without a `/ToUnicode` map is read through the font program the file embeds (its built-in encoding, character map or glyph names), the predefined CMaps of the older Chinese, Japanese and Korean character sets (through the platform's `TextDecoder`), or the known glyph order of Arial, Times New Roman and Courier New. Characters that none of these give a text for are left out and counted in a `pdf.unreadableText` diagnostic; among them are ideographs a font selects by their CIDs alone, as Adobe's large tables of those are not included. Damaged files are repaired by scanning for objects, and a cut-short compressed stream is read as far as it goes. An encrypted file that opens without a password, as most do (they are only marked as not to be printed or copied from), is read like any other; what its owner allows is for the app to respect. One that needs a password, its user's or its owner's, is read with `password: Option.some(Redacted.make(…))`, and otherwise refused with the code `Encrypted`, as are files protected for the holders of certificates.

**Pictures** become `Image` nodes with their files in the document's media bag: JPEG and JPEG 2000 data as it is, fax (CCITT) data as a TIFF, and everything else as a PNG, transparent where the image's mask says. In a tagged file they go where the tags have them, with their alternate text (`/Alt`). In another one each is a paragraph at its height among the text, those beside each other in one, and none parts a paragraph. Their `width` and `height` are the size they are drawn at. Images that belong to the page rather than to its text are left out and counted in a `pdf.pageDecoration` diagnostic: one at the same place of three pages (a logo), one that lies under a page of text (a background, or the scan that the text was recognised from) and one thinner than three points; `pageFurniture: Option.some("read")` reads them. What the file marks as an artifact is always left out. JBIG2 data and the colour spaces of spot colours (`Separation`, `DeviceN`) are not read, which a `pdf.unreadableImages` diagnostic reports, as it does damaged images and those past the limits. A JPEG can't be transparent, so one with a mask is read without it (`pdf.imagesWithoutMask`). A stencil mask is black, as the colour it is painted in is not followed. Drawings made of lines and shapes are not images, and are not read. `images: Option.some("skip")` leaves out all pictures and the work of reading them.

**Links within a document** become `Link`s to `#id`, and the place each leads to gets that id: the heading there, or an empty `Span` before the text or picture that is nearest. The id is the destination's name, or `page-3` and the like for a place without one. A heading also gets the name that the file has for it when no link leads there. A link to a place in another file becomes an address such as `other.pdf#page=3`, and one that leads nowhere is read as text.

**Scanned pages** (images with no text layer) read as their pictures alone unless you give the reader an OCR engine, whose words are then read instead of the image they are in. Either way, the pages left without text are listed in the document's `pagesWithoutText` metadata (1-based page numbers). No engine is bundled: implement `OcrEngineShape` over the one you use (Tesseract.js, a cloud OCR API, …) and pass it as `ocr`, or provide it as the `OcrEngine` service and use `PdfReader.layerWithOcr()`:

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";

declare const myEngine: Pdf.OcrEngineShape; // recognize(image) => Effect<ReadonlyArray<OcrWord>, OcrError>

const reader = Pdf.makePdfReader({ ocr: Option.some(myEngine) });
// or, as a service:
const ReaderLive = Pdf.PdfReader.layerWithOcr().pipe(
  Layer.provide(Layer.succeed(Pdf.OcrEngine, myEngine)),
);
```

The engine is called once for each image a textless page paints, in painting order, and never for pages that have text. It gets the image as the PDF stores it. JPEG, JPEG 2000, CCITT fax and JBIG2 data arrive still encoded (`_tag: "Encoded"`, with the codec's `parameters` and any JBIG2 `globals`). Other images arrive as decoded gray, RGB or CMYK samples (`_tag: "Samples"`). Images in other colour spaces (indexed, separation, …) are skipped. The engine returns words with pixel boxes (origin at the top-left), which the reader places on the page and lays out like any other text. An `OcrError` fails the read with a `DocumentParseError` naming the page.

**Writing** typesets a document onto pages (headings are bold, so `PdfWrite` keeps `Strong` out of headings, and `convert` unwraps it there with a loss entry): word-wrapped paragraphs, headings, nested lists, tables, code blocks, block quotes, rules, bold/italic/underline/strikeout, superscripts, subscripts, inline code and clickable links. Unless you supply fonts, it uses the standard 14 (Helvetica, Courier) with WinAnsiEncoding, so nothing is embedded; characters outside WinAnsiEncoding (Greek, Cyrillic, Chinese, Japanese, Korean, most symbols) are written as `?`, and a `pdf.charactersReplaced` diagnostic says how many and which.

A table gets columns as wide as its `colSpecs` say, or as their text needs; one too wide for the page is set in smaller text, down to half the usual size, and then breaks its words. A row stays on one page if it takes no more than half of it, and the table's head is shown again on each page, as decoration that a reader skips. Columns' widths are not read back, and an untagged file's tables are read as lines of text.

**Pictures** are drawn in the line they are in, standing on its baseline, from a file in the document's media bag or a `data:` address. JPEG and JPEG 2000 files go in as they are, and PNGs without loss, transparency included. Their `width` and `height` set their size, or else the file's own size does, at 96 pixels to the inch if it records no resolution; one too large for the page or its column of a table is made smaller. The alternate text is in the tags (`/Figure` with `/Alt`). Other pictures, such as a GIF, an SVG or one that the document only has a web address for, are written as their alternate text, which a `pdf.imagesAsText` diagnostic reports: nothing is fetched. A file used many times is written once.

**Links to an id** (`#id`) go to the heading or the span that has it, which the file records as a named destination, so `report.pdf#id` opens there too. Other ids are not kept. A link to an id that the document lacks is written as the address it is.

**Fonts** for other text are yours to supply, as the bytes of TrueType or OpenType files (`.ttf`, `.otf`, or the first font of a `.ttc`); none is bundled:

```ts
import * as Option from "effect/Option";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";

declare const sans: Uint8Array;
declare const sansBold: Uint8Array;
declare const japanese: Uint8Array;
declare const mono: Uint8Array;

const writer = Pdf.makePdfWriter({
  fonts: Option.some({
    text: Option.some([{ regular: sans, bold: Option.some(sansBold) }, { regular: japanese }]),
    mono: Option.some([{ regular: mono }]),
  }),
});
```

Each character is set in the first family that has it: those given for its kind of text (`text` for headings and prose, `mono` for code), then the standard font, then those given for the other kind, and only then `?`. A family needs just its `regular` file: bold is then drawn with thicker outlines, and italic slanted. Only the glyphs used are embedded, with a `/ToUnicode` map so the text can be copied, searched and read back. Lines of Chinese and Japanese end between characters, keeping closing punctuation off the start of a line.

A write fails with a `DocumentWriteError` when a file is not a font it can use (WOFF, bitmap-only and CFF2 fonts are not) or its `OS/2` table forbids embedding; a font that may only be embedded whole is. A variable font is set in its default instance. Characters are set one by one, left to right, with no kerning or ligatures, so text in scripts that join, reorder or run right to left (Arabic, Hebrew, Indic scripts) comes out wrong to read, though it still copies and reads back; a `pdf.textNotShaped` diagnostic reports it.

The output is a tagged PDF: a structure tree (`/StructTreeRoot`) records each heading (`H1`–`H6`), paragraph (`P`), list (`L` / `LI` / `Lbl` / `LBody`, with its numbering), code block (`Code`), block quote and link, and marks the text each owns, so screen readers and other tools see the document's structure; rules, underlines and quote bars are marked as artifacts. Of the metadata, the keys that are read are written (`producer` is always this package), `lang` as the catalog's `/Lang`; a `created` or `modified` that is not a date is left out with a `pdf.metadataSkipped` diagnostic. The headings also become the document outline (bookmarks), nested by level, each going to its heading.

The object layer is on its own subpath, for working with PDF structure directly:

```ts
import { PdfFile, rewritePdf } from "@thomasfosterau/effect-document/PdfCos";

declare const data: Uint8Array;
const file = PdfFile.open(data); // xref tables and streams, object streams, incremental updates, repair
file.pages().length;
file.lookupDict(file.catalog, "Pages"); // Option<PdfDict>
const saved = rewritePdf(file); // re-serialize (optionally with replaced objects)
```

`lookup` and `resolve` return `null` for an entry that is absent, which PDF makes equivalent to one that is null; the typed lookups (`lookupDict`, `lookupArray`, `lookupNumber`, `lookupName`) return an `Option`.

The object layer is synchronous and throws: `PdfSyntaxError` (with the byte `offset`, and `code: Option.some("LimitExceeded")` when arrays and dictionaries nest deeper than `MAX_OBJECT_NESTING`), `PdfFilterError` (with the `filter`, and `code: Option.some("LimitExceeded")` when a stream decodes past the `PdfLimits` given to `PdfFile.open`) and `PdfEncryptedError`. The reader and writer turn those into a `DocumentParseError` / `DocumentWriteError` in the error channel.

## API reference

### `@thomasfosterau/effect-document/Pdf`

| Export | Kind | Description |
| --- | --- | --- |
| `decodeTextString` | function | Decode a text string. |
| `glyphToUnicode` | function | The Unicode text for a glyph name, if it has one. |
| `PageImage` | interface | An image the page paints: an Image XObject drawn with `Do`, or an inline image. |
| `PageLink` | interface | A link annotation: to an address, or to a place in the file. |
| `PageRule` | interface | A line that a page draws from side to side. |
| `TextLines` | interface | Whether text is underlined or struck out. |
| `LinkTarget` | interface | A place in the file that a link leads to, or that the file has a name for. |
| `Anchor` | interface | The id of a target that begins at a glyph, and whether a link leads to it. |
| `PageText` | interface | A page's positioned text, links and images. |
| `TextGlyph` | interface | A shown glyph, positioned on the page (origin bottom-left, y up). |
| `extractPageText` | function | Extract the positioned text of one page. |
| `Glyph` | interface | One decoded character code. |
| `PdfFont` | interface | A font, as text extraction needs it. |
| `loadFont` | function | Load a font dictionary for text extraction. |
| `layoutBlocks` | function | Infer prose blocks from the text of a document's pages. |
| `profile` | const | The PDF profile. |
| `format` | const | The PDF format bundle, for use with `convert`. |
| `pdfFeatures` | const | The features the PDF profile allows, as a list. |
| `Pdf` | const | The PDF profile. |
| `PdfFeature` | type | The features the PDF profile allows, as a type. |
| `PdfWrite` | const | What the PDF writer preserves through `read(write(doc))`. |
| `PdfWriteFeature` | type | The features of `PdfWrite`, what the PDF writer accepts, as a type. |
| `pdfBytes` | function | PDF bytes from content; text is taken one byte per character (Latin-1). |
| `readMeta` | function | The document information dictionary and the language as metadata. |
| `openPdf` | function | Open a PDF, failing with a `DocumentParseError` if it can't be read or its password is missing. |
| `readPages` | function | The positioned text of every page. |
| `pagesWithoutText` | function | The 1-based numbers of the pages that paint images but have no text. |
| `PdfReaderOptions` | schema | Options for the PDF reader: the decompression, repeated-work and nesting-depth limits, and the OCR engine. |
| `PdfLimits` | schema | Limits against hostile files: stream size, total size, filters per stream and repeated work. |
| `ResolvedPdfLimits` | type | `PdfLimits` with every limit filled in. |
| `DEFAULT_PDF_LIMITS` | const | The default `PdfLimits`: 256 MiB a stream, 512 MiB in total, 8 filters, 10 million repeated operators and characters. |
| `makePdfReader` | function | Create a PDF Reader. |
| `sniffPdf` | const | The PDF sniffer for `detect`: the `%PDF-` header in the first kilobyte. |
| `PdfReader` | class | The reader as a service: `PdfReader.layer` provides the default one, and `PdfReader.layerWith(options)` one with options. `layerWithOcr(options)` needs an `OcrEngine` and reads scanned pages with it. |
| `OcrError` | class | An OCR engine could not recognise an image: why, and the engine's own failure if any. |
| `OcrCodec` | type | The image codecs passed to an `OcrEngine` still encoded. |
| `OcrEncodedImage` | interface | An image in a codec the PDF reader does not decode, passed through as the file stores it. |
| `OcrSampledImage` | interface | An image as decoded samples. |
| `OcrImage` | type | An image for an `OcrEngine`, either still encoded or as samples. |
| `OcrWord` | interface | A recognised word and its bounding box, in the image's pixels with the origin at the top-left. |
| `OcrEngineShape` | interface | An OCR engine: recognises the words in an image, in reading order. |
| `OcrEngine` | const | The Context tag for the OCR engine the PDF reader uses on scanned pages. |
| `toOcrImage` | function | A page image as an `OcrImage`, or none when it can't be given to an engine. |
| `ocrGlyphs` | function | Recognised words as page glyphs, one per line of text. |
| `PAGE_SIZES` | const | Page sizes in points. |
| `PdfWriterOptions` | schema | Options for the PDF writer. |
| `PdfFonts` | schema | The font files to embed: families for prose and for code, in order of preference. |
| `PdfFontFamily` | schema | A font family: its regular file, and optional bold, italic and bold italic ones. |
| `PdfFontError` | class | A font file the writer can't use, or may not embed: the `cause` of the `DocumentWriteError`. |
| `renderPdf` | function | Render a PDF-profile document to PDF bytes. |
| `makePdfWriter` | function | Create a PDF Writer. |
| `PdfWriter` | class | The writer as a service: `PdfWriter.layer` provides the default one, and `PdfWriter.layerWith(options)` one with options. |

### `@thomasfosterau/effect-document/PdfCos`

| Export | Kind | Description |
| --- | --- | --- |
| `PdfString` | interface | A PDF string. |
| `PdfName` | interface | A PDF name (`/Type`), with `#xx` escapes decoded. |
| `PdfArray` | interface | A PDF array. |
| `PdfDict` | interface | A PDF dictionary. |
| `PdfStream` | interface | A PDF stream. |
| `PdfRef` | interface | An indirect reference (`12 0 R`). |
| `PdfObject` | type | Any PDF object. |
| `pdfString` | function | A PDF string object from raw bytes, written in hex (`<…>`) when `hex` is set. |
| `pdfLatin1` | function | A string from a JavaScript string's code units, one byte each (Latin-1). |
| `pdfTextString` | function | A text string (§7.9.2.2). |
| `pdfName` | function | A PDF name object (`/Name`). |
| `pdfArray` | function | A PDF array object. |
| `pdfRef` | function | An indirect reference (`num gen R`) to object `num`, generation `gen` (default 0). |
| `pdfDict` | function | A dictionary from a record; `undefined` values are left out. |
| `pdfStream` | function | A PDF stream object. |
| `isString` | function | Whether an object is a PDF string. |
| `isName` | function | Whether an object is a PDF name, and (when given) that name. |
| `isArray` | function | Whether an object is a PDF array. |
| `isDict` | function | Whether an object is a PDF dictionary. |
| `isStream` | function | Whether an object is a PDF stream. |
| `isRef` | function | Whether an object is an indirect reference. |
| `dictOf` | function | The dictionary of a dictionary or a stream. |
| `bytesToLatin1` | function | Decode a string's bytes one byte per character (Latin-1). |
| `latin1ToBytes` | const | A string's characters as bytes, one byte per character (Latin-1; higher code points are truncated). |
| `PdfSyntaxError` | class | A syntax error at a byte offset in the input. |
| `isWhitespace` | function | Whether a byte is PDF white-space (NUL, tab, LF, FF, CR or space). |
| `Keyword` | interface | A bare keyword. |
| `Token` | type | A lexical token. |
| `Lexer` | class | A cursor over PDF bytes. |
| `LengthResolver` | type | Resolves an indirect `/Length` while reading a stream. |
| `isKeyword` | function | Whether a parsed item is a bare keyword (`obj`, `R`, an operator) rather than an object. |
| `indexOf` | function | Find a byte sequence at or after `from`. |
| `lastIndexOf` | function | Find a byte sequence at or before `from`, searching backwards. |
| `ascii` | function | A string's character codes as a byte array. |
| `IndirectObject` | interface | An indirect object (`num gen obj … endobj`). |
| `MAX_OBJECT_NESTING` | const | How deeply arrays and dictionaries may nest in one object. |
| `Parser` | class | Reads PDF objects from a lexer. |
| `parseObject` | function | Parse a single object from bytes (e.g. |
| `Operation` | interface | One content-stream operation. |
| `parseContentStream` | function | Tokenize a content stream into operations (§7.8.2). |
| `PdfFilterError` | class | A stream could not be decoded, or decodes past a limit. |
| `PdfLimits` | schema | Limits against hostile files: stream size, total size, filters per stream and repeated work. |
| `ResolvedPdfLimits` | type | `PdfLimits` with every limit filled in. |
| `DEFAULT_PDF_LIMITS` | const | The default `PdfLimits`: 256 MiB a stream, 512 MiB in total, 8 filters, 10 million repeated operators and characters. |
| `IMAGE_FILTERS` | const | Filters whose output is an encoded image, left for the caller. |
| `flateEncode` | function | Deflate data for a FlateDecode stream. |
| `applyFilter` | function | Apply one named filter. |
| `Decoded` | interface | The result of decoding a stream. |
| `decodeFilters` | function | Decode a stream's data through its `/Filter` chain. |
| `XrefEntry` | type | Where an indirect object lives. |
| `PdfPage` | interface | A page of the document, with its inherited attributes resolved. |
| `PdfFile` | class | A parsed PDF file. |
| `serializeObject` | function | Render an object as PDF syntax. |
| `flateStream` | function | A stream whose data is Flate-compressed (unless compression would not help). |
| `TrailerOptions` | interface | Options for the file trailer. |
| `serializeFile` | function | Write a complete file from numbered objects. |
| `PdfBuilder` | class | Assembles a new PDF file from indirect objects. |
| `fileId` | function | A trailer `/ID`. |
| `PdfEncryptedError` | class | An operation that cannot handle an encrypted file was given one, or one that its password does not open. |
| `rewritePdf` | function | Save a parsed file as a new, self-contained PDF. |
