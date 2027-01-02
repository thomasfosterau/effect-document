# HTML (`/Html`)

A reader for any web page or a part of one, and a writer. It needs the `@thomasfosterau/effect-xml` peer, whose parser builds the same tree from a page that a browser does.

## Usage

```ts
import * as Option from "effect/Option";
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Html from "@thomasfosterau/effect-document/Html";

declare const docx: Uint8Array;

// a page to show a Word file in
const toHtml = Io.convert({ from: Docx.format, to: Html.format, input: Io.bytes(docx) });

// only the content, to put in a page
const fragment = Html.makeHtmlWriter({ fragment: Option.some(true) });
```

## Reading

Elements that say what something is become nodes, and the ones that only lay out a page (`main`, `article`, `center`) give way to what is in them. A `div` or `section` is a `Div`, and a `span` with any attributes a `Span`.

- **Text**: spaces join as they do in a browser. Bold, italics, underlines, strikes, small caps, superscript and subscript are read from a `style` too; its fonts, sizes and colours are not. `mark` is a `Span` with the class `mark`, and `kbd` and `samp` are `Code` with theirs. An inline element around blocks, such as a link around a heading, goes around the text of each.
- **Attributes**: `id`, `class`, `data-*` (without the `data-`), `title`, `lang`, `dir`, `role` and `aria-*` are kept on the nodes that have attributes. An id on any other element, such as a paragraph, is kept on a `Span` or `Div` if a link on the page goes to it.
- **Lists**: a list's start and its kind of numbers. What is wrongly between two items belongs to the first. Terms right after one another share the definitions that follow, as one term with line breaks.
- **Tables**: caption, column widths, alignment and merged cells. The rows at the start that have only `th` cells are the head if there is no `thead`.
- **Notes**: a link to an item of a section of notes (`role="doc-endnotes"`, or the class `footnotes` or `references`), or to an element with the role `doc-footnote`, is a `Note` with its text. Links back to the text are left out. Notes that nothing refers to stay where they are.
- **Equations**: the TeX in `span.math`, in KaTeX's output and in MathML's annotations. MathML without TeX is turned into TeX. Its colours, sizes and `mphantom` are not read.
- **Images**: one that has its file in its address (`data:`) has it in the document's media bag. Others keep their address, and nothing is fetched.
- **Code**: a `pre`'s language is from the class of it or the `code` in it (`language-ts`, `lang-ts`).
- **Metadata**: the title, `lang` (as `language`), and the `meta` elements for the author, description and keywords.

Scripts and style sheets are left out. So are hidden elements, form controls (a check box is ☐ or ☒), drawings, sounds and videos, which are reported as `html.contentSkipped`.

Bytes are in the encoding their byte order mark or `meta` names. A page that names none is UTF-8 if its bytes can be, and windows-1252 if not. Bytes that are no text are reported as `html.undecodableText`.

## Writing

What the writer makes reads back as the same document. Where HTML has no element:

- Equations are MathML, which browsers show without a script, with their TeX in an `annotation`. TeX that isn't understood is shown as it is. With `math: "tex"` they are TeX between `\(` and `\)` or `\[` and `\]` in a `span.math`, where MathJax and KaTeX's auto-render find them.
- Small caps, aligned cells and column widths are styles. Spaces that a browser would join are in a `span` that keeps them, except at the end of a line, where none shows.
- Lines of verse are `div`s in a `div.line-block`.
- Notes are in a section at the end, each with a link back.
- A key of an attribute's `data` is a `data-` attribute, but for the few HTML has itself (`lang`, `title`, `aria-*`). Keys that no attribute can have, and values that are no text, are JSON in `data-attributes`.
- A picture in the media bag is in its `src`, as a `data:` address. One the bag lacks is its alternate text, with an `html.imageMissing` diagnostic.

`css` adds a style sheet to the page.

## Untrusted documents

What a document holds can't run in a page the writer makes:

- Raw HTML is in a `template`, where a browser shows and runs nothing of it (`html.rawNotShown`).
- A `javascript:`, `vbscript:` or `data:` address is in `data-href`, and is no link (`html.unsafeAddress`).
- Event handlers and styles are `data-` attributes.

The reader turns each back into what it was. `unsafe: Option.some(true)` writes them as they are, which is **only for a document you trust**. The reader keeps every address as it is written, so another writer's output may need care.

Any text can be read. A page whose elements nest deeper than 8 times `maxDepth`, or its document deeper than `maxDepth` (128), fails with `LimitExceeded`, and so does one that grows by more than `maxRepeated` elements (1,000,000) because its notes are referred to again and again.

## API reference

### `@thomasfosterau/effect-document/Html`

| Export | Kind | Description |
| --- | --- | --- |
| `format` | const | The HTML format bundle, for use with `convert`. |
| `makeFormat` | function | Create a format bundle with reader and writer options. |
| `HtmlFormatOptions` | interface | `reader` and `writer`. |
| `profile`, `Html` | const | The HTML profile: every prose feature but citations. Smaller than `Profiles.Html`. |
| `htmlFeatures` | const | The features the profile allows, as a list. |
| `HtmlFeature` | type | The same, as a type. |
| `makeHtmlReader` | function | Create an HTML Reader. |
| `HtmlReaderOptions` | schema | `maxDepth` and `maxRepeated`. |
| `HtmlReader` | class | The reader as a service: `HtmlReader.layer` provides the default one, and `HtmlReader.layerWith(options)` one with options. |
| `makeHtmlWriter` | function | Create an HTML Writer. |
| `HtmlWriterOptions` | schema | `fragment`, `css`, `math` and `unsafe`. |
| `HtmlWriter` | class | The writer as a service, with the same two layers. |
| `sniffHtml` | const | The sniffer for `detect`: a doctype, or text that starts with an element. |
