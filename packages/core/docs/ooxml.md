# Office Open XML (`/Xlsx`, `/Docx`, `/Pptx`)

Office Open XML: readers and writers for Excel workbooks (`Xlsx`), Word documents (`Docx`) and PowerPoint decks (`Pptx`), implemented directly on SpreadsheetML, WordprocessingML and PresentationML. The ZIP container is read and written with [fflate](https://www.npmjs.com/package/fflate).

Each format has its own subpath, such as `import * as Xlsx from "@thomasfosterau/effect-document/Xlsx"`.

## What each format covers

| Format | Profile | Reads and writes |
| --- | --- | --- |
| XLSX | `Spreadsheet` (from `effect-document/Profiles`) | every worksheet; shared and inline strings, numbers, booleans, errors and formulas; column widths (`<cols>`, in characters of the default font), merged ranges (`<mergeCells>`), custom row heights (`SheetRow.height`, in points: a `<row>` whose `customHeight` is set; a height Excel only computed is not kept), hidden rows and columns (`SheetRow.hidden`, `SheetColumn.hidden`), hidden and very hidden worksheets (`Worksheet.visibility`; a workbook opens on its first shown sheet, and one with every sheet hidden is refused) rich shared strings (`CellRichText`: bold, italic, underline, strikethrough and superscript / subscript runs; the runs' own fonts, sizes and colours are not kept) and cell hyperlinks (a `CellRichText` whose one run is a `Link`: a URL through the sheet's `_rels`, a place in the workbook as `#Sheet!A1`, a tooltip as the target's `title`; a link on a cell that holds no text is dropped with an `xlsx.hyperlinkDropped` diagnostic) and cell comments (`Worksheet.comments`, a `CellComment` per commented cell holding a `Comment`: legacy notes in `xl/commentsN.xml` with the VML drawing Excel shows them with, a paragraph per line of text with bold / italic / underline / strikethrough runs and an author; a comment with replies or a resolved mark is Excel's threaded comment, read and written: `xl/threadedComments/threadedCommentN.xml` with a `threadedComment` for the root and each reply (author through `xl/persons/person.xml`, `dT`, `done`, `parentId`), beside the legacy placeholder note Excel keeps for older programs (author `tc={id}`), which the reader ignores. A thread's text is plain, a line per paragraph, so `narrow` to `Xlsx` unwraps bold, italic and other marks inside a thread and reports each; ids are derived from the sheet, cell and place in the thread, so output stays byte-reproducible. Excel keeps a thread flat and ordered by time, so replies to replies are flattened and replies are read back in time order (reported as `xlsx.threadReshaped`), and a comment's initials, or the date of a comment that is no thread, are not written (reported as `xlsx.commentMetadataDropped`). A number whose format shows a day, a month or a year reads as a `CellDate`, in UTC as Excel's dates have no time zone, and a date is written as such a number, `yyyy-mm-dd` with the time when it has one, its column widened to show it unless it has a width; one outside 1900 to 9999 is written as ISO-8601 text (reported as `xlsx.dateOutOfRange`). Times alone, elapsed times and a formula's date stay numbers. Cell and column styles (`style`) are kept: number format, font, background, borders, horizontal and vertical alignment and wrapping, with theme, tinted and indexed colours read as `#RRGGBB`. A style's font says only what differs from the workbook's default one, which is the document's `font` (none for Excel's usual black Calibri 11). The look of a blank cell is written, and read with `blankCells: Option.some(true)`, which gives the borders around empty cells and the far edges of a merged range (its covered cells hold them) as `CellBlank`s; it is off by default because a workbook may have styled far more cells than it uses, which would widen a CSV made from it. A border is written as the Excel line nearest its width. A column's style is not applied to its cells, and diagonal borders and pattern or gradient fills are not kept. A colour that is not hex or `rgb()`, or a font size outside 1 to 409, is left out (reported as `xlsx.styleDropped`), and a date in a format that shows none, or a number in one that shows a date, is written as a date (reported as `xlsx.dateFormatMismatch`). The reader's `cellStyles: Option.some(false)` leaves styles out, so cells stay plain values and converting to CSV reports no styling lost. Its `formatted: Option.some(true)` reads each cell as the text Excel displays (`25.6%` for 0.256, `2 Jan 2024` for a date, a formula's last result), so a CSV made from it shows what Excel does; month and day names are in English whatever the format's locale. Its `cellDates: Option.some(false)` leaves dates as Excel's serial numbers, in the 1900 date system whichever the workbook has. |
| DOCX | `Docx` | paragraphs, headings (by outline level, the paragraph's own or its style's, or by the style's built-in name, `heading 1`, which stays in English in every language of Word; with a bookmark around the whole heading as its id; levels 7 to 9 are read as 6, with a `docx.headingLevel` diagnostic), bookmarked text as a `Span` with the bookmark as its id, runs with bold / italic / underline / strikeout / superscript / subscript / small caps, of their own or from their character style (how a paragraph style looks is not read as emphasis), hyperlinks (a `#name` link goes to the bookmark `name`), equations as TeX (see [Equations](#equations)), bullet and ordered lists (numbered by the paragraph or its style, each with the number Word starts it at, so a list that goes on after other text keeps counting, and its letters, roman numerals and brackets), the characters of Symbol, Wingdings and Webdings (`w:sym`; those of another such font are left out with a diagnostic), block quotes, code blocks and inline code (by the names of their styles, those of Word, LibreOffice and Pandoc, such as `Quote`, `HTML Preformatted` and `Verbatim Char`), horizontal rules (an empty paragraph with a line above or under it, or Word's own shape), footnotes (an endnote is read as one, with a `docx.endnotes` diagnostic), hidden text left out, with a diagnostic, tables with merged cells, column widths (a fraction of the page's text width), column and cell alignment, header rows and a caption (a `Caption`-styled paragraph, or one numbered by a `SEQ Table` field, next to the table, or its `w:tblCaption` title). Pictures are read with their alternate text, title, size (`width` and `height` in `attr.data`) and link: a file in the package goes in the document's media bag, a linked one keeps its address, and a paragraph of pictures next to a caption (a `Caption`-styled paragraph, or one numbered by a `SEQ Figure` field) is a `Figure`. The writer sizes a picture that gives no size by its file, fitted to the page; one the media bag lacks is written as its alternate text (`docx.imageMissing`), an image's other attributes are not written (`docx.imageAttributesSkipped`), and a figure that isn't one paragraph of pictures with one caption is written as its paragraphs (`docx.figureFlattened`). A picture's position, cropping and effects are not kept. The text of a text box, or of a shape with text, goes after the paragraph it is anchored to (in that paragraph's list item or cell), without the box; a SmartArt diagram reads as a list of its text there too, each point's own points under it (`docx.diagramText`). Charts and shapes without text are not read. A cell keeps its shading, borders, vertical alignment and wrapping (`attr.style`), whether it sets them itself or has them from the table or its style; a plain grid of half-point lines is what a table has when its cells say nothing, so a side without a line is a border of width 0. The text formatting a table style gives is not read, and a cell style's font is not written (`docx.cellStyleSkipped`). A table's foot is written as body rows (`docx.tableFoot`). |
| PPTX | `Pptx` | slides of text boxes and placeholders holding paragraphs, headings, bullet / numbered lists and links, and speaker notes. `SlideShow.size` is the size of its slides in points; the writer gives a deck without one PowerPoint's usual size, 16:9 (960 by 540), sizes text and its spacing by the slide, and writes one size a deck, of 72 to 4032 points a side (`pptx.slideSize` reports another). A shape's `geometry` is its place, turn and flip on the slide, whether it gives them itself, takes them from its layout or master, or is in groups that move, scale and turn it; the groups themselves are not kept. The writer gives a deck four layouts (Title Slide, Title and Text, Title Only and Blank) and puts each slide on one by its placeholders: a title without a `geometry`, and the body text or subtitle when nothing else needs room, take their place from the layout, so they move with it and with another template. Any other shape without one goes below the last such shape, as tall as its text, table or picture needs; where a slide has too little room, its pictures and then its text are made smaller (a table is not, so a long one can run off the slide). Text too long for its box is scaled to fit, no lower than a quarter, by an estimate of its length. A hidden slide has `Slide.hidden`, and `Slide.section` names its section, adjacent slides of one name being one section; when only some slides have one, the others are written in a "Default Section", and a section without slides is not read. Text is marked with the language in `Document.meta` (`lang`), or none. A link to another slide of the deck is `#slide-2`, counting from 1. Tables (`TableShape`) keep merged cells, column widths (a fraction of the width of a slide's text), column and cell alignment, a header row and a total row as the foot; a second row of either is written as a body row (`pptx.tableRowsFlattened`), a caption as a text box above the table (`pptx.tableCaption`), and a table's or cell's colours and borders are not kept. Pictures (`Picture`) keep their alternate text (or title) and size (`width` and `height` in `attr.data`, not for one in a group): a file in the package goes in the document's media bag, a linked one keeps its address, and a video or a sound reads as its still image. The writer sizes a picture that gives no size by its file, fitted to the slide, as cropping and effects are not kept; a picture the media bag lacks is written as its alternate text (`pptx.imageMissing`), and its other attributes are not written (`pptx.imageAttributesSkipped`). A SmartArt diagram reads as a text box at its place, listing its text with each point's own points under it (`pptx.diagramText`); its look, its pictures and the text on its arrows are not kept. Charts, embedded objects, audio and video, comments and links on pictures are not read: each kind left out is a `pptx.contentSkipped` diagnostic, as `docx.contentSkipped` is for DOCX. The reader resolves inherited bullets, margins and bold / italic / underline / strike through the shape, layout, master and presentation (`Slide.layout` is the layout's name, in `PptxRead` only). |

Package metadata round-trips through `Document.meta` for all three: `docProps/core.xml` as `title` (`dc:title`), `subject`, `author` (`dc:creator`), `keywords`, `description`, `lastModifiedBy`, `revision`, `category`, `contentStatus`, `lang` (`dc:language`), and `created` / `modified` (W3CDTF strings as written), and `docProps/app.xml`'s `Application` as `creator`; the same keys the PDF format uses, so a conversion carries them. Values are strings; a blank one is not read, and the writers write only non-empty strings, never the current date (a `created` / `modified` that is not W3CDTF is skipped with an `<format>.metadataSkipped` diagnostic). A core-properties part that cannot be parsed is reported as `<format>.metadataUnreadable` and the read goes on.

## Usage

```ts
import * as Effect from "effect/Effect";
import { Document, Io, Profile } from "@thomasfosterau/effect-document";

import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";

const program = Effect.gen(function* () {
  // a workbook: one worksheet of typed cells
  const book = Document.document([
    Document.worksheet("Sales", [[Document.cell.text("North"), Document.cell.number(42000)]]),
  ]);
  const xlsx = yield* Xlsx.makeXlsxWriter().write(Profile.trustAs<Xlsx.SpreadsheetFeature>(book));
  const back = yield* Xlsx.makeXlsxReader().read(xlsx);

  // a Word document
  const letter = Profile.trustAs<Profile.FeaturesOf<typeof Docx.profile>>(
    Document.document([
      Document.header(1, [Document.str("Hello")]),
      Document.para([Document.str("World")]),
    ]),
  );
  const docx = yield* Docx.makeDocxWriter().write(letter);
  return { sheets: back.blocks.length, docx };
});
```

`trustAs` asserts a document's profile without checking it; use a profile's `validate` (or `narrow`) on documents you did not build yourself. Each namespace's `format` plugs into `convert`, and converting between them reports what the target cannot hold: DOCX → PPTX wraps loose prose into a single slide, unless `transform: Option.some(toSlides)` splits it at its headings (see [Slides from prose](guide.md#slides-from-prose)). A missing or malformed part fails with a `DocumentParseError` whose `cause` says which.

Every option is an `Option`: `makeXlsxReader({ maxRows: Option.some(100) })`, and one left out keeps its default.

A password-protected file is read with `password: Option.some(Redacted.make(…))`, and otherwise refused with the code `Encrypted`. That covers what Office has written since 2007, in all three formats; files protected for the holders of certificates, or with RC4, are refused. A file that Office protects only from changes, with a password it knows itself, opens without one. Getting from a password to the key takes Office's 100,000 digests, about a second. What is read is not checked against the file's own integrity code, and the writers don't protect files. A `.xls`, `.doc` or `.ppt` file of Office 97 to 2003 is refused with the code `Unsupported`.

Every reader takes a `limits` option against zip bombs: `maxEntries`, the most zip entries (default 10,000); `maxEntrySize`, the largest uncompressed part read (256 MiB); and `maxTotalSize`, the most uncompressed bytes inflated in total (512 MiB). A limit left out or `none` keeps its default. Parts are inflated only when read, after their declared size is checked, so a zip bomb fails with a `DocumentParseError` whose `code` is `"LimitExceeded"`. The names, defaults and messages are the same as the iWork readers' `limits`.

The XLSX entry also exports its A1-notation helpers (`parseA1`, `parseA1Range`, `toA1`, `indexToCol`, `colToIndex`) and the SpreadsheetML cell codec.

## Templates, shows and single-file XML

The readers take every kind of file that Office saves with these formats: templates (`.xltx`, `.dotx`, `.potx`), slide shows (`.ppsx`), add-ins (`.xlam`), those with macros (`.xlsm`, `.docm`, `.pptm` and so on), and Strict Open XML. Macros are not read, with a `contentSkipped` diagnostic.

The writers' `variant` says what to write: `"xlsx"` or `"xltx"`, `"docx"` or `"dotx"`, and `"pptx"`, `"potx"` or `"ppsx"`.

Word and PowerPoint also save a document as one XML file (Flat OPC, "Word XML Document" in Word's list of types). Both readers take one. With `flat: Option.some(true)` the writers make one, as text.

```ts
import * as Option from "effect/Option";
import * as Docx from "@thomasfosterau/effect-document/Docx";

const template = Docx.makeDocxWriter({ variant: Option.some("dotx") });
const singleFile = Docx.makeDocxWriter({ flat: Option.some(true) });
```

## Equations

The equations of Word and PowerPoint, and those of RTF, are read as `Math`, whose text is TeX, `display` for those on lines of their own, and TeX is written as their equations. An equation in a slide goes with its TeX as text, for apps that show no equations there. The TeX is that of LaTeX with `amsmath` and `amssymb`: fractions, scripts, roots, sums and integrals, functions, brackets, matrices, `cases` and aligned equations, accents and braces, styles of letters, and the names of signs.

- The text that reads back is in one form, whatever it was written as: `{x}^{2}` is `x^2`, and `\dfrac12` is `\frac{1}{2}`.
- A command that is not known is kept as it is written. Word and PowerPoint show its TeX as text, and it reads back as the command.
- Colours, sizes and the spacing between signs are not kept, and neither are equations made with the older Equation Editor, which are embedded objects.

## API reference

The root entry exports the three namespaces `Xlsx`, `Docx` and `Pptx`; each subpath exports one of them flat.

### `@thomasfosterau/effect-document/Xlsx`

| Export | Kind | Description |
| --- | --- | --- |
| `profile` | const | The XLSX (write) profile. |
| `XlsxFormatOptions` | interface | Options for the XLSX format bundle. |
| `makeFormat` | function | Create an XLSX Format bundle with custom reader/writer options. |
| `format` | const | The XLSX format bundle with default options, for use with `convert`. |
| `indexToCol` | function | Convert a 0-indexed column number to letters. |
| `colToIndex` | function | Convert column letters to a 0-indexed column number. |
| `CellRef` | interface | A cell position, 0-indexed (`A1` is `{ col. |
| `AbsoluteCellRef` | interface | A cell reference that may pin its column and/or row with `$` ("$A1", "B$2", "$C$3"). |
| `CellRange` | interface | A rectangular range between two corner references ("A1:B2"); a lone cell is a 1x1 range. |
| `toA1` | function | Render a 0-indexed (col, row) pair as an A1 reference. |
| `a1Cell` | const | A plain A1 reference, as in a SpreadsheetML cell's `r` attribute. |
| `a1AbsoluteCell` | const | An A1 reference with optional `$` markers. |
| `a1Range` | const | An A1 range, "A1:B2", or a single cell. |
| `parseA1` | function | Parse an A1 reference into a 0-indexed (col, row) pair, if it is one |
| `parseA1Absolute` | function | Parse an A1 reference that may carry `$` markers, if it is one |
| `parseA1Range` | function | Parse an A1 range ("A1:B2", "$A$1:$B$2", or a single cell), if it is one |
| `escapeXml` | function | Escape text content for XML |
| `escapeAttr` | function | Escape an attribute value for XML |
| `unescapeXml` | function | Unescape XML text content and attribute values |
| `XmlElement` | interface | A parsed XML element |
| `parseXmlResult` | function | Parse an XML document into its root element, or a `DocumentParseError` that points at the problem (line, column and what was expected). |
| `parseXml` | function | Parse an XML document and return its root element. |
| `findChild` | function | The first direct child with the given local name, if there is one |
| `findChildren` | function | Find all direct children with the given local name |
| `findAll` | function | Find all descendants with the given local name (depth-first, document order) |
| `getAttr` | function | An attribute's value, if set, matching with or without a namespace prefix. |
| `encodeXstring` | function | Encode a string as SpreadsheetML ST_Xstring. |
| `escapeXstring` | function | Escape and ST_Xstring-encode text for a SpreadsheetML element. |
| `SharedStrings` | class | Accumulates the shared strings table while rendering cells. |
| `cellToSpreadsheetMl` | function | Render a cell as a SpreadsheetML `<c>` element body: none for a blank cell, which SpreadsheetML omits entirely. |
| `decodeXstring` | function | Decode SpreadsheetML's `_xHHHH_` escapes (ST_Xstring), which carry characters XML 1.0 can't (control characters, lone surrogates). |
| `collectText` | function | Concatenate all `<t>` descendants of an element (handles rich-text runs), skipping phonetic guides (`<rPh>`), which annotate the base text rather than belong to it. |
| `spreadsheetMlToCell` | function | Convert a parsed SpreadsheetML `<c>` element into a typed cell. |
| `xlsxFeatures` | const | The features the XLSX profile allows, as a list. |
| `Xlsx` | const | What the XLSX writer preserves. |
| `XlsxFeature` | type | The features the XLSX profile allows, as a type. |
| `XlsxRead` | const | What the XLSX reader produces. |
| `XlsxReadFeature` | type | The features of `XlsxRead`, what the XLSX reader produces, as a type. |
| `SpreadsheetFeature` | type | The XLSX reader's features under their old name. |
| `XlsxReaderOptions` | schema | Options for the XLSX reader. |
| `DEFAULT_MAX_CELLS` | const | The default `XlsxReaderOptions.maxCells`. |
| `makeXlsxReader` | function | Create an XLSX Reader with the given options baked in. |
| `sniffXlsx` | const | The XLSX sniffer for `detect`: a zip whose main part is a SpreadsheetML workbook. |
| `XlsxReader` | class | The reader as a service: `XlsxReader.layer` provides the default one, and `XlsxReader.layerWith(options)` one with options. |
| `sanitizeSheetNames` | function | Make sheet names Excel accepts, deterministically. |
| `XlsxWriterOptions` | schema | Options for the XLSX writer: `compressionLevel` and `variant`. |
| `makeXlsxWriter` | function | Create an XLSX Writer with the given options baked in. |
| `XlsxWriter` | class | The writer as a service: `XlsxWriter.layer` provides the default one, and `XlsxWriter.layerWith(options)` one with options. |

### `@thomasfosterau/effect-document/Docx`

| Export | Kind | Description |
| --- | --- | --- |
| `profile` | const | The DOCX profile. |
| `DocxFormatOptions` | interface | Options for the DOCX format bundle. |
| `makeFormat` | function | Create a DOCX Format bundle with custom reader/writer options. |
| `format` | const | The DOCX format bundle with default options, for use with `convert`. |
| `docxFeatures` | const | The features the DOCX profile allows, as a list. |
| `Docx` | const | The DOCX (WordprocessingML) profile. |
| `DocxFeature` | type | The features the DOCX profile allows, as a type. |
| `DocxReaderOptions` | schema | Options for the DOCX reader. |
| `makeDocxReader` | function | Create a DOCX Reader. |
| `sniffDocx` | const | The DOCX sniffer for `detect`: a zip whose main part is a WordprocessingML document. |
| `DocxReader` | class | The reader as a service: `DocxReader.layer` provides the default one, and `DocxReader.layerWith(options)` one with options. |
| `DocxWriterOptions` | schema | Options for the DOCX writer: `compressionLevel`, `variant` and `flat`. |
| `makeDocxWriter` | function | Create a DOCX Writer. |
| `DocxWriter` | class | The writer as a service: `DocxWriter.layer` provides the default one, and `DocxWriter.layerWith(options)` one with options. |

### `@thomasfosterau/effect-document/Pptx`

| Export | Kind | Description |
| --- | --- | --- |
| `profile` | const | The PPTX profile. |
| `PptxFormatOptions` | interface | Options for the PPTX format bundle. |
| `makeFormat` | function | Create a PPTX Format bundle with custom reader/writer options. |
| `format` | const | The PPTX format bundle with default options, for use with `convert`. |
| `pptxFeatures` | const | The features the PPTX profile allows, as a list. |
| `Pptx` | const | The PPTX (PresentationML) profile. |
| `PptxFeature` | type | The features the PPTX profile allows, as a type. |
| `TITLE_PLACEHOLDER_TYPES` | const | The placeholder types whose text is a slide's title, which the reader takes as headers. |
| `PptxRead` | const | What the PPTX reader produces: `Pptx` plus `deck.layout`, the name of a slide's layout. |
| `PptxReadFeature` | type | The features of `PptxRead`, what the PPTX reader produces, as a type. |
| `PptxReaderOptions` | schema | Options for the PPTX reader. |
| `makePptxReader` | function | Create a PPTX Reader. |
| `sniffPptx` | const | The PPTX sniffer for `detect`: a zip whose main part is a PresentationML presentation. |
| `PptxReader` | class | The reader as a service: `PptxReader.layer` provides the default one, and `PptxReader.layerWith(options)` one with options. |
| `PptxWriterOptions` | schema | Options for the PPTX writer: `compressionLevel`, `variant` and `flat`. |
| `makePptxWriter` | function | Create a PPTX Writer. |
| `PptxWriter` | class | The writer as a service: `PptxWriter.layer` provides the default one, and `PptxWriter.layerWith(options)` one with options. |
