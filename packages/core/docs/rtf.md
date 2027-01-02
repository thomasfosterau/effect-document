# RTF (`/Rtf`)

Rich Text Format: a reader and writer for the `Rtf` profile, paragraphs, headings, lists and tables with links, bookmarks, footnotes, pictures, equations and bold, italic, underlined, struck out, small-caps, superscript and subscript text. Destinations the reader does not model (font and colour tables, stylesheets, headers and footers, `\*` destinations) are skipped, and those that hold content (headers, footers, comments, embedded objects without a picture, shapes without text or a picture, pictures without a file) are reported as `rtf.contentSkipped` diagnostics; `\uN` escapes and their ANSI fallbacks are handled. The text of a text box goes after the paragraph it is anchored in. Equations are `Math`, whose text is TeX, as in DOCX (see [Equations](ooxml.md#equations)); an app that knows nothing of RTF's equations shows none.

## Usage

```ts
import * as Effect from "effect/Effect";
import { Document, Io } from "@thomasfosterau/effect-document";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";

const program = Effect.gen(function* () {
  const doc = yield* Rtf.makeRtfReader().read(Io.text("{\\rtf1\\ansi Hello {\\b bold}\\par}"));
  Document.blocksToText(doc.blocks); // "Hello bold"
  const out = yield* Rtf.makeRtfWriter().write(doc);
  return Io.contentToText(out); // "{\\rtf1\\ansi\\deff0\\fs24\n\\pard Hello {\\b bold}\\par\n}"
});
```

Headings are written as bold, larger paragraphs (RTF has no semantic headings). Because a heading is bold, bold inside one can't be told apart from it: the `Rtf` profile keeps `Strong` out of headings, so `convert` unwraps it there and reports the loss. Use `Rtf.format` with `convert` to move between RTF and the other formats, which reports what it has to drop.

## Character formatting

Every kind of underline (double, dotted, wavy and so on) is an `Underline`, and a double strike is a `Strikeout`. Text moved up or down (`\up`, `\dn`) by at least a fifth of its size is superscript or subscript; less only adjusts its position. Text set to show in capitals (`\caps`) is read as it was typed. Text in Symbol, Wingdings or Webdings, and a `SYMBOL` field, is read as the characters those fonts show; text in any other symbol font as its codes. Italics, small caps and underlines that a heading's style has are the heading's look, as its bold is.

RTF text is superscript or subscript, not both: of one in the other, the inner is kept.

## Links and bookmarks

A `HYPERLINK` field is a link, with its address, the bookmark it goes to (`#name`) and its screen tip; any other field is the text of its result. A bookmark is a span with its name as the id, or the id of the heading it is around. Word's hidden bookmarks (`_GoBack`, `_Toc…`) are kept only where a link goes to them.

Links are written underlined, so an underline inside a link reads as its look: the `Rtf` profile keeps `Underline` out of links, as it keeps `Strong` out of headings.

## Footnotes

The document's properties (`\info`) are in `Document.meta`, with the keys DOCX uses: `title`, `subject`, `author`, `keywords`, `description`, `lastModifiedBy`, `category`, `revision`, `created` and `modified`, and `creator` for the program that wrote the file. RTF's times have no zone and are taken as UTC. Other metadata is not written, and a `created` or `modified` that is not a date is left out with an `rtf.metadataSkipped` diagnostic.

A footnote is a `Note` where its number is in the text, and holds any of the blocks the profile has. An endnote is read as one too, with an `rtf.endnotes` diagnostic, and a footnote in a footnote goes after the paragraph it is in, as Word has none.

## Pictures

A picture is an `Image` where it is anchored, its file in the document's media bag, with its alternate text, its screen tip as the title, and its size (`width` and `height` in `attr.data`), scaled as the document scales it; its cropping and effects are not kept. Files are PNG, JPEG, EMF, WMF and BMP, the last two completed with the headers RTF leaves out. The picture of a shape or embedded object is read the same way. A linked picture (an `INCLUDEPICTURE` field) without a file keeps its address, its text being the alternate text.

The writer sizes a picture that gives no size by its file, fitted to the page. One whose file the media bag lacks (`rtf.imageMissing`), or is of another kind such as GIF or SVG (`rtf.imageFormat`), is written as its alternate text. Of an image with an address only that and the alternate text are written, and of the others no attributes but the size (`rtf.imageAttributesSkipped`).

## Lists

The reader makes lists of the paragraphs Word, LibreOffice and TextEdit number through the list tables (`\ls`, `\ilvl`), and of those WordPad and Word 6 number one by one (`\pn`). It keeps the nesting, the start, and the style and punctuation of the numbers; a list that goes on after other text starts at its next number. A paragraph or table indented to an item continues it. Other number formats (Chinese or Hebrew numerals, `1.1`) are read as ordered lists without a `numberStyle`. A heading that its style numbers stays a heading.

The writer gives each list its own numbering, and each item its number as text too (`\listtext`), for readers without lists. Lists nest nine levels deep, as in Word; deeper ones are written at the ninth.

## Tables

RTF has rows and cells but no table around them, so the reader makes a table of the rows between two paragraphs. It keeps merged cells, tables in cells, header rows (`\trhdr`) as the head, and each column's alignment and width; a paragraph in a style named "caption" directly above a table becomes its caption. Broken tables keep their text: a row without its end mark is still a row, and cells without a row definition are placed in order.

The writer gives every table thin borders, and a column without a width as much as its content needs. RTF has no table foot, so foot rows are written as body rows, with an `rtf.tableFoot` diagnostic.

## API reference

### `@thomasfosterau/effect-document/Rtf`

| Export | Kind | Description |
| --- | --- | --- |
| `profile` | const | The RTF profile. |
| `format` | const | The RTF format bundle, for use with `convert`. |
| `rtfFeatures` | const | The features the RTF profile allows, as a list. |
| `Rtf` | const | The RTF profile. |
| `RtfFeature` | type | The features the RTF profile allows, as a type. |
| `makeRtfReader` | function | Create an RTF Reader. |
| `sniffRtf` | const | The RTF sniffer for `detect`: text that opens with `{\rtf`. |
| `RtfReader` | class | The reader as a service: `RtfReader.layer` provides the default one. |
| `RtfWriterOptions` | schema | Options for the RTF writer. |
| `makeRtfWriter` | function | Create an RTF Writer. |
| `RtfWriter` | class | The writer as a service: `RtfWriter.layer` provides the default one, and `RtfWriter.layerWith(options)` one with options. |
