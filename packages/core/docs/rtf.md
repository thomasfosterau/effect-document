# RTF (`/rtf`)

Rich Text Format: a reader and writer for the `Rtf` profile, paragraphs, headings and tables with bold, italic, underline and strikeout runs. Destinations the reader does not model (font and colour tables, stylesheets, pictures, headers and footers, `\*` destinations) are skipped, and those that hold content (headers, footers, footnotes, comments, pictures, embedded objects, shapes without text, equations) are reported as `rtf.contentSkipped` diagnostics; `\uN` escapes and their ANSI fallbacks are handled. The text of a text box goes after the paragraph it is anchored in.

## Usage

```ts
import * as Effect from "effect/Effect";
import { blocksToText, contentToText, text } from "@thomasfosterau/effect-document";
import * as Rtf from "@thomasfosterau/effect-document/rtf";

const program = Effect.gen(function* () {
  const doc = yield* Rtf.makeRtfReader().read(text("{\\rtf1\\ansi Hello {\\b bold}\\par}"));
  blocksToText(doc.blocks); // "Hello bold"
  const out = yield* Rtf.makeRtfWriter().write(doc);
  return contentToText(out); // "{\\rtf1\\ansi\\deff0\\fs24\n\\pard Hello {\\b bold}\\par\n}"
});
```

Headings are written as bold, larger paragraphs (RTF has no semantic headings). Because a heading is bold, bold inside one can't be told apart from it: the `Rtf` profile keeps `Strong` out of headings, so `convert` unwraps it there and reports the loss. Use `Rtf.format` with `convert` to move between RTF and the other formats: DOCX → RTF reports the links and lists it has to drop.

## Tables

RTF has rows and cells but no table around them, so the reader makes a table of the rows between two paragraphs. It keeps merged cells, tables in cells, header rows (`\trhdr`) as the head, and each column's alignment and width; a paragraph in a style named "caption" directly above a table becomes its caption. Broken tables keep their text: a row without its end mark is still a row, and cells without a row definition are placed in order.

The writer gives every table thin borders, and a column without a width as much as its content needs. RTF has no table foot, so foot rows are written as body rows, with an `rtf.tableFoot` diagnostic.

## API reference

### `@thomasfosterau/effect-document/rtf`

| Export | Kind | Description |
| --- | --- | --- |
| `profile` | const | The RTF profile. |
| `format` | const | The RTF format bundle, for use with `convert`. |
| `rtfFeatures` | const | The features the RTF profile allows, as a list. |
| `Rtf` | const | The RTF profile. |
| `RtfFeature` | type | The features the RTF profile allows, as a type. |
| `makeRtfReader` | function | Create an RTF Reader. |
| `sniffRtf` | const | The RTF sniffer for `detect`: text that opens with `{\rtf`. |
| `RtfReaderTag` | const | The Context tag for the RTF reader, so a program can depend on an RTF reader and have one provided. |
| `RtfReaderLive` | const | A Layer providing the default RTF reader for `RtfReaderTag`. |
| `RtfWriterOptions` | interface | Options for the RTF writer. |
| `makeRtfWriter` | function | Create an RTF Writer. |
| `RtfWriterTag` | const | The Context tag for the RTF writer, so a program can depend on an RTF writer and have one provided. |
| `RtfWriterLive` | const | A Layer providing the default RTF writer for `RtfWriterTag`. |
