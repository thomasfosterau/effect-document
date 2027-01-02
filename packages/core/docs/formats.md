# Formats

Each format is a subpath of this package, kept off the root barrel. The CSV, RTF, Markdown, Jupyter, Office and iWork entries are written on [`@thomasfosterau/effect-parse`](https://www.npmjs.com/package/@thomasfosterau/effect-parse), an optional peer you install to use them. The Office, HTML and EPUB entries need [`@thomasfosterau/effect-xml`](https://www.npmjs.com/package/@thomasfosterau/effect-xml), another optional peer, for XML and HTML. The Office, EPUB, PDF and iWork entries load [fflate](https://www.npmjs.com/package/fflate) (ZIP and DEFLATE), a dependency. The root entry and `/Pandoc` load none of these. Through [`/PandocCli`](pandoc.md#running-pandoc-pandoccli), the `pandoc` program adds every format it knows.

## Feature support

<!-- feature-matrix:start -->

Generated from each format's read and write profiles by `test/integration/feature-matrix.test.ts`; `R` is read, `W` written, `*` on some kinds of node only (an id on a heading, but not on every node), `–` neither.

| Feature | CSV | TSV | XLSX | DOCX | PPTX | RTF | PDF | Pandoc | Markdown | CommonMark | HTML | EPUB | Jupyter | Keynote | Pages | Numbers |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `inline.str` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.space` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.softBreak` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.lineBreak` | – | – | – | RW | RW | RW | R | RW | RW | RW | RW | RW | RW | R | R | – |
| `inline.emph` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.strong` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.underline` | – | – | RW | RW | RW | RW | RW | RW | – | – | RW | RW | – | R | R | R |
| `inline.strikeout` | – | – | RW | RW | RW | RW | RW | RW | RW | – | RW | RW | RW | R | R | R |
| `inline.superscript` | – | – | RW | RW | – | RW | RW | RW | – | – | RW | RW | – | R | R | R |
| `inline.subscript` | – | – | RW | RW | – | RW | RW | RW | – | – | RW | RW | – | R | R | R |
| `inline.smallCaps` | – | – | – | RW | – | RW | – | RW | – | – | RW | RW | – | R | R | R |
| `inline.quoted` | – | – | – | – | – | – | – | RW | – | – | RW | RW | – | – | – | – |
| `inline.cite` | – | – | – | – | – | – | – | RW | – | – | – | – | – | – | – | – |
| `inline.code` | – | – | – | RW | – | – | RW | RW | RW | RW | RW | RW | RW | – | – | – |
| `inline.math` | – | – | – | RW | RW | RW | – | RW | RW | – | RW | RW | RW | – | – | – |
| `inline.rawInline` | – | – | – | – | – | – | – | RW | RW | RW | RW | RW | RW | – | – | – |
| `inline.link` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | R |
| `inline.image` | – | – | – | RW | – | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `inline.note` | – | – | – | RW | – | RW | – | RW | RW | – | RW | RW | RW | – | R | – |
| `inline.span` | – | – | – | RW | – | RW | RW | RW | – | – | RW | RW | – | – | – | – |
| `block.plain` | – | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `block.para` | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `block.lineBlock` | – | – | – | – | – | – | – | RW | – | – | RW | RW | – | – | – | – |
| `block.codeBlock` | – | – | – | RW | – | – | RW | RW | RW | RW | RW | RW | RW | – | – | – |
| `block.rawBlock` | – | – | – | – | – | – | – | RW | RW | RW | RW | RW | RW | – | – | – |
| `block.blockQuote` | – | – | – | RW | – | – | R | RW | RW | RW | RW | RW | RW | – | – | – |
| `block.orderedList` | – | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `block.bulletList` | – | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `block.definitionList` | – | – | – | – | – | – | – | RW | – | – | RW | RW | – | – | – | – |
| `block.header` | – | – | – | RW | RW | RW | RW | RW | RW | RW | RW | RW | RW | R | R | – |
| `block.horizontalRule` | – | – | – | RW | – | – | R | RW | RW | RW | RW | RW | RW | – | – | – |
| `block.figure` | – | – | – | RW | – | – | – | RW | – | – | RW | RW | – | – | – | – |
| `block.div` | – | – | – | – | – | – | – | RW | – | – | RW | RW | RW | – | – | – |
| `block.table` | – | – | – | RW | – | RW | RW | RW | RW | – | RW | RW | RW | R | R | – |
| `sheet.worksheet` | RW | RW | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `sheet.multiple` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `sheet.merges` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `sheet.columns` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `sheet.hidden` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.text` | RW | RW | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.number` | RW | RW | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.boolean` | RW | RW | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.date` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.error` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.blank` | RW | RW | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.formula` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.richText` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `cell.style` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | R |
| `deck.slideShow` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `deck.notes` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `deck.layout` | – | – | – | – | R | – | – | – | – | – | – | – | – | R | – | – |
| `deck.hidden` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `deck.section` | – | – | – | – | RW | – | – | – | – | – | – | – | – | – | – | – |
| `shape.textBox` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `shape.picture` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `shape.table` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `shape.placeholder` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `shape.geometry` | – | – | – | – | RW | – | – | – | – | – | – | – | – | R | – | – |
| `doc.resources` | – | – | – | RW | RW | RW | RW | – | – | – | RW | RW | RW | R | – | – |
| `doc.font` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `review.comments` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `review.threads` | – | – | RW | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `attr.id` | – | – | – | R*W* | – | R*W* | R*W* | RW | – | – | RW | RW | RW | – | – | – |
| `attr.classes` | – | – | – | – | – | – | – | RW | – | – | RW | RW | RW | – | – | – |
| `attr.keyValue` | – | – | R | R*W* | R*W* | R*W* | R*W* | RW | – | – | RW | RW | RW | R* | – | – |
| `attr.style` | – | – | – | R*W* | – | – | – | – | – | – | – | – | – | – | – | – |

<!-- feature-matrix:end -->
