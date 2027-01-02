# @thomasfosterau/effect-document

## 0.12.0

### Minor Changes

- [#468](https://github.com/thomasfosterau/effect-document/pull/468) [`f88a4a8`](https://github.com/thomasfosterau/effect-document/commit/f88a4a85475c9534a3d0a9661386f45f94dcfe4d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** a date cell (`CellDate`, `cell.date`) holds an Effect `DateTime.Utc`, not a JavaScript `Date`, and `dateSerial` takes one. A spreadsheet's dates have no time zone: the value's UTC fields are what the cell shows. Build one with `DateTime.makeUnsafe("2026-06-30")`, and get a `Date` back with `DateTime.toDateUtc`. The JSON form is the same ISO 8601 text, but text that is no date now fails to decode, where it used to give an invalid `Date`.

  An XLSX cell with an ISO 8601 date and no time zone (`t="d"`) reads as written. It used to be read in the time zone of the computer, and so could be hours or a day off.

- [#478](https://github.com/thomasfosterau/effect-document/pull/478) [`6ca1122`](https://github.com/thomasfosterau/effect-document/commit/6ca1122bd182931285fbdb560dacb0370a009050) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader reads the bold, italics, underline, strikeout, small caps and superscript a character style gives (Word's `Strong` and `Emphasis`, for example), and double strikethrough, which were lost. Text Word hides was read as if it were shown; it is now left out, with a `docx.contentSkipped` diagnostic.

- [#490](https://github.com/thomasfosterau/effect-document/pull/490) [`0f39063`](https://github.com/thomasfosterau/effect-document/commit/0f39063f673c6777581455540c3a9fd638da20aa) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Word's equations are read and written. They were left out with a diagnostic, and a document's `Math` was dropped on the way to DOCX. An equation is TeX in `Math`, and Word's own equation in the file, and `inline.math` joins the `Docx` profile. The TeX reads back in one form (`{x}^{2}` as `x^2`), and a command that is not known is kept as text.

- [#482](https://github.com/thomasfosterau/effect-document/pull/482) [`bd98129`](https://github.com/thomasfosterau/effect-document/commit/bd981296e12322508fdbe896a1b60d4887f23ab6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX profile holds block quotes, horizontal rules and inline code, so converting to Word keeps them where it flattened or dropped them and reported a loss. The reader finds quotes and code by the names of their styles, in Word, LibreOffice and Pandoc files, and lines of code that follow each other are one block.

- [#454](https://github.com/thomasfosterau/effect-document/pull/454) [`f8a3c29`](https://github.com/thomasfosterau/effect-document/commit/f8a3c29c6dd201508b87a6cb8bd0afd2ba1bd703) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader finds headings and lists through the document's styles, and numbers lists as Word does.

  - Headings are found by outline level, the paragraph's own or its style's, and by the style's built-in name, so a document made in German or French Word keeps its headings. Before, only the English style ids `Heading1` to `Heading6` were known. Levels 7 to 9 are read as level 6, with a `docx.headingLevel` diagnostic.
  - A paragraph whose style puts it in a list (`List Bullet`, `List Number 2`) is a list item.
  - A list that goes on after other text starts at its next number, not at 1, and a definition that takes its levels from a list style, or a list that changes one, is followed.
  - Ordered lists keep their `numberStyle` and `numberDelim`, read and written. Decimal numbers with a full stop leave both unset.

  The DOCX writer gives a nested ordered list its `start` at its own level. Word ignored it before, and could go on counting from an earlier list.

- [#452](https://github.com/thomasfosterau/effect-document/pull/452) [`7c3b6e9`](https://github.com/thomasfosterau/effect-document/commit/7c3b6e9e24b39d263bea741cc73d8561dd7a3a65) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the optional peer `@thomasfosterau/effect-parse` is now `^0.11.0` (was `^0.6.2`), and the peer `effect` is `^4.2.0` (was `^4.1.5`). The package now installs beside the current effect-xml and effect-rdf, which need effect-parse 0.7 or later. To upgrade, move both peers. `Markdown.parse` fails with effect-parse's `ParseError`, whose `cause` and `description` are now `Option`s: read the limit with `Option.map(error.cause, (cause) => cause.limit)`.

- [#496](https://github.com/thomasfosterau/effect-document/pull/496) [`0ef1110`](https://github.com/thomasfosterau/effect-document/commit/0ef1110abd70681a46ec866c31b72a4031aaf155) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A reader for EPUB 2 and 3 books and a writer of EPUB 3, on `/Epub`, which needs the `@thomasfosterau/effect-xml` peer. A book is read as one document, with the links between its pages and the notes in other files, its pictures, its cover and its metadata. The writer makes a page for each chapter and a table of contents.

  The HTML reader also knows notes by their `epub:type`.

- [#492](https://github.com/thomasfosterau/effect-document/pull/492) [`99ee056`](https://github.com/thomasfosterau/effect-document/commit/99ee0569d503fd0fd229712e997a9dfbee067522) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A reader and a writer for HTML, on `/Html`, which needs the `@thomasfosterau/effect-xml` peer. The reader takes any page as browsers do, and the writer's pages are safe to show whatever the document holds, unless `unsafe` is on.

- [#494](https://github.com/thomasfosterau/effect-document/pull/494) [`3af260a`](https://github.com/thomasfosterau/effect-document/commit/3af260a10ab80ced11cd9be40f94c24f4b5ca19c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A reader and a writer for Jupyter notebooks, on `/Jupyter`, which needs the `@thomasfosterau/effect-parse` peer. Each cell is a `Div` with its metadata, as Pandoc has it, with its Markdown read and its outputs in it, and the writer makes the notebook back from them.

- [#457](https://github.com/thomasfosterau/effect-document/pull/457) [`9ac247e`](https://github.com/thomasfosterau/effect-document/commit/9ac247e4f6373f81cb34773da29b35bf3af421db) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/Markdown` is a format: `convert` reads and writes Markdown as GitHub renders it (`Markdown.format`) and CommonMark (`Markdown.commonmarkFormat`).

  - The reader takes tables, strikeout, task lists, footnotes and maths, resolves reference links, and keeps HTML as raw HTML or, with `html: Option.some(false)`, as text. `maxDepth`, `maxLength` and `maxRepeated` bound what an untrusted document can cost.
  - What the writer makes reads back as the same document, with text that looks like markup escaped. What Markdown has no form for, such as merged cells, is reported.
  - `sniffMarkdown` lets `detect` recognise Markdown.

  The syntax tree and `Markdown.parse` are unchanged, and the built-in `Profiles.Markdown` still allows more than either dialect.

- [#493](https://github.com/thomasfosterau/effect-document/pull/493) [`97d4066`](https://github.com/thomasfosterau/effect-document/commit/97d40663cf5029cad2c6c15f01509597b37e9c40) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - HTML pages have equations as MathML, which browsers show without a script, with their TeX in it; the `math` option set to `"tex"` writes the TeX alone. The reader turns MathML that has no TeX with it into TeX.

- [#474](https://github.com/thomasfosterau/effect-document/pull/474) [`98e7260`](https://github.com/thomasfosterau/effect-document/commit/98e726047972630eb78008792a687c5421d2ce36) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `narrow` and `convert` keep more of what a target has no node for. Footnotes, which were dropped, go to the end of the document as a numbered list (`[1]`), or after the word in brackets where the target has notes but not there, or in a cell or slide. The lines of a line block, a code block or a raw block that becomes a paragraph stay lines; a line block's ran together. A heading that becomes a paragraph is bold. The loss entry for a note is now `converted`.

- [#495](https://github.com/thomasfosterau/effect-document/pull/495) [`16b882d`](https://github.com/thomasfosterau/effect-document/commit/16b882d5d2c1d4a444d22d30e70a388a579ff157) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Office templates and slide shows, and files that are one XML file. The writers of `/Xlsx`, `/Docx` and `/Pptx` take `variant`, for `.xltx`, `.dotx`, `.potx` and `.ppsx`, and those of `/Docx` and `/Pptx` take `flat`, for Flat OPC, which their readers now read. The readers take Excel's add-ins, read the lengths of Strict files that name their unit, and report macros as left out.

- [#470](https://github.com/thomasfosterau/effect-document/pull/470) [`ecaa2f2`](https://github.com/thomasfosterau/effect-document/commit/ecaa2f28a0a8cda9fb70d2c57a5247025b3dc25a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the XLSX, DOCX and PPTX entries read XML with [`@thomasfosterau/effect-xml`](https://www.npmjs.com/package/@thomasfosterau/effect-xml), a new optional peer. Install it beside `@thomasfosterau/effect-parse` when you use them: `pnpm add @thomasfosterau/effect-xml`.

  Reading is stricter, as XML requires. A file with an undeclared entity, a reference to a character XML forbids, or a raw control character now fails with a `DocumentParseError` that says where, as it is not well-formed XML. A literal line break or tab in an attribute reads as a space, and a carriage return in text as a line feed. Entities a file declares are never expanded: a reference to one fails.

- [#484](https://github.com/thomasfosterau/effect-document/pull/484) [`28ec9a7`](https://github.com/thomasfosterau/effect-document/commit/28ec9a73835ccef5c403f220e4199e18d988575c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX, XLSX and PPTX readers open password-protected files, as Office has written them since 2007: `password: Option.some(Redacted.make("…"))`. A file that Office protects only from changes opens without one. A `.doc`, `.xls` or `.ppt` file of Office 97 to 2003 now fails with the code `Unsupported`; it was `Encrypted`, as if it had a password.

- [#469](https://github.com/thomasfosterau/effect-document/pull/469) [`08bedf8`](https://github.com/thomasfosterau/effect-document/commit/08bedf81704c597d121ee04b9e115fc73bf0dd60) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/PandocCli` is a new entry that runs programs. `pandocFormat("rst")` gives a reader and writer for any format the installed `pandoc` knows, for use with `convert`. `pandoc` runs in its sandbox unless `sandbox` is turned off. `runPandocFilter` runs a Pandoc JSON filter over a document.

- [#481](https://github.com/thomasfosterau/effect-document/pull/481) [`8e9b2d5`](https://github.com/thomasfosterau/effect-document/commit/8e9b2d594419b62cc89003cde9aee6f449290397) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads the text that annotations show over the page, which it left out without a word: the values of form fields, each on the line it is filled in on, text boxes and stamps. `annotations: Option.some("skip")` leaves it out. Text in layers that are not shown when the file is opened was read as if it were; it is now left out, with a `pdf.hiddenLayers` diagnostic, unless `hiddenLayers: Option.some("read")` asks for it.

- [#480](https://github.com/thomasfosterau/effect-document/pull/480) [`9bc1b74`](https://github.com/thomasfosterau/effect-document/commit/9bc1b74f30856969c2cf858ba4e08b59ff3eb7c4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Encrypted PDFs are read. A file that opens without a password, only marked as not to be printed or copied from, needs nothing; for the others the PDF reader takes a `password`, as do `openPdf` and `PdfFile.open`. RC4 and AES are supported, in every revision of the standard security handler. `PdfFile.locked` says why a file can't be decrypted, and `PdfEncryptedError` has a `reason`.

- [#485](https://github.com/thomasfosterau/effect-document/pull/485) [`47facaf`](https://github.com/thomasfosterau/effect-document/commit/47facafb768a9d1f2d374b3bef2fd7ed1bf9a963) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads pictures: each is an `Image` with its file in the document's media bag, at its place in the text and with its alternate text where the file is tagged. Backgrounds and logos repeated on every page are left out and reported. `images: Option.some("skip")` turns this off. `inline.image` and `doc.resources` join the `Pdf` profile; the PDF writer still writes an image as its alternate text, and now says so in a `pdf.imagesAsText` diagnostic.

- [#487](https://github.com/thomasfosterau/effect-document/pull/487) [`9269676`](https://github.com/thomasfosterau/effect-document/commit/92696768b0427a3fdf53eb54d3a95e4d03ad717c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF links within a document are read and written. A link's target becomes the id of a heading, or of a `Span` before the text or picture it leads to, and the writer makes named destinations of both. `inline.span`, `attr.id.header` and `attr.id.span` join the `Pdf` and `PdfWrite` profiles.

- [`860439b`](https://github.com/thomasfosterau/effect-document/commit/860439b2be23a05614219b573107ffb5847206ab) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads when a document was made and changed as `created` and `modified`, in the form DOCX uses, and its language as `lang`. The writer writes them, and `creator`, which were left out. A date that is none is reported as `pdf.metadataSkipped`.

- [#476](https://github.com/thomasfosterau/effect-document/pull/476) [`0eed1b7`](https://github.com/thomasfosterau/effect-document/commit/0eed1b7e78625fa08938cecfd26a5fd9bd33372a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader leaves out the running headers, footers and page numbers of an untagged file, which it read as paragraphs on every page, breaking the ones that run over the page. A `pdf.pageFurniture` diagnostic lists them, and `pageFurniture: Option.some("read")` reads them as before.

- [#456](https://github.com/thomasfosterau/effect-document/pull/456) [`92f9ec6`](https://github.com/thomasfosterau/effect-document/commit/92f9ec6951f1202e9b620abe705ce523700ba4c7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads text that doesn't run left to right along the page, and can read columns in order.

  - Text that runs in another direction than the rest of its page was dropped; each run is now a paragraph. Pages set sideways read as any other, text along a curve is one line, and vertical writing follows its columns. `rotatedText: Option.some("skip")` leaves rotated text out.
  - Hebrew and Arabic come out in logical order, with their letters' presentation forms read as the letters.
  - `readingOrder: Option.some("layout")` reads an untagged page by where its lines are, one column after another, for files that show their columns mixed. The default is still the file's own order.
  - `TextGlyph` has a new `angle` and `vertical`.
  - Pages with thousands of links are read in a fraction of the time.

- [#488](https://github.com/thomasfosterau/effect-document/pull/488) [`23f6060`](https://github.com/thomasfosterau/effect-document/commit/23f6060392fbc1b5214cc4aea116db3115beaf93) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF superscripts and subscripts are read and written. The reader finds them by their size and height on the line, or by the `BaselineShift` in a file's tags, so an exponent or a note's mark is no longer plain text. `inline.superscript` and `inline.subscript` join the `Pdf` and `PdfWrite` profiles.

- [#483](https://github.com/thomasfosterau/effect-document/pull/483) [`842a4c7`](https://github.com/thomasfosterau/effect-document/commit/842a4c77416dbbe0265d5178bc16ca22cab6ff4c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF: tables are written and read. The writer sets them in columns with lines around their cells, over as many pages as they need, with the head again on each. A tagged file's tables, as Word, LibreOffice, Chrome and this package write them, are read with their head, foot, caption, merged cells and alignments. Converting a table to PDF no longer turns it into a paragraph for each row.

- [#489](https://github.com/thomasfosterau/effect-document/pull/489) [`25c16b4`](https://github.com/thomasfosterau/effect-document/commit/25c16b4537efb5139791ea706c8d350243c1be7d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF underlines and strikeouts are read: from the lines that a page draws under and through its text, or from the `TextDecorationType` in a file's tags. The line under a link is the look of links and is left out. `inline.underline` and `inline.strikeout` join the `PdfWrite` profile, so converting to PDF keeps them. `PageText` has the page's horizontal lines as `rules`.

- [#455](https://github.com/thomasfosterau/effect-document/pull/455) [`bbac8b0`](https://github.com/thomasfosterau/effect-document/commit/bbac8b0cb3c88514e7d84c3d7164d1af9bc267c6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads text that has no `/ToUnicode` map: from embedded Type 1, CFF and TrueType font programs, the predefined CMaps of the older Chinese, Japanese and Korean character sets, ZapfDingbats, and the glyph numbers of Arial, Times New Roman and Courier New when they are not embedded. Characters it still can't read are reported as a `pdf.unreadableText` diagnostic instead of being dropped silently or guessed from unrelated codes. Compressed streams that are cut short are read as far as they go. `PageText` has a new `lostGlyphs` count.

- [#486](https://github.com/thomasfosterau/effect-document/pull/486) [`0d8fa7c`](https://github.com/thomasfosterau/effect-document/commit/0d8fa7cd4333925d9fefb74d048643c4d6beed8b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF writer draws pictures: PNG, JPEG and JPEG 2000 files in the document's media bag or in `data:` addresses, in the line they are in, with their size, link and alternate text. `inline.image`, `attr.keyValue.image` and `doc.resources` join the `PdfWrite` profile, so narrowing to it keeps pictures. Other pictures are still written as their alternate text, and reported. `imageInfo` also reads the size of a JPEG 2000, so writers of every format size one by it.

- [#491](https://github.com/thomasfosterau/effect-document/pull/491) [`d3c99d5`](https://github.com/thomasfosterau/effect-document/commit/d3c99d5060beba86b4efdd7696959c5bab9ab493) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PowerPoint's equations are read and written, as Word's are: `inline.math` joins the `Pptx` profile. A shape with an equation was read as the picture that stands for it in older apps. The writer puts the equation's TeX there, as text.

- [#471](https://github.com/thomasfosterau/effect-document/pull/471) [`c8d8caa`](https://github.com/thomasfosterau/effect-document/commit/c8d8caa7d8d80a192e0833cb7b3570fd7167b92d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF superscript, subscript and small caps are read and written: the `Rtf` profile has `inline.superscript`, `inline.subscript` and `inline.smallCaps`. The reader also takes every kind of underline and double strikes, and the italics, small caps and underlines of a heading's style are no longer formatting of its text.

  `narrow` now keeps a feature out of the inlines a profile's `notWithin` rules name, such as a link in a link in Markdown or underlined text in an RTF link. It had left it there without reporting it, so the narrowed document broke its profile.

- [#467](https://github.com/thomasfosterau/effect-document/pull/467) [`d734d50`](https://github.com/thomasfosterau/effect-document/commit/d734d50a4fdd3409948bdb0b4a5cef0e3b13ffdf) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF pictures are read and written: the `Rtf` profile has `inline.image`, `attr.keyValue.image` and `doc.resources`. The reader takes PNG, JPEG, EMF, WMF and BMP files, those of shapes and embedded objects, and linked pictures; an object is read as its picture or text.

  The DOCX reader no longer drops the first paragraph of a footnote when it holds a picture and no text.

  Reading a document with very many pictures no longer takes time quadratic in their number, in DOCX, PPTX, RTF and iWork.

- [#473](https://github.com/thomasfosterau/effect-document/pull/473) [`ab48b3c`](https://github.com/thomasfosterau/effect-document/commit/ab48b3c52878e6debb160c66e9cf86a1aad50b73) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF reads and writes a document's properties (title, subject, author, keywords, comments, category, revision, who changed it last, when it was made and changed, and the program that wrote it) as `Document.meta`, with the keys DOCX uses. They were left out without a word before.

- [#463](https://github.com/thomasfosterau/effect-document/pull/463) [`eb77780`](https://github.com/thomasfosterau/effect-document/commit/eb777802beedc70ffde80eaf51ee528b0a49c904) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF links and bookmarks are read and written: the `Rtf` profile has `inline.link`, `inline.span`, `attr.id.header` and `attr.id.span`, and keeps `inline.underline` out of links, which are underlined in RTF.

  In DOCX, a link to a bookmark in another document keeps the document's address as well as the bookmark, and a link's screen tip is read and written as its `title`.

- [#462](https://github.com/thomasfosterau/effect-document/pull/462) [`057692b`](https://github.com/thomasfosterau/effect-document/commit/057692b72a214ae1b74aed93abbdb19828bc484b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF lists are read and written: the `Rtf` profile has `block.bulletList` and `block.orderedList`. The reader takes them from the list tables (`\listtable`, `\ls`, `\ilvl`) and from the numbering of single paragraphs that WordPad and Word 6 write (`\pn`), with their nesting, start, and number style and punctuation. Converting DOCX to RTF no longer drops lists.

- [#491](https://github.com/thomasfosterau/effect-document/pull/491) [`d3c99d5`](https://github.com/thomasfosterau/effect-document/commit/d3c99d5060beba86b4efdd7696959c5bab9ab493) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF's equations are read and written, as Word's are: `inline.math` joins the `Rtf` profile. They were left out with an `rtf.contentSkipped` diagnostic.

- [#464](https://github.com/thomasfosterau/effect-document/pull/464) [`2befd56`](https://github.com/thomasfosterau/effect-document/commit/2befd56013c3e61440496d972169456bf76ab186) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - RTF footnotes are read and written: the `Rtf` profile has `inline.note`. An endnote is read as one, with an `rtf.endnotes` diagnostic.

  A profile's `notWithin` rules no longer reach into a note inside the node they are for, as a note is a text of its own. So a code block in a footnote in a Markdown table's cell, or bold in a footnote in an RTF heading, is kept.

- [#460](https://github.com/thomasfosterau/effect-document/pull/460) [`ce0ba18`](https://github.com/thomasfosterau/effect-document/commit/ce0ba1827f1abc294644f2ec9076679432aecd84) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The RTF reader reads the text of text boxes, which goes after the paragraph each is anchored in; before, it was left out. Shapes without text are still reported in the `rtf.contentSkipped` diagnostic, now including Word 6 drawings (`\do`). It also reads text that follows `\*\cs` in a group, takes the Unicode text of `\upr`, and decodes the DOS code pages 437, 850 and 866 (`\pc`, `\pca`).

- [#457](https://github.com/thomasfosterau/effect-document/pull/457) [`9ac247e`](https://github.com/thomasfosterau/effect-document/commit/9ac247e4f6373f81cb34773da29b35bf3af421db) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the root entry exports namespaces, the errors are renamed, and readers and writers are `Context.Service` classes.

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

- [#472](https://github.com/thomasfosterau/effect-document/pull/472) [`d20921e`](https://github.com/thomasfosterau/effect-document/commit/d20921e7a52168c5f40a1e095d168f9fd14aa349) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Text in Symbol, Wingdings and Webdings is read as the characters those fonts show: Greek letters, arrows, ticks and so on. RTF read it as the plain letters that share their codes, and left out `SYMBOL` fields without a result. DOCX left out its symbols (`w:sym`), and DOCX and PPTX kept codes of Unicode's private use area.

- [#475](https://github.com/thomasfosterau/effect-document/pull/475) [`9384c4e`](https://github.com/thomasfosterau/effect-document/commit/9384c4e259fe115fbec9c915726af6ad1da2a7ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - CSV, TSV, Markdown and Pandoc JSON given as bytes in UTF-16 with a byte-order mark, such as Excel's "Unicode Text", are read as UTF-16, as `contentToText` now does; they were read as UTF-8, which gave nonsense. Bytes that are not valid UTF-8, such as Windows-1252 text, are still read as U+FFFD, and are now reported as a `<format>.undecodableText` diagnostic. Decode such content first with `decodeText` from `/Encoding`.

## 0.11.0

### Minor Changes

- [#444](https://github.com/thomasfosterau/effect-document/pull/444) [`d652057`](https://github.com/thomasfosterau/effect-document/commit/d6520577fc2839dacf24a80d2b95d5eeea71adf5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/pdf` no longer hangs on two kinds of small, hostile file. A stream predictor whose rows have no width (`/Columns 0`) is refused; with the TIFF predictor it was undone forever. Painting nested forms over and over, and replacing text inside nested marked spans (`/ActualText`), now counts towards a new `PdfLimits` entry, `maxRepeatedWork` (10 million operators and characters by default), and the read fails with `LimitExceeded` past it. Painting a form for the first time in a read counts nothing.

## 0.10.0

### Minor Changes

- [#442](https://github.com/thomasfosterau/effect-document/pull/442) [`edb24b0`](https://github.com/thomasfosterau/effect-document/commit/edb24b0708b328d64404e3c4ae46eec1c66c0c91) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `/rtf` reads and writes tables: merged cells, header rows, column widths and alignment, captions, and tables in cells. The `Rtf` profile now allows `block.table`, so converting to RTF keeps tables. Text in RTF cells, which used to be read as tab-separated paragraphs, is now in a `Table`. A table's foot is written as body rows, with an `rtf.tableFoot` diagnostic.

## 0.9.3

### Patch Changes

- [#440](https://github.com/thomasfosterau/effect-document/pull/440) [`037a8c6`](https://github.com/thomasfosterau/effect-document/commit/037a8c606d75c95b97119e524c2eb8213703e454) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.

## 0.9.2

### Patch Changes

- [#438](https://github.com/thomasfosterau/effect-document/pull/438) [`07f20e7`](https://github.com/thomasfosterau/effect-document/commit/07f20e79fbd7eefec9f103f07d3f4b6a8e5a31c4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.

## 0.9.1

### Patch Changes

- [#431](https://github.com/thomasfosterau/effect-document/pull/431) [`87275c3`](https://github.com/thomasfosterau/effect-document/commit/87275c3a59c5f44bd4aad19bad6b243825862166) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The CSV writer now guards against CSV (formula) injection by default: `escapeFormulae` is on, so a text field starting with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'` and quoted, and spreadsheet apps will not run it as a formula when the file is opened. This applies to the default writer, `Csv.format` / `Csv.tsvFormat` and the `convert` pipeline that writes CSV from other formats. It changes the values, so pass `escapeFormulae: Option.some(false)` for output that programs read back verbatim, such as raw round-tripping.

- [#434](https://github.com/thomasfosterau/effect-document/pull/434) [`1f6a78f`](https://github.com/thomasfosterau/effect-document/commit/1f6a78f580d47289b0dd8f47b09afbf6a4f24bb7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - iWork `.iwa` components written as LZFSE containers (`bvx*` blocks) now decode instead of failing with "expected chunk type 0x00": `dechunk` detects the `bvx` magic and decodes `bvxn` (LZVN-compressed) blocks with a new dependency-free LZVN decoder, plus `bvx-` (raw) and `bvx$` (end-of-stream) blocks. Recent iWork versions write some components this way (e.g. a Numbers `Index/OperationStorage.iwa`). `bvx1`/`bvx2` (LZFSE proper) do not appear in `.iwa` files and fail with a clear typed `Malformed` error; truncated or malformed containers fail with a positioned `IworkError`, never a defect, under the same stream size limits as the Snappy framing.

## 0.9.0

### Minor Changes

- [#429](https://github.com/thomasfosterau/effect-document/pull/429) [`490bea0`](https://github.com/thomasfosterau/effect-document/commit/490bea007758cc9d46f393ec79e6b99f47f1844e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader reads the text of SmartArt diagrams, as a nested list after the paragraph each is anchored to, where it left them out. A document with one gets a `docx.diagramText` diagnostic, as the diagram's look is not kept.

  A paragraph next to a picture or table that is numbered by a `SEQ Figure` or `SEQ Table` field is now its caption, whatever its style. A drawing that can't be read stays before its caption, and so does the text of a text box.

- [#428](https://github.com/thomasfosterau/effect-document/pull/428) [`d4ab6cc`](https://github.com/thomasfosterau/effect-document/commit/d4ab6ccd91fcff399ca86d81940fe66e540e48b8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader reads the content of text boxes, and of shapes with text, where it left them out: their paragraphs, lists, tables and pictures go after the paragraph the box is anchored to. A picture in a text box is now read there too, not in the paragraph that holds the box.

- [#430](https://github.com/thomasfosterau/effect-document/pull/430) [`74f1a01`](https://github.com/thomasfosterau/effect-document/commit/74f1a012ae2a18e7709ddcc80a2f623777f81df3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The new `/Markdown` subpath parses Markdown to a typed syntax tree: CommonMark 0.31.2, with GitHub's extensions, footnotes and `$…$` maths, each optional. It is the parser that was `@thomasfosterau/effect-parse/Markdown`, and needs that package as `/csv` does.

  - The tree is [mdast](https://github.com/syntax-tree/mdast)'s, with source offsets, `Option`s for absent values and a schema for each node.
  - `html: Option.some(false)` reads tags and comments as text, so the tree has no `html` nodes.
  - It is not yet a format that `convert` takes.

  Coming from `@thomasfosterau/effect-parse/Markdown`: options are `Option`s, and `extensions` is a whole set, so `{ extensions: { tables: true } }` is now `{ extensions: Option.some({ ...Markdown.commonmark, tables: true }) }`.

- [#426](https://github.com/thomasfosterau/effect-document/pull/426) [`9f8df08`](https://github.com/thomasfosterau/effect-document/commit/9f8df0824a9c8e35498df3e9998b4d16725a716b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PPTX reader reads the text of SmartArt diagrams, as a text box holding a nested list, where it left diagrams out. Each deck with one gets a `pptx.diagramText` diagnostic, as the diagram's look is not kept.

### Patch Changes

- [#429](https://github.com/thomasfosterau/effect-document/pull/429) [`490bea0`](https://github.com/thomasfosterau/effect-document/commit/490bea007758cc9d46f393ec79e6b99f47f1844e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader keeps the id of a hidden bookmark that a `HYPERLINK` field goes to when Word has split the field's instruction across runs.

## 0.8.0

### Minor Changes

- [#423](https://github.com/thomasfosterau/effect-document/pull/423) [`30d36b2`](https://github.com/thomasfosterau/effect-document/commit/30d36b20222637a7cf663d40f897a1de6f5eb4fd) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PPTX writer gives a deck real layouts (Title Slide, Title and Text, Title Only, Blank) in place of a single blank one. A title without a `geometry`, and the body text or subtitle when nothing else needs room, take their place from the layout, so titles sit at one height, a title slide is centred, and slides follow a new template. Text is marked with the language in the document's metadata (`meta.lang`); without one it is no longer marked as US English.

- [#425](https://github.com/thomasfosterau/effect-document/pull/425) [`f050a1f`](https://github.com/thomasfosterau/effect-document/commit/f050a1f1b822fdbc6967a9210b62b0b36b12a5d9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Slide` gains `hidden` and `section` (features `deck.hidden` and `deck.section`): the PPTX reader and writer keep hidden slides and the names of a deck's sections, and the Keynote reader reads skipped slides as hidden. A conversion that shows hidden slides, or leaves section names out, reports it as a loss.

## 0.7.0

### Minor Changes

- [#411](https://github.com/thomasfosterau/effect-document/pull/411) [`4cd2bc6`](https://github.com/thomasfosterau/effect-document/commit/4cd2bc67198fb486185b51a09acf187e89ec06e9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX reader gives each table cell the borders and shading it has from the table or its style (first row, bands and so on), as well as its own. A plain grid adds nothing, and a table without lines now reads as one: its cells have borders of width 0. Two tables in a row are written with an empty paragraph between them, as Word would join them into one, and an empty paragraph between two tables is not read as content.

- [#419](https://github.com/thomasfosterau/effect-document/pull/419) [`40cc267`](https://github.com/thomasfosterau/effect-document/commit/40cc26747e5f12708899fdf0c5b7129bf5c1e813) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Keynote reader reads a slide's title and body as placeholders, its text boxes, tables and images as shapes of their own, its presenter notes (`Slide.notes`) and the name of its template (`Slide.layout`), with lists, character styling and links in the text. Before, a slide was one text box of plain paragraphs. What it leaves out is reported as `keynote.objectsSkipped`. The `Keynote` profile gains the features to match.

- [#414](https://github.com/thomasfosterau/effect-document/pull/414) [`07713d2`](https://github.com/thomasfosterau/effect-document/commit/07713d2a97b96c95108b4b9e253bb19a9f2f5ad4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Numbers reader keeps cells' number formats, as Excel format codes in `style.numberFormat`: decimals, currency, percentages, dates, durations, fractions and custom formats. The `Numbers` profile gains `cell.style`, so a Numbers document needs narrowing for a format without cell styles, such as CSV. A format Excel has no equivalent for is reported as `numbers.formatsApproximated`; the new `cellStyles` option (`NumbersReaderOptions`) set to false leaves formats out. The Pages reader gives a table's cells as the text they show.

- [#416](https://github.com/thomasfosterau/effect-document/pull/416) [`eba86be`](https://github.com/thomasfosterau/effect-document/commit/eba86bea73ac77f2fa7f090f895e38fcd26b2909) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tables saved by Numbers before version 5 are now read, in the Numbers and Pages readers, where they were left empty and reported as `numbers.tablesSkipped`. Their formulas are read as their last results.

- [#417](https://github.com/thomasfosterau/effect-document/pull/417) [`cffea71`](https://github.com/thomasfosterau/effect-document/commit/cffea717a6a8165791ce8506ff9aaa2ea9c1ded2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PPTX reader and writer keep speaker notes (`Slide.notes`) and links, a link to another slide of the deck being `#slide-2`. The `Pptx` profile gains `deck.notes` and `inline.link`, so converting a read deck to a format without them now reports their loss.

- [#418](https://github.com/thomasfosterau/effect-document/pull/418) [`c4df4f5`](https://github.com/thomasfosterau/effect-document/commit/c4df4f5d3d418d3574d8ace5fcd8756aafe7d87f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PPTX reader and writer keep a slide's pictures (`Picture`: file, alternate text and size) and tables (`TableShape`: merged cells, column widths, alignment, a head and a foot row). The `Pptx` profile gains `shape.picture`, `shape.table`, `doc.resources` and the new facet `attr.keyValue.picture`, so converting a read deck to a format without them now reports their loss. A deck narrowed to prose keeps its pictures as images, which were dropped without a report.

- [#421](https://github.com/thomasfosterau/effect-document/pull/421) [`6be7b0a`](https://github.com/thomasfosterau/effect-document/commit/6be7b0a5d784c436b59d84f2968ca342d4d7548a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A slide's shapes have a place: `geometry`, a `ShapeGeometry` of position, size, rotation and flip in points, on `TextBox`, `Picture`, `TableShape` and `Placeholder`. The PPTX reader and writer keep it, resolving layouts, masters and groups, and the Keynote reader reads position and size. The new feature is `shape.geometry`, which converting a deck to a format without it now reports as lost. A shape without a geometry is still written below the last such shape.

- [#420](https://github.com/thomasfosterau/effect-document/pull/420) [`661d521`](https://github.com/thomasfosterau/effect-document/commit/661d52184bc074736dad8a1d13a9bab4b0003fc7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `SlideShow.size` is defined in points, and is kept: the PPTX and Keynote readers read the size of a deck's slides, and the PPTX writer writes it. A deck without a size is now 16:9 (960 by 540 points), PowerPoint's own default, where it was 4:3; set `size` to `new SlideSize({ width: 720, height: 540 })` to keep that. Text, its spacing and list indents are sized by the slide, so a Keynote deck of 1920 by 1080 points is as legible as a smaller one, and titles are larger than other text.

- [#422](https://github.com/thomasfosterau/effect-document/pull/422) [`225e3a6`](https://github.com/thomasfosterau/effect-document/commit/225e3a6974b9212346918ba23fc0e3fe8e1c5fde) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `toSlides` makes a deck of a document, starting a slide at each heading of the slide level by Pandoc's rules, and `convert` takes a `transform` to make such a change between reading and narrowing: DOCX to PPTX with `transform: Option.some(toSlides)` gives a slide a heading. The PPTX writer now fits shapes without a `geometry` on the slide, making pictures and then text smaller where there is too little room, and scales text that is too long for its box.

- [#413](https://github.com/thomasfosterau/effect-document/pull/413) [`e30265f`](https://github.com/thomasfosterau/effect-document/commit/e30265fdb4fdf33cf21e1641606ff47b96661809) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Two XLSX reader options. `blankCells` reads empty cells that have a style, as `CellBlank`s: the borders and fills of empty cells, and the far edges of merged ranges. `cellDates: Option.some(false)` leaves dates as Excel's serial numbers. Neither changes what a reader without them gives.

### Patch Changes

- [#415](https://github.com/thomasfosterau/effect-document/pull/415) [`13cbcb6`](https://github.com/thomasfosterau/effect-document/commit/13cbcb606bf4b70551f95ce1bd53e38087a8366f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The iWork readers no longer fail on a shared document that carries a log of its collaborators' operations (`Index/OperationStorage.iwa`), which is not in the format of the other components.

## 0.6.0

### Minor Changes

- [#405](https://github.com/thomasfosterau/effect-document/pull/405) [`ce7b522`](https://github.com/thomasfosterau/effect-document/commit/ce7b522cf597ccb93797fe01f34146f23dae2a02) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX table cells keep the shading, borders, vertical alignment and wrapping they set themselves, read and written as `attr.style`. The new `attr.style.tableCell` feature is a cell's style; `attr.style` still allows a style on every node. The DOCX writer reports what Word's tables have no place for: a table's foot (`docx.tableFoot`) and a cell's font or number format (`docx.cellStyleSkipped`).

  A worksheet converted to a prose table keeps its merged cells, alignment, shading and borders, and its cells' bold, italic, underline and strikethrough as marks; a prose table converted to a worksheet keeps its cells' styles. These used to be dropped without a report.

- [#409](https://github.com/thomasfosterau/effect-document/pull/409) [`5304bed`](https://github.com/thomasfosterau/effect-document/commit/5304bed8dc013c2ae46a322e7af7a9ba9b10d206) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX footnotes are read and written as `Note`s, with the paragraphs, lists, tables and links in them. Endnotes are read as notes too, reported as `docx.endnotes`, since they are written back as footnotes. A profile's `notWithin` rules can now name `inline.note`: `narrow` keeps a feature out of a note's content, as `validate` already did.

- [#410](https://github.com/thomasfosterau/effect-document/pull/410) [`908236a`](https://github.com/thomasfosterau/effect-document/commit/908236afbb3e73b6cde445af2471c0cc7af47fac) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX pictures are read and written: an `Image` with its alternate text, title, size (`width` and `height`) and link, its file in the document's media bag or an address outside it, and a picture with a caption paragraph as a `Figure`. The new `attr.keyValue.image` feature (`KeyValueFeature`) is custom attributes on images only. `narrow` no longer writes an embedded image's `resource:` id into the text it reduces the image to.

- [#404](https://github.com/thomasfosterau/effect-document/pull/404) [`c9ec90e`](https://github.com/thomasfosterau/effect-document/commit/c9ec90ea3f6417139b2016b56838ad833dcfba41) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX tables keep their merged cells, column widths, alignment and captions, read and written. Cells of a merged table used to be read and written without their spans, so later cells moved to the wrong column. A table nested at a cell's end, or a row without cells, is now written in a form word processors open. Only the leading rows marked as headers are read as a table's head.

  A table converted to a worksheet keeps its merged cells, and reports the caption it loses. One converted to paragraphs starts with its caption, which used to be dropped without a report.

  `tableGrid` places a table's cells on its grid, and `tableText` gives their text by row and column.

## 0.5.0

### Minor Changes

- [#402](https://github.com/thomasfosterau/effect-document/pull/402) [`15f7e9a`](https://github.com/thomasfosterau/effect-document/commit/15f7e9a0596c36a3b509c537bab086ce65133341) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Style` has `borders` (each side a `Border`: its kind of line, width in points and colour) and `wrap`, whether text too wide for its cell continues on another line. The XLSX reader and writer keep both, for cells and columns; a border is written as the Excel line nearest its width. Code that builds a `Style` without `Style.make` needs the two new fields.

- [#403](https://github.com/thomasfosterau/effect-document/pull/403) [`178ac71`](https://github.com/thomasfosterau/effect-document/commit/178ac7193e63557f460a3e8aff574e75e66e7af9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Document` has a `font`: what its text is in wherever a style names nothing else (the new `doc.font` feature). The XLSX reader and writer keep a workbook's default font there, where a workbook in anything but Calibri 11 was written back in Calibri. Converting such a workbook to a format without a default font reports it as formatting lost; the reader option `cellStyles: Option.some(false)` leaves it out. A document marked as a truncated preview now keeps its media bag.

- [#401](https://github.com/thomasfosterau/effect-document/pull/401) [`bb5c20e`](https://github.com/thomasfosterau/effect-document/commit/bb5c20ef601f5ae23548b70aa27110e35736d614) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Number formats can be shown as Excel shows them. `numberFormatter(code)` gives the text of a number, a date's serial (`dateSerial`) or a string in a format code: thousands, percentages, fractions, scientific notation, dates and elapsed times, conditions and sections, in US English. `displayText(cell)` does so for a cell and its `style.numberFormat`.

  The XLSX reader option `formatted: Option.some(true)` reads each cell as the text Excel displays, so converting a workbook to CSV can give `25.6%` where it gives `0.256` by default.

- [#398](https://github.com/thomasfosterau/effect-document/pull/398) [`82bb285`](https://github.com/thomasfosterau/effect-document/commit/82bb285878d72b8ace5adc18fadf137344227635) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Numbers reader reads formulas (`CellFormula`), translated to Excel's references, operators and function names, with their last results; the `Numbers` profile gains `cell.formula`. Formulas Excel has no equivalent for are still read as their last result and reported as `numbers.formulasFlattened`.

  The XLSX writer follows the sheets it has to rename (a name with `:` or over 31 characters, or a repeated one) in the formulas that refer to them.

- [#398](https://github.com/thomasfosterau/effect-document/pull/398) [`2f67c2b`](https://github.com/thomasfosterau/effect-document/commit/2f67c2b86904d46beaf96115f4b643ed09e393ca) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Numbers reader reads column widths, row heights, hidden rows, columns and sheets, and styled text in cells (`CellRichText`, with character styles and links), which it used to drop. The `Numbers` profile gains `sheet.columns`, `sheet.hidden`, `cell.richText` and the inline features rich text needs. `numbers.richTextFlattened` is now reported only for cells with lists, whose labels are not read.

- [#396](https://github.com/thomasfosterau/effect-document/pull/396) [`2419fa0`](https://github.com/thomasfosterau/effect-document/commit/2419fa0e2f899785f50d2fea72678d3a3ea06c31) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The DOCX, PPTX and RTF readers report content they leave out as `docx.contentSkipped`, `pptx.contentSkipped` and `rtf.contentSkipped` diagnostics, one for each kind (pictures, footnotes, comments, headers, speaker notes, tables on slides, …) with a count. These count as losses, so `convert` with `onLoss: "fail"` now refuses a file that holds such content. The DOCX reader also keeps text inside `w:dir` and `w:bdo`, which it used to drop.

- [#398](https://github.com/thomasfosterau/effect-document/pull/398) [`7d74595`](https://github.com/thomasfosterau/effect-document/commit/7d745956ab94df96bd5252461f25d5efb73d42eb) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A formula cell's cached `result` is typed: a number, a string, a boolean or a `CellError` (`FormulaResult`), where it was always a string. The XLSX reader and writer keep the type, so Excel no longer shows a number as text until it recalculates, and narrowing a formula away (to CSV, say) leaves a cell of the result's type. A formula without a result is written without a `<v>`, and reads back without one. Code that reads `result` as a string can use `cellToText`.

- [#400](https://github.com/thomasfosterau/effect-document/pull/400) [`843b868`](https://github.com/thomasfosterau/effect-document/commit/843b8685fa54c5239012c61539edeab0450e621b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The XLSX reader and writer keep cell and column styles: number format, font, background and alignment, with theme, tinted and indexed colours read as `#RRGGBB`. The `Xlsx` profile gains `cell.style`.

  A formatted cell now reads as a node with a `style` (`CellNumber`, `CellText`, …) where it used to be a plain value, and converting a formatted workbook to a format without styles, such as CSV, now reports the styling as lost, which `onLoss: "fail"` refuses. The reader option `cellStyles: Option.some(false)` reads cells as before.

  `styledCell(cell, style)` gives a cell, or a plain value, a style.

- [#399](https://github.com/thomasfosterau/effect-document/pull/399) [`8b03f7b`](https://github.com/thomasfosterau/effect-document/commit/8b03f7bac139bef7102d128b629aad13a831c62c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX dates are dates. The reader reads a number whose format shows a day, a month or a year as a `CellDate` (built-in and custom formats, both date systems), where it used to read a `CellNumber`. The writer writes a `CellDate` as Excel does, a formatted number, where it used to write ISO text; a date outside 1900 to 9999 is still text, reported as `xlsx.dateOutOfRange`. The `Xlsx` profile gains `cell.date`, so converting dates to XLSX no longer reports a loss.

  A column of dates without a width of its own is widened to show them.

## 0.4.0

### Minor Changes

- [#395](https://github.com/thomasfosterau/effect-document/pull/395) [`28e88a2`](https://github.com/thomasfosterau/effect-document/commit/28e88a2e6c608e7bc03186017c33f9952fbee895) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Document nodes, resources and errors are branded, so an object literal with a node's fields no longer type-checks as that node: build it with its class or constructor. Their numbers must be finite, except a `CellNumber`'s value, so `NaN` or `Infinity` in a span, size, width, height, position, list start or attribute is refused when the node is built or decoded. A number in a PPTX list or placeholder, an A1 reference or a PDF list label that is too long to be finite is treated as unreadable.

- [#386](https://github.com/thomasfosterau/effect-document/pull/386) [`660fe8c`](https://github.com/thomasfosterau/effect-document/commit/660fe8cd3158455f6c61d4d5727d1a4801e49728) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Every format's writer now checks its document against the format's profile. A `Doc<F>` can still break a structural rule (`Strong` inside a heading, for RTF) or hold nodes branded in with `trustAs`; the writers used to drop these without a word. Such a document is now narrowed first, and each kind of change is logged as a `<format>.nonConforming` diagnostic.

  - `Writer.write` takes an optional second argument, `{ trusted: Option.some(true) }`, that skips the check for a document `narrow` or `validate` just returned. `convert` passes it.
  - `makeWriter(format, profile, render)` builds a writer with the check.
  - The XLSX writer widens a link over part of a cell's text over the whole cell, and reports it, where it used to fail. It still fails for a `trusted` document.
  - `narrow` keeps the quotation marks of a `Quoted` the target can't hold.
  - `profile.is` and `validate` are faster on spreadsheets (87 ms to 2 ms for XLSX's profile on 160,000 cells), so the check costs a write little.

- [#387](https://github.com/thomasfosterau/effect-document/pull/387) [`defeb4b`](https://github.com/thomasfosterau/effect-document/commit/defeb4b7b66cd48159d4ac9bea531818a5c1f96a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Pages reader reads the document's body text alone. It used to mix in headers, footers, footnotes, table cells and template text, in no useful order. Tables, images and shapes placed in the text are reported as `pages.attachmentsSkipped`; a page-layout document, which has no body, is read as its text boxes and reported as `pages.noBody`.

  A reader given another iWork app's document (a `.key` read as Pages) now fails with the new `IworkErrorReason` `WrongIworkApp`, naming the app that made it, where it used to return an empty document or template text.

- [#387](https://github.com/thomasfosterau/effect-document/pull/387) [`2a59ced`](https://github.com/thomasfosterau/effect-document/commit/2a59ced844771553c0726cd6b0d1749dc1d86577) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Numbers reader reads tables. It used to return each sheet's name and no cells. Text, numbers, booleans, dates, errors and merged ranges are read; each table is a worksheet, named `Sheet::Table` when its sheet holds several. Formulas read as their last result, durations as a number of days and rich text as plain text, each reported as a diagnostic, as are the comments, charts and other objects it leaves out. The Numbers profile gains `cell.date`, `cell.error` and `sheet.merges`.

- [#388](https://github.com/thomasfosterau/effect-document/pull/388) [`351bdf5`](https://github.com/thomasfosterau/effect-document/commit/351bdf5cae792e6d1ca1e9c15bf5504dc57f9ea0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** optional values are `Option` in the CSV options and in the reader, writer, format, `convert` and `detect` API.

  - An optional member of an options object takes an `Option`; leaving it out still means the default. An explicit `undefined` no longer compiles: pass `Option.none()`.
    - `CsvReaderOptions`, `CsvScanOptions`, `CsvInferenceOptions`, `CsvWriterOptions`, `CsvFormatOptions` and `SynthesisSpec`: `makeCsvReader({ treatFirstRowAsHeader: true })` becomes `makeCsvReader({ treatFirstRowAsHeader: Option.some(true) })`. The `options` that `sniffDialect` returns are `Option`s too, so they still pass straight to the reader.
    - `ConvertOptions`: `onLoss: "fail"` becomes `onLoss: Option.some("fail")`.
    - `DetectOptions` and `DetectHints`: `hints: { fileName: "a.csv" }` becomes `hints: Option.some({ fileName: Option.some("a.csv") })`.
    - `WriteOptions`: `{ trusted: true }` becomes `{ trusted: Option.some(true) }`.
  - `Format.reader`, `Format.writer`, `Format.sniff` and `Reader.readStream` are `Option`s, and always present: `Csv.format.reader!.read(input)` becomes `Effect.flatMap(Effect.fromOption(Csv.format.reader), (reader) => reader.read(input))`. A format or reader of your own sets the ones it lacks to `Option.none()`.
  - `Format.extensions` and `Format.mimeTypes` (and `Detectable`'s) are always present: an empty array when there are none.
  - `ScannedTable.headers` and `CsvRows.headers` are `Option`s instead of `null`, and `truncationOf` returns an `Option` instead of `undefined`. A blank value in `CsvRows.rows` is still `null`.

- [#391](https://github.com/thomasfosterau/effect-document/pull/391) [`6dee01e`](https://github.com/thomasfosterau/effect-document/commit/6dee01ee54ad0eb565bf5a88d343021a471441a4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the optional fields of the tagged errors are `Option`s.

  - `ParseError`'s `code` and `position`, every member of `SourcePosition`, and `ConversionError`'s `loss`: `error.code === "LimitExceeded"` becomes `Option.contains(error.code, "LimitExceeded")`, and `error.position?.row` becomes `Option.flatMap(error.position, (p) => p.row)`.
  - `IworkError`'s `component`, `objectId` and `offset`, and the `code` of `PdfSyntaxError` and `PdfFilterError`.
  - `applyFilter` (`/pdf/cos`) takes its decode parameters as an `Option`, none when left out.
  - Build a position with `SourcePosition.make({ row: Option.some(3) })`, which fills in the rest.

  An error's `cause` stays plain, as it is JavaScript's own `Error` property. The encoded (JSON) form of the errors is unchanged.

  New: `PdfDictEntries`, the entries `pdfDict` takes.

- [#389](https://github.com/thomasfosterau/effect-document/pull/389) [`86a82ab`](https://github.com/thomasfosterau/effect-document/commit/86a82abd4f493fec9a8e3339a180e7928d2fa431) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** optional values are `Option` in the XLSX, DOCX, PPTX, PDF, RTF and iWork options and results, as they are for CSV.

  - An optional member of an options object takes an `Option`; leaving it out still means the default. An explicit `undefined` no longer compiles: pass `Option.none()`.
    - OOXML: `XlsxReaderOptions`, `DocxReaderOptions`, `PptxReaderOptions`, their `…WriterOptions` and `…FormatOptions`, and `OpcLimits`: `makeXlsxReader({ maxRows: 100 })` becomes `makeXlsxReader({ maxRows: Option.some(100) })`, and `limits: { maxEntries: 10 }` becomes `limits: Option.some({ maxEntries: Option.some(10) })`.
    - PDF: `PdfReaderOptions` (`ocr` included), `PdfLimits`, `PdfWriterOptions` and `/pdf/cos`'s `TrailerOptions`.
    - RTF: `RtfWriterOptions`.
    - iWork: `IworkReaderOptions`, `BundleLimits`, `OpenBundleOptions`, `DechunkOptions`, `DecompressOptions`, and the location `withLocation` takes.
  - XLSX: `parseA1`, `parseA1Absolute`, `parseA1Range`, `findChild`, `getAttr` and `cellToSpreadsheetMl` return an `Option` instead of `null` or `undefined`, and `RenderedCell.type` is an `Option`.
  - PDF: `glyphToUnicode` returns an `Option`. A `TextGlyph` always has `mcid` (an `Option`) and `artifact` (a boolean), and a `PageText` always has `images` (empty when it paints none).
  - `/pdf/cos`: `PdfFile`'s `info`, `entry`, `lookupDict`, `lookupArray`, `lookupNumber` and `lookupName`, and `dictOf`, return an `Option`; `lookup` and `resolve` return `null`, not `undefined`, for what is absent, as PDF treats the two alike. The lookups take a `PdfDict`, no longer `undefined`: chain them with `Option.flatMap`. `PdfPage.ref`, `Decoded.imageFilter` and `Decoded.imageParms` are `Option`s, a `LengthResolver` returns one, and `decodeFilters` takes a `ResolvedPdfLimits`.
  - iWork codec: `getVarint`, `getBytes`, `getBigInt`, `getSint`, `getDouble` and `getFloat` return an `Option`. The members of a `Field` stay as they were, since a document holds millions.

- [#390](https://github.com/thomasfosterau/effect-document/pull/390) [`24d1b5c`](https://github.com/thomasfosterau/effect-document/commit/24d1b5c3a4f137eb8810fa3f10372898900cabea) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** the optional fields of document nodes are `Option`s.

  - Every optional field of a node, and of `Attributes`, `Style`, `FontProps`, `Target`, `Resource` and `Document`, is an `Option`: `new Header({ level: 1, content })` has `attr: Option.none()`, and `language: "ts"` becomes `language: Option.some("ts")`. A field left out of a constructor is none. The JSON form is unchanged, so documents already encoded decode as before.
  - `Attributes`, `Style` and `FontProps` are records with every facet present: build them with `Attributes.make({ id: Option.some("intro") })`, which fills in the rest.
  - A node always has all of its keys, so `"attr" in node` and `Object.hasOwn(node, "comments")` no longer say whether the field is set.
  - `ColSpec.width` is an `Option<number>` and `ColWidth` is a number: `null` and `undefined` both meant the default width, which is now none. `null` in JSON still decodes.
  - `cellOf`, `cellAt` and `featureOfTag` return an `Option`, `usedAttrFeatures` takes one, and `ProseTableRegion.caption` is one.
  - `table`'s `caption` and `headers`, `DenseRowsOptions`, `ProfileOptions` (`notWithin`, `onlyWithin`, `fieldValues`, `whole`) and `OnlyWithin.where` take an `Option`.
  - The short constructors keep plain optional arguments: `link(content, url, "title")`, `codeBlock(text, "ts")`, `sheetRow(0, cells, 20)`.

  New: `optionField`, which declares such a field, and the types `AttributesEncoded` and `StyleEncoded`.

- [#394](https://github.com/thomasfosterau/effect-document/pull/394) [`2f74d41`](https://github.com/thomasfosterau/effect-document/commit/2f74d412fb8b961b0cf1a1b6e32f193400e180a5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The Pages reader reads structure as well as text: headings, nested bullet and numbered lists, bold, italic, underline, strikethrough, superscript, subscript, small capitals, links, tables with merged and header cells, images (as resources), text boxes and footnotes. The Pages profile gains those features. A component that fails to decode now fails the read wherever it is, unless `lenient`.

- [#392](https://github.com/thomasfosterau/effect-document/pull/392) [`f335e2e`](https://github.com/thomasfosterau/effect-document/commit/f335e2eefeb20dc6ee73b1c5ddbb92f21f30dcb3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New `/pandoc` subpath: Pandoc's JSON document model (`pandoc -t json`, `pandoc -f json`) as a format, with a reader, a writer, a profile, a sniffer and schemas for the model itself. It reads API versions 1.22 to 1.24 and writes 1.23.1, and needs no peer dependency.

- [#393](https://github.com/thomasfosterau/effect-document/pull/393) [`016f66e`](https://github.com/thomasfosterau/effect-document/commit/016f66eaf1ca797e8571dc83c1a5eca6c36bd485) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF writer embeds fonts: `makePdfWriter({ fonts })` takes TrueType and OpenType files for prose and code, sets each character in the first that has it, and embeds only the glyphs used, so Cyrillic, Greek, Chinese, Japanese and other text no longer becomes `?`. Text in a script that needs shaping is reported as `pdf.textNotShaped`. Output without `fonts` is unchanged.

  The PDF reader joins lines of Chinese and Japanese without a space, and no longer puts one after an `/ActualText` that covers several glyphs.

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader now limits what a file may decompress to, so a small crafted PDF can no longer exhaust memory. `makePdfReader({ limits })`, `openPdf` and `PdfFile.open` take `PdfLimits`: by default 256 MiB a stream, 512 MiB in total and 8 filters a stream. A file past one fails with a `ParseError` whose `code` is `"LimitExceeded"` (a `PdfFilterError` with that `code` from `/pdf/cos`). Raise `maxTotalSize` to read a file whose content streams really are that large. `PdfFile.decodeImage` decodes image data without counting it towards the total. A cross-reference stream whose rows have no width is now refused rather than read without end.

- [#386](https://github.com/thomasfosterau/effect-document/pull/386) [`f27573b`](https://github.com/thomasfosterau/effect-document/commit/f27573b552968a23e13fe2f573fbb395742cbe92) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF writer reports text it can't show. Characters outside WinAnsiEncoding (Greek, Cyrillic, CJK, most symbols) are still written as `?`, but a `pdf.charactersReplaced` diagnostic now says how many and which, so `convert` no longer calls such a conversion lossless and `onLoss: "fail"` stops it.

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A truncated preview is marked under the metadata key `"effect-document/truncated"` (was `"truncated"`), so it no longer overwrites a source file's own `truncated` metadata. **Breaking** only for code that reads `meta.truncated` directly: use `isTruncated`, `truncationOf` or `TRUNCATED_META_KEY`.

### Patch Changes

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - CSV previews (`maxRows`) find records with the CSV scanner itself, so the rows are always the first rows of a full read. A quote inside an unquoted field (`12" pizza`), a quote in a skipped line, blank lines and comment lines no longer make a preview read too much or too little, and `isTruncated` says exactly whether another record follows. A preview of bytes decodes only the part it needs.

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Repairing a PDF with a broken cross-reference table now takes the last definition of each object in the file. A newer copy in an object stream used to lose to an older plain one, so an edited file could read as it was before the edit.

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF text extraction loads a font shared by several pages, and parses a Form XObject painted more than once, only once per file.

- [#384](https://github.com/thomasfosterau/effect-document/pull/384) [`3d3b693`](https://github.com/thomasfosterau/effect-document/commit/3d3b693eb86ab7c82c930c9d7e4b4851f87ec9ec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Errors from `tsvFormat` say `format: "tsv"` (was `"csv"`), and `detect` logs a warning when a format's sniffer throws.

## 0.3.0

### Minor Changes

- [#316](https://github.com/thomasfosterau/effect-document/pull/316) [`102a40c`](https://github.com/thomasfosterau/effect-document/commit/102a40c7d6638ad06cb4c833516c2d8b4a25cc4b) Thanks [@dependabot](https://github.com/apps/dependabot)! - The optional `@thomasfosterau/effect-parse` peer is now `^0.6.1` (was `^0.5.0`). **Breaking** for apps on effect-parse 0.5: upgrade it to 0.6. A streamed CSV row longer than effect-parse's 64 MiB stream buffer now fails with a `ParseError` whose `code` is `"LimitExceeded"`.

- [#331](https://github.com/thomasfosterau/effect-document/pull/331) [`7dd147f`](https://github.com/thomasfosterau/effect-document/commit/7dd147f366f0c070fc4d87a8fa5369092f737908) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `effect` peer is now `^4.1.5` (was `^4.0.0`). **Breaking** for apps on an earlier effect 4: upgrade it to 4.1.5. The iWork protobuf wire reader (`parseMessage`, `readVarint`, `getPacked` and the `varint`, `field` and `message` parsers in `/iwork/codec`) now runs on `ProtobufReader` from `effect/protobuf`. Records and accessors are unchanged; a tag with field number 0 is now a `Malformed` error, and a wire error's `detail` is worded as `effect/protobuf` words it.

## 0.2.1

### Patch Changes

- [#322](https://github.com/thomasfosterau/effect-document/pull/322) [`52b9f4e`](https://github.com/thomasfosterau/effect-document/commit/52b9f4e0b1118fb5424be7d25a06da9425a48ca1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tidy doc comments: drop issue references and history.

## 0.2.0

### Minor Changes

- [#281](https://github.com/thomasfosterau/effect-document/pull/281) [`696d742`](https://github.com/thomasfosterau/effect-document/commit/696d7422206b969c3f8eaebcc8d27e1a6f4fd1c7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - feat: constructors for every remaining node ([#125](https://github.com/thomasfosterau/effect-document/issues/125)). Inlines: `space`, `softBreak`, `lineBreak`, `underline`, `strikeout`, `superscript`, `subscript`, `smallCaps`, `quoted`, `code`, `math`, `rawInline`, `image`, `note`, `span`. Blocks: `blockQuote`, `div`, `figure`, `definitionList`, `lineBlock`, `horizontalRule`, `rawBlock`. Shapes: `picture`, `placeholder`. Also `textInlines`, which splits text into `Str` / `Space` / `SoftBreak` runs as Pandoc's `text` builder does, and `normalizeInlines`.

- [#268](https://github.com/thomasfosterau/effect-document/pull/268) [`3e0954e`](https://github.com/thomasfosterau/effect-document/commit/3e0954e025986aa7767ff90ec5b4f59610806eb1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Format detection for import ([#188](https://github.com/thomasfosterau/effect-document/issues/188)). `detect(content, { formats, hints })` ranks the formats some content may be, each candidate with a `confidence` and an `evidence` string, and never fails. A format's optional `sniff` judges the content alone. Its `extensions` and `mimeTypes` (also new, also optional on `Format`) only break ties between equally sure sniffers. Every bundled format now has a sniffer: CSV, TSV, XLSX, DOCX, PPTX, PDF, RTF, Pages, Numbers and Keynote (`sniffCsv`, `sniffXlsx`, …). `candidateTables(doc)` lists a document's tabular regions: every worksheet, prose table and slide table shape, wherever it sits. Each comes with a locator, its name or caption, its size and a header guess, and a prose table also comes as a text grid with its merged cells listed.

- [#291](https://github.com/thomasfosterau/effect-document/pull/291) [`9fbd525`](https://github.com/thomasfosterau/effect-document/commit/9fbd525d777d434774757b63685d9c6f15e56bd3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - A new `./encoding` subpath detects and decodes the text encoding of bytes whose encoding isn't known ([#188](https://github.com/thomasfosterau/effect-document/issues/188)): `detectEncoding` returns the encoding (from a byte-order mark, UTF-16's zero bytes, valid UTF-8, or the Windows-1252 fallback) with a confidence and evidence, and `decodeText` decodes strictly with that encoding or one the caller picks, failing with a `ParseError` (`MalformedText`, at its byte offset) rather than replacing a byte. It is built on `@thomasfosterau/effect-ext`'s `/Encoding`, a new dependency that only this subpath loads.

- [#298](https://github.com/thomasfosterau/effect-document/pull/298) [`854070a`](https://github.com/thomasfosterau/effect-document/commit/854070a77368148754c03bb0322f0a5dd53ddea7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The iWork readers report a document whose `fileFormatVersion` is outside the versions they are known to read (provisionally Numbers 11 to 26, Keynote 3; Pages is not checked yet) as an `iwork.unknownFormatVersion` diagnostic, and read it anyway. Diagnostics gain a `notice` severity for something worth knowing that loses nothing: like `repaired`, it leaves a loss report lossless and never fails `convert`'s `onLoss: "fail"`; `losesNothing` says which severities do.

- [#275](https://github.com/thomasfosterau/effect-document/pull/275) [`3df84e0`](https://github.com/thomasfosterau/effect-document/commit/3df84e005ad5bf5dab07f6cbd34a3734765abe95) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - feat(iwork): the package metadata and a cross-component object resolver ([#101](https://github.com/thomasfosterau/effect-document/issues/101)). `readPackageMetadata` reads `Index/Metadata.iwa`: the file format version, each component's path and external references, and each data file's path under `Data/`. `makeObjectResolver` finds an archived object by identifier, decoding each component at most once and only when needed. `referenceAt` reads a `TSP.Reference` field. All three are on `./iwork/codec`.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`61294ad`](https://github.com/thomasfosterau/effect-document/commit/61294ad07ea91301591d8f8b3f0f3c9791413f9c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Readers and writers report non-fatal issues as diagnostics ([#112](https://github.com/thomasfosterau/effect-document/issues/112)): annotated warning log records (`logDiagnostic`, `DIAGNOSTIC_ANNOTATION`) that `convert` collects into the new `LossReport.diagnostics`, and `collectDiagnostics` returns beside any effect's result. A diagnostic other than `repaired` makes the report lossy and fails `onLoss: "fail"`. The XLSX writer reports each `NaN` or `±Infinity` written as `#NUM!` (`xlsx.nonFiniteNumber`) and each sheet renamed to a name Excel accepts (`xlsx.sheetRenamed`); a lenient iWork read reports each component it skipped (`iwork.componentSkipped`). `lossReport` takes the diagnostics as an optional second argument.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`6fbeb70`](https://github.com/thomasfosterau/effect-document/commit/6fbeb706af96264fdefa03357f868314959cb5f1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Loss reports say where and how badly ([#112](https://github.com/thomasfosterau/effect-document/issues/112)). Each `LossEntry` gains a `path` (block indexes from the document's top, then list item, slide, shape or table row indexes, a part such as `"notes"`, or a worksheet cell's A1 address) and a `severity` (`dropped-content`, `dropped-formatting` or `converted`). A `LossReport` gains a `summary` that groups its entries by feature and action, with a count and the first five paths. `LossEntry`, `LossReport` and their parts are now `Schema`s, so a report encodes to JSON. `convert` takes `onLoss: "allow" | "warn" | "fail"`: `"warn"` logs a warning per summary item, and `"fail"` fails with a `ConversionError` whose new `loss` field holds the report.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`f1e26ba`](https://github.com/thomasfosterau/effect-document/commit/f1e26ba9ff02588cd9b248da22e7adef1e218050) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - feat: a media bag for binary resources ([#113](https://github.com/thomasfosterau/effect-document/issues/113)). `Document.resources` holds `Resource`s (bytes, media type, file name; base64 in JSON) that nodes refer to by `resource:<id>` URLs, deduplicated by content through `withResource` / `addResource`. The new `doc.resources` feature is in `Html`, `Presentation` and `Full`, and `narrow` reports every resource it drops. `imageInfo` reads a PNG, JPEG, GIF or SVG's size and resolution from its header, and `emuExtent` sizes it for DOCX and PPTX.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`eff6893`](https://github.com/thomasfosterau/effect-document/commit/eff6893b14724a668d4c630fc525ec02f0ed9f05) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - feat: `narrow` degrades instead of dropping ([#111](https://github.com/thomasfosterau/effect-document/issues/111)). A `Worksheet` or `Table` sent to a target with neither tables nor worksheets becomes one paragraph per row, its cells tab-separated: CSV → RTF used to give an empty document. A `HorizontalRule` becomes a `***` paragraph, and an `Image` keeps its URL after its alt text. Each is reported as `converted`, not `dropped`.

- [#303](https://github.com/thomasfosterau/effect-document/pull/303) [`e0e840d`](https://github.com/thomasfosterau/effect-document/commit/e0e840d0e2766f18d3a29bbe8a31ce4e16df5c45) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - feat: OOXML package metadata ([#79](https://github.com/thomasfosterau/effect-document/issues/79)). The DOCX, XLSX and PPTX readers put `docProps/core.xml` and `docProps/app.xml` into `Document.meta` (`title`, `subject`, `author`, `keywords`, `description`, `lastModifiedBy`, `revision`, `category`, `contentStatus`, `lang`, `created`, `modified`, and `creator` for the application, the keys the PDF format uses), and the writers write them back, adding the property parts to DOCX and PPTX packages. An unreadable part is a `<format>.metadataUnreadable` diagnostic; a `created` or `modified` that is not W3CDTF is skipped with `<format>.metadataSkipped`.

- [#267](https://github.com/thomasfosterau/effect-document/pull/267) [`8515dcb`](https://github.com/thomasfosterau/effect-document/commit/8515dcb254f1bb2d7b397b9be55e36b44ece62ad) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `ParseError.code` is now a shared union every reader fills ([#127](https://github.com/thomasfosterau/effect-document/issues/127)): `InvalidContainer`, `WrongFormat`, `MissingPart`, `Encrypted`, `MalformedXml`, `MalformedBinary`, `MalformedText`, `LimitExceeded` and `Unsupported`, so a caller can branch on the kind of failure instead of its message. `ParseError.position` gains `part`, `offset`, `component`, `object`, `sheet` and `cell`: a malformed OOXML part names the part, a PDF syntax error its byte offset, an iWork failure its component and object, and an XLSX over its cell limit the sheet. The XLSX reader's `maxCells` failure now carries `LimitExceeded`, and a non-zip OOXML input fails as `InvalidContainer` rather than with fflate's message. `ParseErrorCode` and `SourcePosition` are exported.

- [#307](https://github.com/thomasfosterau/effect-document/pull/307) [`15b5ab9`](https://github.com/thomasfosterau/effect-document/commit/15b5ab98eaebfb3657ff82baf88254b624b6d4e0) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PPTX reader resolves master, layout and presentation inheritance ([#82](https://github.com/thomasfosterau/effect-document/issues/82)): a paragraph's bullet, numbering start, left margin and bold / italic / underline / strike now come from the shape's list style, the matching layout and master placeholders, the master's text styles and the presentation's defaults, so the bullet lists of real decks are read (they were lost). A slide's `layout` is its layout's name, under the new read-only `deck.layout` feature (`PptxRead`; `narrow` to `Pptx` drops it and reports it). A slide with no layout, or a layout with no master, reads as before and reports a `pptx.layoutMissing` / `pptx.masterMissing` diagnostic.

- [#268](https://github.com/thomasfosterau/effect-document/pull/268) [`2a64ad5`](https://github.com/thomasfosterau/effect-document/commit/2a64ad514b743f9fe97aff7bfbb6e312ff8b82d6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Preview reads ([#188](https://github.com/thomasfosterau/effect-document/issues/188)). The CSV and XLSX readers take `maxRows`. CSV reads at most that many records after `skipRows` (a header row counts as one) and never parses the rest of the input; XLSX keeps at most that many rows of each sheet. A document cut short carries `meta.truncated` (`{ maxRows, sheets }`), which `isTruncated` and `truncationOf` read, so a preview never passes for the whole file.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`f19ef15`](https://github.com/thomasfosterau/effect-document/commit/f19ef1575da1a63170d1a8ab32c44a38b5a2edab) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The profile algebra ([#126](https://github.com/thomasfosterau/effect-document/issues/126)): `unionProfiles`, `intersectProfiles`, `withoutFeatures` and `extendProfile` build profiles from profiles. Each is typed at the type level and at run time, and structural rules combine as the operation implies. `isSubProfile(a, b)` and the type `IsSubProfile<A, B>` ask whether one profile's documents all fit another, and `profileOf(doc)` gives the smallest profile a document fits.

- [#268](https://github.com/thomasfosterau/effect-document/pull/268) [`aa4c59b`](https://github.com/thomasfosterau/effect-document/commit/aa4c59b04538ae5540c02dc77e630f19cd407d0f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `Csv.sniffDialect(text)` finds the CSV dialect of a bounded sample (the first 64 KiB, [#188](https://github.com/thomasfosterau/effect-document/issues/188)): the separator (comma, semicolon, tab or pipe), the line break, any preamble lines to skip, and whether the first row is a header, using the reader's own rule. It returns them as reader options, with a confidence and an evidence string.

- [#265](https://github.com/thomasfosterau/effect-document/pull/265) [`cfc1380`](https://github.com/thomasfosterau/effect-document/commit/cfc13808b33e248adb0f140999ab44942716fac4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Profiles take two more kinds of structural rule ([#126](https://github.com/thomasfosterau/effect-document/issues/126)). `onlyWithin` allows a feature only inside a given node, optionally one whose field holds one of a set of values. `fieldValues` restricts the values a node's own field may hold. `is` / `validate` reject a document that breaks one, and `narrow` converts the node as if the profile lacked the feature there, with the rule's reason in the loss entry. `Profile` gains `onlyWithin` and `fieldValues` (both empty unless given).

  The PPTX write profile now includes `block.header`, at level 1 and in a title placeholder only ([#196](https://github.com/thomasfosterau/effect-document/issues/196)). The writer writes such a header as the slide's title, and the reader reads it back as one, so converting a deck with slide titles to PPTX is lossless. A header anywhere else narrows to a paragraph, and the loss report says why. `PptxRead` is now the same profile as `Pptx`. `TITLE_PLACEHOLDER_TYPES` is exported.

- [#304](https://github.com/thomasfosterau/effect-document/pull/304) [`7a73756`](https://github.com/thomasfosterau/effect-document/commit/7a737560f990934dddcde5be36532a1fd8776a19) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Cell comments. The schema gains `Comment` (author, initials, date, resolved mark, body blocks and replies, shared with the prose comments to come) and `CellComment`, and `Worksheet.comments` lists a sheet's, under the new `review.comments` and `review.threads` features (`Spreadsheet` and `Full` allow both). `narrow` drops comments for a profile without them, puts them in notes when a worksheet becomes a prose table, and folds a thread into its comment for a profile without threads, reporting each. `withSheetComments` sets a sheet's comments and `withSheetLayout` carries them. XLSX reads legacy notes and Excel's threaded comments (replies, resolved marks, dates and authors) and writes legacy notes with the VML drawing Excel shows them with; the `Xlsx` profile has `review.comments` and `XlsxRead` also `review.threads`.

- [#297](https://github.com/thomasfosterau/effect-document/pull/297) [`f3d1902`](https://github.com/thomasfosterau/effect-document/commit/f3d1902f4d31ccd183437013ea3bd629422c758b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Hidden rows, columns and worksheets. The schema gains `SheetRow.hidden`, `SheetColumn.hidden` and `Worksheet.visibility` (`"hidden"` or `"veryHidden"`), all under the new `sheet.hidden` feature; `narrow` shows them for a profile without it and reports each kind as a loss. `withSheetLayout` takes an optional visibility. XLSX reads and writes `hidden="1"` on rows and columns and `<sheet state>`, opens a workbook whose first sheet is hidden on its first shown one, and refuses to write a workbook with every sheet hidden.

- [#299](https://github.com/thomasfosterau/effect-document/pull/299) [`62fd042`](https://github.com/thomasfosterau/effect-document/commit/62fd042208fe81428ee523e0c9e2b5b72831bbf4) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reads and writes cell hyperlinks: a linked cell is a `CellRichText` whose one run is a `Link` (a URL, or a place in the workbook as `#Sheet!A1`, with its tooltip as the target's `title`). A link on a cell that holds no text is dropped with an `xlsx.hyperlinkDropped` diagnostic. Profiles gain a fourth structural rule, `whole` (`Whole`, `breaksWhole`): a feature that must be the whole of a container's content, which `is`, `validate` and `narrow` enforce. The XLSX profiles keep a `Link` to a rich cell's only run with it, `narrow` widening a link over part of a cell over all of it, and the writer refuses a cell that breaks it.

- [#295](https://github.com/thomasfosterau/effect-document/pull/295) [`ff31307`](https://github.com/thomasfosterau/effect-document/commit/ff31307b715066e7cf3192cfcd7e23f265041fad) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reads and writes rich shared strings: a cell whose runs carry bold, italic, underline, strikethrough or superscript / subscript reads as a `CellRichText` and is written back as formatted runs, so the `Xlsx` profile gains `cell.richText` and those inline marks. Fonts, sizes and colours are not kept.

- [#292](https://github.com/thomasfosterau/effect-document/pull/292) [`18ceae9`](https://github.com/thomasfosterau/effect-document/commit/18ceae9299593cd26c710b7c5922aedce9d92a3f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reads and writes custom row heights ([#66](https://github.com/thomasfosterau/effect-document/issues/66)): a `<row>` whose `customHeight` is set becomes a `SheetRow` with its `height` (in points), a row that has only a height is kept as an empty `SheetRow`, and the writer writes `SheetRow.height` as `ht` with `customHeight="1"`, failing with a `WriteError` on a height that is not a finite, non-negative number. A height Excel only computed is not read. A row with only a height counts as one cell toward the reader's `maxCells`.

- [#289](https://github.com/thomasfosterau/effect-document/pull/289) [`ffc5984`](https://github.com/thomasfosterau/effect-document/commit/ffc5984c0375ef6c1e9d004a1bd0b43ed47bdc49) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reads and writes column widths (`<cols>`, as `Worksheet.columns`) and merged ranges (`<mergeCells>`, as `Worksheet.merges`), so the `Xlsx` profile now includes `sheet.columns` and `sheet.merges` and a conversion keeps them ([#66](https://github.com/thomasfosterau/effect-document/issues/66)). The writer writes consecutive columns of one width as one `<col>` and fails with a `WriteError` on a merge whose corners are not cell positions; the reader fails with a `ParseError` on a merge `ref` that is not an A1 range. New: `withSheetLayout`, a worksheet with its columns and merges set and its rows kept unchecked.

- [#306](https://github.com/thomasfosterau/effect-document/pull/306) [`db6f73e`](https://github.com/thomasfosterau/effect-document/commit/db6f73e6961611d30d9d6db63ac240b806b67b24) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX writes threaded comments ([#67](https://github.com/thomasfosterau/effect-document/issues/67)). A comment with replies or a resolved mark is written as Excel writes a thread: `xl/threadedComments/threadedCommentN.xml`, the workbook's `xl/persons/person.xml` and the legacy placeholder note beside it, with ids derived from the sheet, cell and place in the thread so output stays byte-reproducible. The `Xlsx` profile gains `review.threads`, and a thread's replies, resolved mark, dates and authors round-trip. A threaded comment is plain text, so a structural rule keeps bold, italic and the other marks out of `review.threads` (a thread's comments are now inside `review.threads` as well as `review.comments`, for `notWithin` / `onlyWithin` rules), and `narrow` unwraps them with a loss entry. `isThreadComment` is the test behind `review.threads`. The writer reports what Excel's threads can't hold as diagnostics: `xlsx.commentMetadataDropped` (initials, and the date of a comment that is no thread) and the new `xlsx.threadReshaped` (replies to replies are flattened, and replies are read back in time order). The reader reads a `done="0"` as `resolved: false` and a person with no name as no author.

### Patch Changes

- [#262](https://github.com/thomasfosterau/effect-document/pull/262) [`45c1288`](https://github.com/thomasfosterau/effect-document/commit/45c1288259814e3e71bbc611d3793bbe436f55b7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Ship `CHANGELOG.md` in the published tarball, so the release notes can be read from `node_modules` ([#251](https://github.com/thomasfosterau/effect-document/issues/251)). `table()` and `rewritePdf` no longer overflow the stack on more than about 100k rows or objects, and the PDF text layout, CMap and OCR line code no longer spread a whole list into `Math.min` ([#225](https://github.com/thomasfosterau/effect-document/issues/225)). `new SheetRow` and `new Worksheet` now reject an object that isn't a cell node, where they used to turn `{ col: 0 }` into a blank cell ([#228](https://github.com/thomasfosterau/effect-document/issues/228)).

- [#300](https://github.com/thomasfosterau/effect-document/pull/300) [`830ad18`](https://github.com/thomasfosterau/effect-document/commit/830ad18c4428cbc15410a283745f0412ed6d88dc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The iWork readers take their protobuf type ids and field numbers from a module generated from a vendored snapshot of keynote-parser's and numbers-parser's `.proto` files (`vpx packages/core/scripts/generate-iwork-schema.ts`), instead of hand-written constants. No change in behaviour.

- [#275](https://github.com/thomasfosterau/effect-document/pull/275) [`119de4e`](https://github.com/thomasfosterau/effect-document/commit/119de4e698f2eaeb4be51662b6259be6028911f6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(iwork): the Keynote reader orders slides by the show's slide tree (`KN.ShowArchive` → slide nodes, nested slides after their parent) through the object resolver, not by component id ([#99](https://github.com/thomasfosterau/effect-document/issues/99)). A package without a slide tree keeps the component order.

- [#267](https://github.com/thomasfosterau/effect-document/pull/267) [`a9e4f53`](https://github.com/thomasfosterau/effect-document/commit/a9e4f53c5a33cce7921f17c31a09f2a2134096a1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(ooxml): an encrypted (password-protected) Office file or a legacy binary `.xls` / `.doc` / `.ppt` (a Compound File Binary container) now fails with code `Encrypted` and says what it is, and a zip without its central directory says it is truncated. Both used to fail as "invalid zip data" ([#173](https://github.com/thomasfosterau/effect-document/issues/173)).

- [#284](https://github.com/thomasfosterau/effect-document/pull/284) [`4c3a3c8`](https://github.com/thomasfosterau/effect-document/commit/4c3a3c8a850b03412c0912ca53d3d045865e8aba) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(pdf): a file without its `%PDF-` header is read when an object definition starts it, repaired by the object scan, as pdf.js reads it ([#173](https://github.com/thomasfosterau/effect-document/issues/173)). Anything else without a header is still refused.

- [#294](https://github.com/thomasfosterau/effect-document/pull/294) [`d141d49`](https://github.com/thomasfosterau/effect-document/commit/d141d49ca913ceec50e0a0df7ad11e95e61e8a23) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `detect` recognises a PDF without its `%PDF-` header when an object definition opens it, as the PDF reader already reads such a file ([#173](https://github.com/thomasfosterau/effect-document/issues/173)), instead of ranking it as CSV ([#188](https://github.com/thomasfosterau/effect-document/issues/188)). `opensWithObject` (in `./pdf/cos`) is the check both use.

- [#280](https://github.com/thomasfosterau/effect-document/pull/280) [`f3fb988`](https://github.com/thomasfosterau/effect-document/commit/f3fb9888e08c1c51759af680a791b403357392c8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(csv): `synthesizeTable` / `synthesizeDocument` with `seed: 0` no longer produce fields that are all `a`, and a negative seed no longer produces empty fields ([#92](https://github.com/thomasfosterau/effect-document/issues/92)). Any number is now a valid seed, and seeds that already worked give the same tables as before.

- [#284](https://github.com/thomasfosterau/effect-document/pull/284) [`7a04ac9`](https://github.com/thomasfosterau/effect-document/commit/7a04ac93de24a0f99fff2edfbc35f104afed58e8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(xlsx): a sheet the workbook lists with no relationship id (a leftover VBA module, Apache POI bug 60825) now reads as an empty worksheet tagged `kind: "unlinked"`, instead of failing the whole workbook ([#173](https://github.com/thomasfosterau/effect-document/issues/173)).

- [#278](https://github.com/thomasfosterau/effect-document/pull/278) [`7154256`](https://github.com/thomasfosterau/effect-document/commit/71542566ff10deb39d27b95464e00d5f51e3c463) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - fix(ooxml): DOCX, XLSX and PPTX writing no longer fails on hosts west of UTC ("date not in range 1980-2099"), and writes the same bytes in every time zone. fflate encodes zip timestamps in local time, so the fixed 1980-01-01 timestamp is now built from local fields.

## 0.1.0

### Minor Changes

- [#167](https://github.com/thomasfosterau/effect-document/pull/167) [`925f0d2`](https://github.com/thomasfosterau/effect-document/commit/925f0d2720f35aab16225baaf9aa59a7a474d739) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - New reader defaults, by owner decision on [#88](https://github.com/thomasfosterau/effect-document/issues/88):

  - The CSV reader sniffs the header row when `treatFirstRowAsHeader` is unset. The first row is the header when it has at least two rows, every value in the first row is non-empty text, and at least one column below it is all numbers or booleans (like Python's `csv.Sniffer.has_header`). An explicit `true` or `false` overrides the sniff. The header row is read as text and left out of inference. The scanners and `readStream` still default to no header.
  - Type inference is per-column by default (`inference` defaults to `"column"`): a column is numeric or boolean only if every value in it is, and otherwise the whole column stays text. Pass `inference: "cell"` for the previous value-by-value inference.

- [#9](https://github.com/thomasfosterau/effect-document/pull/9) [`c6badbd`](https://github.com/thomasfosterau/effect-document/commit/c6badbdff77ba6b5f695d4fc1a5ca11ca39082dc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Rewrite the CSV scanner on `@thomasfosterau/effect-parse`.

  - Quoted fields may now contain line breaks (RFC 4180), so fields the CSV writer quotes for embedded newlines read back intact.
  - Bare CR line endings are accepted (previously a bare `\r` inside a line hung the scanner).
  - An unclosed quote is a `ParseError` with its row and column, instead of being silently closed at the end of the line.
  - New `scanCsvStream(chunks, dialect, options)` scans a `Stream` of text chunks and emits each row as soon as it is complete. `readStream` uses it, so rows are no longer all scanned up front.
  - `scanCsv` uses a compiled, cached grammar: about 14x faster on a 4.5 MB file.

- [#230](https://github.com/thomasfosterau/effect-document/pull/230) [`18a46fb`](https://github.com/thomasfosterau/effect-document/commit/18a46fbfacff09e553bb132f22f6bf36e1c5028a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `readCsvRows`, which reads CSV text into rows of plain typed values (strings, numbers, booleans and `null`) with the same header handling and type inference as the reader, without building a document, and the `CsvValue` and `CsvRows` types. Long decimals (16 digits and more) are now classified and read from their digits without the regular expression, which makes reading full-precision floats several times faster for both `read` and `readCsvRows`. A quoted field with doubled wrappers is now unquoted, and a field is quoted on write, by joining the slices between its wrappers rather than with `replaceAll` (and a quoted field with no wrapper in it is not searched again), which makes reading and writing quoted CSV about a third faster. A row of numbers is held as an array of unboxed doubles (a table of numbers holds what uDSV's does: 10.5 MB on the benchmark table, from 15). New `exactNumbers` inference option (default `true`): `false` reads every value the number grammar matches as `Number` of it, whatever its digits, as d3-dsv and uDSV do. The string scan no longer tracks whether a row is all numbers (only the typed readers do), and a text with no wrapper in it is scanned with quoting off. Text with no wrapper in it is scanned by loops of their own (the string scan's slices each field with no reader between), which brings `scanCsv` level with uDSV's string parse on most tables.

- [#166](https://github.com/thomasfosterau/effect-document/pull/166) [`bfeeb6f`](https://github.com/thomasfosterau/effect-document/commit/bfeeb6f0c06d1de45348c98e28cf42c7acd4c9ce) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add a `validateHeaders` scan option. When set, a header row with an empty or whitespace-only name, or a name used twice, fails with a `ParseError` that gives the column. This applies to the first row and to `providedHeaders`, in both `scanCsv` and `scanCsvStream`. It is off by default, so such headers are still kept as they are.

- [#187](https://github.com/thomasfosterau/effect-document/pull/187) [`daabfef`](https://github.com/thomasfosterau/effect-document/commit/daabfef78c438cd6da16b8b37548b75c9b55638e) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add an `escapeChar` writer option ([#89](https://github.com/thomasfosterau/effect-document/issues/89)), as Python's `escapechar` with `doublequote=False`: a wrapper inside a quoted field is written after the escape character instead of being doubled. It fails closed: a field holding the escape character itself fails the write, and `quoting: "none"` still fails on a field that needs quotes rather than escaping its separators or line breaks. An `escapeChar` that is not one character, or that is the separator, the wrapper or a line break, fails the write (or the stream). `formatNumber` now accepts an explicit `undefined`. The README documents the writer options and the formula-injection risk `escapeFormulae` guards against.

- [#150](https://github.com/thomasfosterau/effect-document/pull/150) [`6d725f0`](https://github.com/thomasfosterau/effect-document/commit/6d725f09bfcff05196c598540e3945f3d671f94d) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Deeply nested documents no longer overflow the stack in feature collection (`Profile.is`, `validate`, `collectFeatures`) or in the text collapse (`blocksToText`, `inlinesToText`, `cellToText`, `shapeToText`): these walks now use an explicit stack.

  New in core: `nestingDepth` / `blocksNestingDepth` (iterative), `DEFAULT_MAX_NESTING_DEPTH` (128, below the depth at which Schema encoding of nested tables overflows the stack), `limitNestingDepth`, and an optional `ParseError.code` (`"LimitExceeded"`). The DOCX and PDF readers, whose nesting follows the input, take a `maxDepth` option and fail with a `LimitExceeded` ParseError past it.

- [#213](https://github.com/thomasfosterau/effect-document/pull/213) [`8fde077`](https://github.com/thomasfosterau/effect-document/commit/8fde077dc9858e50540b07bec0b578f193ce998a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX keeps ids on bookmarked text ([#184](https://github.com/thomasfosterau/effect-document/issues/184)): a bookmark that isn't a heading's id reads as a `Span` with the bookmark's name as its id (an empty bookmark, a place to link to, as an empty span), and a `Span` with an id is written as a bookmark around its runs, so a `#id` link lands on it. The DOCX profile adds `inline.span` and `attr.id.span`. A heading's id is now only a bookmark around the whole heading; one around part of it is a span inside the heading. Word's hidden bookmarks (`_GoBack`, `_Toc…`) are still kept only when a link goes to them. A span without an id says nothing, so its content is written without one.

- [#9](https://github.com/thomasfosterau/effect-document/pull/9) [`574c067`](https://github.com/thomasfosterau/effect-document/commit/574c067407cd2cf4473258f13c4ae3fdf7820f75) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Migrate to Effect 4. The `effect` peer dependency is now `^4.0.0`.

  - Node schemas use the Effect 4 Schema API (`Schema.Union([...])`, `Schema.Literals([...])`, `Schema.Record(key, value)`, `Schema.Codec`). Encode and decode with `Schema.encodeEffect` / `Schema.decodeEffect`.
  - `CellDate` still encodes to an ISO-8601 string (`Schema.DateFromString`).
  - `Profile.schema` is typed as `Schema.Codec<Doc<F>, DocumentEncoded>`.
  - `makeReaderTag` / `makeWriterTag` return `Context.Service` keys.

- [#229](https://github.com/thomasfosterau/effect-document/pull/229) [`5bab91e`](https://github.com/thomasfosterau/effect-document/commit/5bab91e2dba0bfd60336d1bcd0bde5ed0559b162) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Building documents is several times faster. `cell.text` / `number` / `boolean` / `blank`, `str`, `sheetRow` and `worksheet` no longer run the `Schema.Class` constructor's schema pass when their input is already valid; they build the same node directly (an instance of its class, `Equal.equals` to the one `new` builds, with the same keys). Invalid input still fails as before. Text cells and indexed cells are built by constructor functions sized to their fields (40 bytes a node rather than 56), and `cell.boolean` / `cell.blank` return one shared instance per value, since nodes are immutable. `cellToText` reads a cell's value directly, without the general text collapse. New: `sparseRow(index, [[col, cell], …], height?)`, the same fast constructor for rows whose cells skip columns, which fails as `new SheetRow` does on columns out of order, `worksheetFromRows(name, rows)`, a worksheet of rows already built, which checks their order as `new Worksheet` does, `sheetRowFrom(index, items, toCell)`, `sheetRow` without the array of cells in between, and `indexedCell(col, cell)` / `sheetRowOf(index, indexedCells)`, so a reader can place one immutable indexed cell in many rows.

  `narrow` keeps the worksheets, rows and cells it leaves unchanged instead of rebuilding them (nodes are immutable), so `convert` from a spreadsheet to a format that can hold its cells copies nothing. Rows are built with a constructor function too (48 bytes), and a row's guard checks numbers first.

- [#248](https://github.com/thomasfosterau/effect-document/pull/248) [`9ffb755`](https://github.com/thomasfosterau/effect-document/commit/9ffb7554d4b7e3bb8313f640d434884617d3fd3b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The formats are nested subpaths of this package, none of them on the root barrel: `@thomasfosterau/effect-document` itself is the schema, the profile system, the Reader/Writer/Format abstractions and `convert`, with the built-in profiles also on `./profiles` and the IO layer on `./io`.

  - `@thomasfosterau/effect-document/csv`: CSV / TSV.
  - `@thomasfosterau/effect-document/rtf`: RTF.
  - `@thomasfosterau/effect-document/ooxml`: the `Xlsx`, `Docx` and `Pptx` namespaces, also on `./ooxml/xlsx`, `./ooxml/docx` and `./ooxml/pptx`.
  - `@thomasfosterau/effect-document/pdf`: PDF, with the object layer on `./pdf/cos`.
  - `@thomasfosterau/effect-document/iwork`: the `Pages`, `Numbers`, `Keynote` and container `Codec` namespaces, also on `./iwork/pages`, `./iwork/numbers`, `./iwork/keynote` and `./iwork/codec`.

  `fflate` (ZIP and DEFLATE) is a dependency, reached only from `./ooxml*`, `./pdf*` and `./iwork*`. `@thomasfosterau/effect-parse` is an optional peer (`^0.4.1`), reached only from `./csv`, `./rtf`, `./ooxml*` and `./iwork*`: install it to use those. The root entry, `./schema`, `./profile`, `./profiles` and `./io` reach neither, and `./pdf` does not reach effect-parse.

  ```ts
  import { convert } from "@thomasfosterau/effect-document";
  import * as Csv from "@thomasfosterau/effect-document/csv";
  import { Xlsx } from "@thomasfosterau/effect-document/ooxml";
  ```

- [#160](https://github.com/thomasfosterau/effect-document/pull/160) [`bd639a7`](https://github.com/thomasfosterau/effect-document/commit/bd639a7a318d5de3b40f14b5584c45a2d9f6d702) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Profiles no longer overclaim ([#109](https://github.com/thomasfosterau/effect-document/issues/109)).

  `Format<R, W = R>` now has separate `readProfile` and `writeProfile` fields in place of `profile`. A format's write profile is what its writer preserves through `read(write(doc))`, and `convert` narrows to it, so anything a writer would silently drop or downgrade is now reported in the loss report.

  Trimmed to what round-trips today:

  - **XLSX:** new `Xlsx` (write) and `XlsxRead` profiles replace the full `Spreadsheet` profile. Columns, merges, styles, rich text, attributes and dates are not preserved.
  - **DOCX:** code blocks, block quotes, divs, line blocks, rules, inline code and quotations are not preserved.
  - **PPTX and RTF:** headers are not preserved.
  - **PDF:** new `PdfWrite` profile. Block quotes, rules, line breaks, underline and strikeout are not preserved.

  A new integration test round-trips a sample of every write-profile feature for every format, so profile drift fails CI.

- [#7](https://github.com/thomasfosterau/effect-document/pull/7) [`e47a449`](https://github.com/thomasfosterau/effect-document/commit/e47a449befe530adf98594e760349ed4eab443c1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add experimental, read-only Apple iWork support (Pages / Numbers / Keynote) plus a dependency-free container codec.

  iWork '13+ files are reverse-engineered binary bundles - a zip of `.iwa` components holding Protobuf messages wrapped in a non-standard Snappy variant. This adds `@thomasfosterau/effect-document/iwork`: a from-scratch, dependency-free codec for the whole container stack (the Snappy _block_ format, IWA chunk framing, a generic schema-free Protobuf wire reader, the archived-object stream, and the zip-bundle opener), verified byte-for-byte against real Apple files.

  On top of it, read-only readers extract text:

  - **Keynote** (`.key`): slide text -> a presentation document (validated against a real Apple `.key` fixture).
  - **Pages** (`.pages`): body text -> a prose document (best-effort; no public Pages fixtures exist to validate against).
  - **Numbers** (`.numbers`): sheet structure (names -> empty worksheets); cell values are deferred (Numbers stores them in a hand-packed binary blob).

  Password-protected documents are detected (top-level `.iwph`) and refused. Writing iWork files requires the proprietary, version-specific object-graph schemas and is a future phase. The readers are experimental and version-sensitive.

- [#9](https://github.com/thomasfosterau/effect-document/pull/9) [`6f9eff3`](https://github.com/thomasfosterau/effect-document/commit/6f9eff3a0cf51c8ec1aa9a38f2bcb429b71cb4dc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Parse OOXML parts with an `@thomasfosterau/effect-parse` grammar.

  - Malformed XML now fails with a positioned `ParseError` (line, column and what was expected) rather than a bare `Error`. `parseXml` still throws; the new `parseXmlResult` returns a `Result` instead.
  - Closing tags must match their element (`<a><b></a>` is an error, reported at `<b>`), and content after the root element is rejected. A leading byte order mark is accepted.
  - Output is unchanged: all 617 XML parts of python-docx's Word test files parse identically, at the same speed (about 10% faster on a 7.9 MB worksheet).

- [#12](https://github.com/thomasfosterau/effect-document/pull/12) [`a812c0c`](https://github.com/thomasfosterau/effect-document/commit/a812c0cb517d3ce90042e04000aeb8219d3b9013) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `@thomasfosterau/effect-document/pdf`: a PDF reader and writer with its own profile (`Pdf`), built on a dependency-light PDF object layer.

  - **Reading** extracts each page's positioned text (simple and Type 0 fonts, `/ToUnicode` CMaps, standard encodings and `/Differences`, `/ActualText`, Form XObjects, rotated pages) and infers prose from the layout: headings ranked by font size, paragraphs (joined across page breaks), bullet/ordered/ nested lists, code blocks, bold, italic, inline code, and links from link annotations. The document information dictionary becomes the metadata. Encrypted files are refused.
  - **Writing** typesets headings, word-wrapped paragraphs, nested lists, code blocks, block quotes, rules, bold/italic/underline/strikeout, inline code and clickable links onto A4/Letter/custom pages with the standard 14 fonts (WinAnsi characters only).
  - **`@thomasfosterau/effect-document/pdf/cos`**, the object layer: the object model, a lenient parser, stream filters (Flate with predictors, LZW, ASCIIHex, ASCII85, RunLength), `PdfFile` for opening files (xref tables and streams, object streams, incremental updates, and repair of damaged files), content-stream tokenizing, and `PdfBuilder` / `rewritePdf` for writing.

- [#172](https://github.com/thomasfosterau/effect-document/pull/172) [`21ce6b3`](https://github.com/thomasfosterau/effect-document/commit/21ce6b304f7af1a2c978dab529ab9424ce0d822f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Scanned pages: the reader lists pages that paint images but have no text in the document's `pagesWithoutText` metadata, and OCRs them when given an engine. The new `ocr` reader option (or the `OcrEngine` service with `PdfOcrReaderLive`) takes any engine implementing `OcrEngineShape`; none is bundled. The engine receives each image as the file stores it: JPEG, JPEG 2000, CCITT and JBIG2 data are passed through encoded, and other images arrive as decoded gray, RGB or CMYK samples. The words it returns are laid out like any other text. `PageText` gains `images`, and `decodeFilters` now also returns the image codec's `imageParms`.

- [#211](https://github.com/thomasfosterau/effect-document/pull/211) [`7bbb9d7`](https://github.com/thomasfosterau/effect-document/commit/7bbb9d761076e5f2701d4fe9ed4fce8b31cdaa5f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF writer writes a document outline (bookmarks) from the headings, nested by level, each item going to the top of its heading ([#20](https://github.com/thomasfosterau/effect-document/issues/20), [#198](https://github.com/thomasfosterau/effect-document/issues/198)). The layout reader, for an untagged file, takes a heading's level from the outline item with its text (its depth), and ranks the rest by size as before.

- [#224](https://github.com/thomasfosterau/effect-document/pull/224) [`cfb5d66`](https://github.com/thomasfosterau/effect-document/commit/cfb5d66e0ba58e731ef3f5de5e9f8afcc5496c35) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `PdfWrite` allows inline code again ([#212](https://github.com/thomasfosterau/effect-document/issues/212)). The writer tags its output and the reader takes blocks from the tags, so a `Code` inline stays inside its paragraph through `read(write(doc))`; `convert` to PDF no longer narrows inline code away with a loss entry.

- [#209](https://github.com/thomasfosterau/effect-document/pull/209) [`1411a17`](https://github.com/thomasfosterau/effect-document/commit/1411a17e1c2c4effd6852cd7207fe8cd7d865e48) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Ids are now allowed per node ([#184](https://github.com/thomasfosterau/effect-document/issues/184)). Each node kind that carries attributes has an id facet (`attr.id.header`, `attr.id.link`, …, see `IdFeature` and `ID_FEATURE`). A profile that lists `attr.id` gets all of them, so existing profiles allow ids everywhere as before; a profile can instead list only the nodes its format keeps ids on. `collectFeatures` reports a document's ids as their nodes' facets, and `narrow` keeps an id only where the target allows it there. A dropped id's loss entry now names the node's facet: `attr.id.link`, say, where it used to say `attr.id`.

  `narrow` now also narrows the attributes of code blocks and definition lists, and the contents of definition lists and line blocks, which it used to pass through unchanged.

  DOCX keeps heading ids: a heading's first bookmark reads as its id (Word's hidden `_GoBack` / `_Toc…` bookmarks only when a link goes to them), and a heading's id is written as a bookmark around it, so a `#id` link lands on it. The DOCX profile adds `attr.id.header` and no other id facet.

- [#234](https://github.com/thomasfosterau/effect-document/pull/234) [`4ad411a`](https://github.com/thomasfosterau/effect-document/commit/4ad411a751171806ecdd7616e1439ae090346b78) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Plain rows ([#227](https://github.com/thomasfosterau/effect-document/issues/227)): a worksheet's `rows` may hold a row's cells alone, a `PlainRow`, standing for the unstyled `SheetRow` one past the row before it (row 0 when first) with no height. It is a bare array in JSON (`{ "rows": [[1, "a"], [2, "b"]] }`), and the stack-safe codec reads and writes it. `Worksheet.rows` widens to `ReadonlyArray<SheetRow | PlainRow>`: read rows through the new `rowsOf` (nodes, a plain row's built on demand), `rowIndexes` and `rowCellsOf` (no nodes), or `isPlainRow`; `rowEntries` and `cellAt` accept either form. `worksheetFromRows` accepts plain rows, with an optional `numberRows` hint (positions of rows of plain numbers, checked without boxing them). `worksheetOfTrustedRows(name, rows)` (owner decision on [#227](https://github.com/thomasfosterau/effect-document/issues/227)) takes rows a reader built valid itself without checking a cell, as `trustAs` takes a document's profile; anything else should go through `worksheetFromRows`. The CSV reader's documents now hold plain rows and are built with it, so a read builds no node and runs no check per row: `read` of a 100k-row table of 17-digit floats goes from 1.21x uDSV's `typedArrs` to level with it (and ahead of it on a table of numbers). The XLSX reader writes a row that follows on from the one before as a plain row.

- [#231](https://github.com/thomasfosterau/effect-document/pull/231) [`d79201b`](https://github.com/thomasfosterau/effect-document/commit/d79201b601e8bc5c776fd585d8cd37d9791aa35f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - **Breaking:** a worksheet row's cells are positional ([#226](https://github.com/thomasfosterau/effect-document/issues/226)). `SheetRow.cells` is `ReadonlyArray<SheetCell | undefined>`: the cell at array position `n` is in column `n`, `undefined` is a gap, and the last position holds a cell. In JSON a gap is `null`, so a row is `{ index, cells: [cell, null, cell] }` where it was `{ index, cells: [{ col, cell }, …] }`; documents encoded before this change no longer decode. A position may also be a plain cell: a finite number, string or boolean standing for its unstyled `CellNumber` / `CellText` / `CellBoolean`, written as the bare JSON value (`PlainCell`); read cells through the new `cellOf` / `cellAt`, or `rowEntries`, which always give the node (a plain cell and its node are the same cell, but not `Equal`). The CSV and XLSX readers write plain cells. `IndexedCell` and `indexedCell` are removed. `sheetRow` takes cells with gaps (and copies the array), `sheetRowOf` now takes positional cells and keeps the array it is given, `sparseRow` builds the positional row from `[column, cell]` entries, and the new `rowEntries(row)` lists the cells a row holds with their columns.

  A plain value is now no object at all (it was two), so a CSV document of unique numbers is about a quarter of its former size (83 → 21 MB on the benchmark table) and `read` is faster than d3-dsv's `autoType` on every benchmark table; an XLSX document is half the size. Rows remain sparse (a worksheet holds only the rows it has), but a far-right cell costs its row's width: the XLSX reader's `maxCells` now bounds cell positions (each row's width, one past its last valued cell) rather than valued cells, so a sheet with values far apart within a row needs a larger budget than before.

- [#6](https://github.com/thomasfosterau/effect-document/pull/6) [`87fc1a7`](https://github.com/thomasfosterau/effect-document/commit/87fc1a7ccde3cfc3bcfe43404fbdfe1b1695b940) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Replace the two-layer IR (Document AST + tabular Workbook + legacy effect-csv shim) with a single, type-safe **profile-based universal document schema**.

  - **One schema** spanning prose, spreadsheets (a `Worksheet` block of typed cells), and presentations (a `SlideShow` block) — a Pandoc-superset with a structured + open attribute model.
  - **Profiles** are named subsets of the schema. Documents are phantom-typed `Doc<F>` so "subset of" is ordinary TypeScript assignability: readers return exactly their format's subset, and writers reject (at compile time) any document too rich to represent.
  - **`narrow`/`widen`** transform documents between subsets — widening is free, narrowing is lossy and reports exactly what was dropped or down-converted. **`convert`** widens or narrows automatically and returns a loss report.
  - CSV and XLSX are retrofitted onto the new schema (`Csv`/`Xlsx` profiles).

  Breaking: the old `Workbook`/`Sheet`/`Cell` IR, the `convert()` return shape (now `{ content, loss }`), and the `/legacy` entry point are removed. New subpath entry points `/schema` and `/profile` are added.

- [#194](https://github.com/thomasfosterau/effect-document/pull/194) [`ee78713`](https://github.com/thomasfosterau/effect-document/commit/ee78713d16674a818c999bd9f764c71c700fbced) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Write profiles are now checked by a property test, and writers render their profiles exhaustively ([#109](https://github.com/thomasfosterau/effect-document/issues/109)).

  - New in the core: `TagsOf<F>` (the node tags a feature set names) and `InlineOf<F>`, `BlockOf<F>`, `CellOf<F>` and `ShapeOf<F>` (the nodes a `Doc<F>` may hold), plus the `isNodeIn(profile, node)` guard. The DOCX, PPTX, PDF and RTF writers render through tables exhaustive over these, so adding a feature to a profile without a writer for it is a compile error.
  - **PDF:** inline code leaves the `PdfWrite` profile: a monospace run that fills a line reads back as a code block, so converting to PDF now reports inline code as a loss.
  - **DOCX:** hyperlinks take their look from a `Hyperlink` character style instead of a direct underline, so they no longer read back wrapped in `Underline`; every list gets its own numbering instance, so adjacent lists stay separate; a heading that leads a list item keeps its heading style and reads back as a `Header`.
  - **TSV:** a line of tabs is a row of empty fields rather than a blank line, so the reader no longer drops it.
  - **RTF:** a node outside the RTF profile, in a document handed to the writer with `trustAs`, is dropped instead of throwing.

- [#9](https://github.com/thomasfosterau/effect-document/pull/9) [`b8a7a3f`](https://github.com/thomasfosterau/effect-document/commit/b8a7a3f5fa140005574c4a6f7239432ecdb63fe6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Move the RTF lexer and A1 references onto `@thomasfosterau/effect-parse`.

  - The RTF reader now lexes with a compiled effect-parse grammar (groups, control words with signed parameters, control symbols, `\'hh` escapes, text) and interprets the tokens. Output is unchanged, and it is about 20% faster.
  - `parseA1` is a parser too, and now rejects row 0 (`"A0"`), which used to produce row -1.
  - New: `parseA1Absolute` for `$`-pinned references (`"$B$3"`) and `parseA1Range` for ranges (`"A1:B2"`). The `a1Cell`, `a1AbsoluteCell` and `a1Range` parsers are exported for use in larger grammars.

- [#233](https://github.com/thomasfosterau/effect-document/pull/233) [`ca1f192`](https://github.com/thomasfosterau/effect-document/commit/ca1f19235c71f55b792bb33dc1ce5e4811eb4893) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `sheetRowOfNumbers(index, cells)`: `sheetRowOf` for a row its caller expects to hold only plain numbers, with the same result and the same failures. Its check of the numbers only ever meets arrays of numbers, which V8 holds as unboxed doubles and reads without boxing; `sheetRowOf`'s check meets every kind of row and boxes each number it reads from such an array. The CSV reader uses it for rows of numbers.

- [#199](https://github.com/thomasfosterau/effect-document/pull/199) [`5ffbd4a`](https://github.com/thomasfosterau/effect-document/commit/5ffbd4a99b8b5faa8e152743cf9a1e0dbdb309f9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Worksheets are sparse ([#185](https://github.com/thomasfosterau/effect-document/issues/185)). **Breaking:** a `SheetRow` now carries its 0-based `index` and holds `IndexedCell`s (`{ col, cell }`) in strictly ascending column order, and a `Worksheet` holds only the rows it has, in strictly ascending `index` order; decoding (and the constructors) reject rows or cells out of order, repeated or at a negative or fractional position. The JSON form changes accordingly: `{ index, cells: [{ col, cell }] }` per row.

  New in core: `IndexedCell`, `sheetRow` (a sparse row from a dense array of cells), `sheetExtent`, and the derived dense view `denseRows` (rectangular by default, `{ rectangular: false }` for each row up to its own last cell). Because a sparse sheet's extent can be billions of cells, `denseRows` returns a `Result` and builds the grid only within a budget (`maxCells`, default `DEFAULT_MAX_DENSE_CELLS`, five million; `denseSize` gives the cost), failing with `DenseGridTooLarge` before allocating. `worksheet(...)` still takes a dense grid and keeps every cell given. Text collapse (`blocksToText`) of a worksheet is now the cells it holds, tab-separated, one line per held row, without laying out gaps. Narrowing a worksheet to a prose table lays it out by its dense grid, and drops it with a `sheet.worksheet` loss entry when the grid is over budget.

  XLSX: the reader keeps only valued cells at their own row and column, so a sheet with one value at A1 and one at XFD1048576 holds two cells instead of failing or allocating its extent. `<dimension>` is no longer read, and `maxCells` now bounds the valued cells summed over the workbook (it was rows × columns of the dense grids). Trailing blank rows and columns, and blank cells generally, are no longer recovered on read. The writer writes each row and cell at its own index.

  CSV: the reader keeps every field (blanks included) as before, now as rows `0..n` with cells `0..m`. The writer writes a gap between cells as an empty field and a row the sheet does not hold as an empty line, within a new `maxFields` budget (default `DEFAULT_MAX_FIELDS`, five million, counting one per line): a sheet whose gaps expand past it fails with a `WriteError` before rendering. `renderCsvStream` writes each streamed row from column 0 to its last cell, ignores its `index`, and fails on a row wider than `maxFields`.

- [#208](https://github.com/thomasfosterau/effect-document/pull/208) [`666dff0`](https://github.com/thomasfosterau/effect-document/commit/666dff09a95e5ae8454965d573644e609f0fe5f2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `encodeDocument` / `decodeDocument` (and `encodeDocumentResult` / `decodeDocumentResult`), a wire codec for `Document` that handles any nesting depth ([#191](https://github.com/thomasfosterau/effect-document/issues/191)). Effect's Schema parser recurses once per level, so encoding or decoding a document a few hundred levels deep with `Schema` overflows the call stack and dies with a defect; the new codec walks the tree with an explicit work list. It produces the same JSON (key order included) and the same documents as the Schema codec, and fails with a `SchemaError` pointing at the offending node.

- [#206](https://github.com/thomasfosterau/effect-document/pull/206) [`3fe668f`](https://github.com/thomasfosterau/effect-document/commit/3fe668f4cbc81a126b298718f77a3c18437a4f54) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Profiles can carry structural rules: `defineProfile(id, features, { notWithin })` keeps a feature the profile allows out of a given node. `is` and `validate` reject a document that breaks a rule, and `narrow` (so `convert`) rewrites the inner node as if the profile lacked the feature there, with a loss entry giving the rule's reason. `Profile` gains a `notWithin` field, and `collectFeaturesWithin` reports the features used inside nodes of a given feature.

  RTF and PDF set headings in bold, so their write profiles (`Rtf`, `PdfWrite`) now keep `Strong` out of `Header`: converting a heading with bold text to RTF or PDF unwraps the bold and reports the loss, where it used to report the conversion as lossless ([#197](https://github.com/thomasfosterau/effect-document/issues/197)).

- [#210](https://github.com/thomasfosterau/effect-document/pull/210) [`3ab815a`](https://github.com/thomasfosterau/effect-document/commit/3ab815ac042e2cfb8679e1a6887db3579cd848de) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader reads a tagged PDF from its structure tree ([#198](https://github.com/thomasfosterau/effect-document/issues/198), [#19](https://github.com/thomasfosterau/effect-document/issues/19)): headings at their tagged level, paragraphs, lists (ordered or bulleted by their `/ListNumbering` or their labels), code blocks and block quotes come from the structure elements, through the file's `/RoleMap` (a custom `Heading N` type reads as a heading), and inline styling and links still come from the fonts and annotations. Artifacts (page numbers, running heads) are left out. The reader falls back to inferring structure from the layout when the tree is missing, unreadable, or owns less than 98% of the visible text. `TextGlyph` gains `mcid` and `artifact`. The writer's own output now round-trips heading levels, paragraph and code-block breaks, list-marker-like words, multi-paragraph list items and adjacent lists.

- [#207](https://github.com/thomasfosterau/effect-document/pull/207) [`022a7d3`](https://github.com/thomasfosterau/effect-document/commit/022a7d339aade68aa3835c24496d2daea2c4177c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF writer now produces tagged PDF ([#198](https://github.com/thomasfosterau/effect-document/issues/198)): a structure tree with headings (`H1`–`H6`), paragraphs, lists (`L` / `LI` / `Lbl` / `LBody`, with their numbering), code blocks, block quotes and links, each owning the marked content it sets, with a parent tree for the content and the link annotations, and `/MarkInfo << /Marked true >>`. Rules, underlines and quote bars are marked as artifacts, and a document's `lang` metadata becomes the catalog's `/Lang`. Screen readers and other tools see the document's structure; the reader does not use the tags yet.

- [#6](https://github.com/thomasfosterau/effect-document/pull/6) [`407bca5`](https://github.com/thomasfosterau/effect-document/commit/407bca5d098ab1dee14da5e5317aacfa2ec271d6) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add DOCX (Word), PPTX (PowerPoint) and RTF formats, each with its own profile.

  - **DOCX** (WordprocessingML): reads/writes headings, runs (bold/italic/ underline/strike/super/sub/small-caps), hyperlinks, bullet/ordered lists and tables.
  - **PPTX** (PresentationML): reads/writes a structurally valid deck of slides whose text-box / placeholder shapes hold paragraphs, headings and lists.
  - **RTF**: reads/writes paragraphs and headings with bold/italic/underline/ strike runs.

  Each format defines its own subset profile (`Docx`, `Pptx`, `Rtf`), so they exercise the conversion machinery across document families: `Rtf → Docx` widens for free, while `Docx → Rtf` and `Pptx → Docx`/`Rtf` narrow with a loss report (links to text, lists to paragraphs, slides flattened to prose, tables dropped).

  Internally, the OOXML XML parser and a new OPC packaging helper are shared across xlsx/docx/pptx in the shared OOXML module. The XLSX reader now also round-trips formula cells.

### Patch Changes

- [`387e496`](https://github.com/thomasfosterau/effect-document/commit/387e496bdb4d0cdaa3a33a48cc31f70375e9d57c) Thanks [@claude](https://github.com/claude)! - Document that `formatCsvNumber` writes `NaN`, `Infinity` and `-Infinity` as text, as pandas does, and that they read back as text.

- [#229](https://github.com/thomasfosterau/effect-document/pull/229) [`5bab91e`](https://github.com/thomasfosterau/effect-document/commit/5bab91e2dba0bfd60336d1bcd0bde5ed0559b162) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The CSV reader, scanner and writer are several times faster (see `vp run bench:csv`). `scanCsv` has a hand-written fast path for the common dialects (one-character separator, a wrapper escaped by doubling, no `trimWhitespace` / `lineCommentMarker` / `quoteAnywhere` / `skipRows`), with the same rows and the same errors as the grammar, which still runs for everything else. On 8 MB of mixed rows: `scanCsv` 219 → 97 ms, level with Papa Parse and ahead of d3-dsv; `read` 1.85 s → 0.34 s, 3× faster than SheetJS and ahead of d3-dsv and Papa Parse on small files; `scanCsvStream` 270 → 155 ms, faster than Papa Parse's and csv-parse's Node streams; `write` 0.9 s → 0.15 s, and `renderTable` level with d3-dsv. `read` types each row as the scanner reads it when the options allow, shares one cell per repeated value in a column (on larger texts, and only while a column's values do repeat), reads plain decimals in the scan that classifies them, (falling back to the full scan-then-type path whenever a later value contradicts a column's type, so the result is the same), column inference keeps no per-value array between its passes, and the writer renders the default options without a per-field `Result` or `Effect`. Column-count and header errors are found as before, and a stream still emits the rows before a bad one before failing on it. Fixes: a `padRows` write of a sheet with hundreds of thousands of rows no longer overflows the stack. The fast scanner reads each record into an array it reuses and copies the row out by an array literal of its width, which V8 allocates straight into the old generation once rows outlive the young one: half the garbage-collector scavenges, so `scanCsv` is ahead of uDSV's `stringArrs` and `readCsvRows` level with or ahead of its `typedArrs` on tables of numbers. The one-pass reader puts the header row before the others in place rather than copying every row into a new array (an eighth less allocation for `read`), which brings `read` on a table of numbers level with uDSV's `typedArrs`. A row of numbers is built with core's new `sheetRowOfNumbers`, whose check reads its doubles without boxing them (a third less allocation for `read` of a table of numbers, now ahead of uDSV's `typedArrs`). Reading a long decimal exactly finds the gap to the next double by arithmetic rather than through its bits in a typed array, so `readCsvRows` of a table of 17-digit floats is ahead of uDSV's `typedArrs` too.

- [#167](https://github.com/thomasfosterau/effect-document/pull/167) [`12ce2cb`](https://github.com/thomasfosterau/effect-document/commit/12ce2cb5f1dd819c45d72ceb9c25ae2fa654f4b1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - CSV type inference keeps a value as a number exactly when a double holds its written significant digits, replacing the 15-significant-digit cutoff. Full-precision doubles such as `0.30000000000000004` are now read as numbers. Values that would change when parsed still stay text, such as 20-digit IDs, `9007199254740993` (2^53 + 1) and `1e400`.

- [#179](https://github.com/thomasfosterau/effect-document/pull/179) [`da6b6a4`](https://github.com/thomasfosterau/effect-document/commit/da6b6a48916b3f417dfe1daf29d3860301df95b9) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `scanCsv` (and so the CSV reader) no longer takes time quadratic in the input when it validates column counts, the default: a record's source row, which is found by walking the text up to it, is now computed only when that record's width is wrong and the error reports it. A 0.25 MB file that took about 3 s now scans in milliseconds.

- [#241](https://github.com/thomasfosterau/effect-document/pull/241) [`a20ce22`](https://github.com/thomasfosterau/effect-document/commit/a20ce226cb0c51a8476acf48aa82a01d006ba75b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `scanCsv` of quote-free text keeps the next separator and line-break positions in locals for each record, and knows a field ended at a separator without reading the character: about 4% less time on a 100k-row table of numbers, level with uDSV's `stringArrs` on the mean.

- [#149](https://github.com/thomasfosterau/effect-document/pull/149) [`a69c912`](https://github.com/thomasfosterau/effect-document/commit/a69c912a31cca75c2c20bd7aa83f8530efa81d79) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix several CSV scanner bugs.

  - A wrapper inside an unquoted field is now a literal character, so `12" pizza,3` no longer swallows the following records. Text after a closing quote is still kept (`"a"b` reads as `ab`). The old behaviour, where quoted segments may start anywhere in a field, is available as `quoteAnywhere`.
  - An empty `wrapper` turns quoting off instead of breaking the parser.
  - Multi-character separators are matched whole, so fields may contain their characters (`a|b||c` with separator `||`).
  - `skipRows` counts CRLF, LF and bare CR line endings, in `scanCsv` and `scanCsvStream` (a CRLF may be split across chunks).
  - `trimWhitespace` keeps whitespace inside quoted fields.
  - Without headers, every row must be as wide as the first unless `allowVariableColumns` is set. Column-count and syntax errors both report the 0-based source row in `position.row`, counting skipped, blank, comment and quoted lines.
  - Stream syntax errors now carry a source position, and an unclosed quote reads "Unclosed quoted field: expected a closing quote" in both scanners.
  - With `treatFirstRowAsHeader`, `providedHeaders` now replace the header row instead of being ignored.
  - The compiled-parser cache evicts the least recently used grammar instead of clearing itself.
  - A leading byte order mark is ignored for text input.

- [#154](https://github.com/thomasfosterau/effect-document/pull/154) [`f9eb32e`](https://github.com/thomasfosterau/effect-document/commit/f9eb32ec33602c6cce03ad6a0349c6e0e4ec7c95) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Stop CSV type inference from corrupting values, and make it configurable.

  - Only plain decimals (`-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?`) with at most 15 significant digits are read as numbers. `007`, ZIP codes, `0x1F`, `0b11`, `+1`, `12`, `Infinity` and long IDs now stay text.
  - Booleans are matched case-insensitively, so Excel's `TRUE`/`FALSE` read as booleans.
  - New inference options: `inference: "column"` types a whole column by all of its values (per-cell stays the default); `booleans` and `booleansCaseSensitive`; `decimalChar` and `groupChar` (CSVW names); `percent`; and `nullValues` for values read as blank cells.
  - `inferCell` takes the same options as an optional second argument.
  - The `inferTypes` docs describe what inference loses.

- [#151](https://github.com/thomasfosterau/effect-document/pull/151) [`f2d1020`](https://github.com/thomasfosterau/effect-document/commit/f2d1020203f1e7a016a31b94384ac56d5d8bf62c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix CSV writer data loss and add output options.

  - A row holding a single blank cell is written as `""` instead of an empty line, which the reader dropped.
  - Number cells are written as their shortest round-trip decimal, never in exponent form (`1e21` is written as `1000000000000000000000`). Override with `formatNumber`; `formatCsvNumber` is the default.
  - Fields with leading or trailing whitespace are quoted, and so are fields starting with the new `lineCommentMarker` option, so they read back intact.
  - New `escapeFormulae` option guards against CSV (formula) injection: text starting with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'` and quoted. Off by default.
  - New `quoting` option: `minimal` (the default), `all`, `nonNumeric` or `none`. With `none`, writing fails with a `WriteError` if a field can't be read back without quotes.
  - New `bom`, `headers` and `padRows` options.
  - New `renderCsvStream` renders a `Stream` of `SheetRow`s to a `Stream` of CSV text, one chunk per row.
  - The line break is documented as the dialect's `linebreak` (LF by default). The new `Rfc4180Dialect` writes CRLF.

- [#156](https://github.com/thomasfosterau/effect-document/pull/156) [`58fd4d6`](https://github.com/thomasfosterau/effect-document/commit/58fd4d630e88260cdc2d9ccc87ce2c3fc7d8c922) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX correctness fixes.

  Writer:

  - Hyperlink targets are attribute-escaped.
  - Each ordered list gets its own numbering instance, honouring `start`.
  - Nested lists and other blocks inside list items are kept.
  - `Quoted` gets its quotation marks.
  - `\n` and `\t` become `w:br` and `w:tab`.
  - A `styles.xml` part defines Heading1–6, Code and TableGrid.
  - `#anchor` links are written as internal hyperlinks.

  Reader:

  - ST_OnOff "off" values and `w:u="none"` are honoured.
  - `numId="0"` is not a list item.
  - List kinds, nesting and start numbers come from `numbering.xml` and `w:ilvl`.
  - Text in tracked insertions and content controls is kept, and deleted text is dropped.
  - Simple and complex `HYPERLINK` fields become links.
  - `w:anchor` becomes `#anchor`.
  - A page break ends the paragraph.
  - Code-styled paragraphs read back as code blocks.

- [#204](https://github.com/thomasfosterau/effect-document/pull/204) [`87d1d85`](https://github.com/thomasfosterau/effect-document/commit/87d1d852ce7a60c747d86f5211023583b34e5376) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - DOCX: a list item's blocks after its first paragraph (further paragraphs, code blocks, headings, tables) now stay in the item. The writer indents them to the item's level, as Word indents a list's continuation paragraphs, and the reader attaches a paragraph or table indented to an open list's level (from `numbering.xml`, `w:ind` `w:left` or `w:start`) to that list's last item. An item that starts with a code block, table or nested list reads back without the empty numbered paragraph the writer has to put before it.

- [#178](https://github.com/thomasfosterau/effect-document/pull/178) [`182d0ea`](https://github.com/thomasfosterau/effect-document/commit/182d0ea632110ffb1faf857020790c8171fe50f1) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Build on `@thomasfosterau/effect-parse` 0.2 (was 0.1), whose `Parser.compile` is now `Compiler.jit`.

  - `scanCsvStream` (and so the CSV reader's `readStream`) runs a compiled row grammar, memoized per dialect and options like the whole-text one: about twice as fast on a 4 MB file. Rows and errors are unchanged.
  - The `a1AbsoluteCell` and `a1Range` parsers (`parseA1Absolute`, `parseA1Range`) are compiled too, like `a1Cell`.

- [#245](https://github.com/thomasfosterau/effect-document/pull/245) [`f8ab951`](https://github.com/thomasfosterau/effect-document/commit/f8ab9514c566548f6c59a90be3199c36f77c4406) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Require `@thomasfosterau/effect-parse` `^0.4.1` (the optional peer the CSV, RTF, OOXML and iWork subpaths use).

- [#247](https://github.com/thomasfosterau/effect-document/pull/247) [`cb81631`](https://github.com/thomasfosterau/effect-document/commit/cb81631a72430282c19c74460acb198da3849c1b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The `effect` peer range is now `^4.0.0` (was `>=4.0.0-rc.118`), per the peer-range policy: every package is tested against effect 4.0.0. Only the range's form changes: it no longer admits Effect 5 or the 4.0.0 release candidates. No runtime code changes.

- [#157](https://github.com/thomasfosterau/effect-document/pull/157) [`4d29070`](https://github.com/thomasfosterau/effect-document/commit/4d2907030818c01d3627a6528ddbd5f9887af0b5) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - iWork codec hardening:

  - Snappy: the preamble is capped (64 MiB per block, and no more than the input can expand to), and every copy offset, copy length and literal is checked against the input and output. A block must produce exactly its declared length. `dechunk` caps a whole stream at 256 MiB (`maxLength`).
  - Archive stream: ArchiveInfo and payload lengths are checked against the buffer, and a missing identifier, type or length is an error instead of 0. Object identifiers are exact `bigint`s.
  - Protobuf: fixed-width fields keep their raw bytes. New `getDouble`, `getFloat`, `getBigInt` (`uint64`, `int64`, `sint64`), `getSint` and `getPacked` helpers. Varints above 2^53 keep their exact value.
  - Errors: the codec fails only with a typed `IworkError` that carries a reason, the component, the object id and the byte offset. `openBundle`, `decodeComponent`, `decodeAll` and `decodeIwa` return a `Result`. The readers keep the location in the `ParseError` and take a `lenient` option that skips a bad component with a logged warning.
  - Memory: only `Index/*.iwa` components (and `Index.zip`) are inflated, under entry-count, entry-size and total-size limits. Media is read on demand with `bundle.readEntry`. `openBundleDirectory` opens an unzipped package directory through `FileSystem`.

- [#10](https://github.com/thomasfosterau/effect-document/pull/10) [`378df7a`](https://github.com/thomasfosterau/effect-document/commit/378df7af192eb1087aa35688b16f1bd2ca7e1aec) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Read iWork Protobuf fields and `.iwa` chunk headers with `@thomasfosterau/effect-parse`.

  - Truncated fields are now errors. A fixed-width or length-delimited field that ran past the end of its message used to yield `NaN` or silently shortened bytes. `parseMessage`, `readVarint` and `dechunk` now throw a positioned `ParseError` (e.g. "length-delimited field needs 5 bytes, only 1 left" at its offset).
  - New `varint`, `field` and `message` parsers are exported for use in larger byte grammars.
  - Output is unchanged on the fixtures: all 119 `.iwa` streams dechunk identically, and all 1,271 top-level payloads parse identically. Reading is within about 15% of the previous speed.

- [#159](https://github.com/thomasfosterau/effect-document/pull/159) [`2db89b2`](https://github.com/thomasfosterau/effect-document/commit/2db89b26e40febb93b93a847423a0248e8af5aa7) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - iWork reader fixes:

  - A zip with no `Index/*.iwa` components fails with a typed reason instead of reading as an empty document. A `.docx` or another zip gives `NotIwork`, and an iWork '09 package (`index.apxl`, `index.xml`, or their `.gz` forms) gives `LegacyIwork09Unsupported`.
  - Keynote slide components are ordered by their numeric id (`Slide-8060` before `Slide-10000`), not lexicographically. Suffixed components (`Slide-NNNN-2.iwa`) are now read as slides too. `componentPaths` uses the new `compareComponentPaths` natural sort.
  - Numbers sheets follow the order of `TN.DocumentArchive.sheets` instead of zip entry order.

- [#224](https://github.com/thomasfosterau/effect-document/pull/224) [`7ea63ff`](https://github.com/thomasfosterau/effect-document/commit/7ea63ff501ba60d4556d6f78786fad5ea192a8a3) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Type-safety cleanup from the lint paydown ([#217](https://github.com/thomasfosterau/effect-document/issues/217)); no behaviour changes on any valid input. `dispatchTag` now types its node as the member of the union its tag names, so each handler gets its own node without a cast. `PdfFile.catalog` throws a `PdfSyntaxError` ("no document catalog") instead of returning a non-dictionary, and the stack-safe document decoder checks that its result is a `Document`.

- [#215](https://github.com/thomasfosterau/effect-document/pull/215) [`cb5fe2c`](https://github.com/thomasfosterau/effect-document/commit/cb5fe2ca0e443fc7911424d728f8f5560d920de2) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Tidy declarations flagged by type-aware linting, with no change in behaviour: `sheetRow`'s optional `height` parameter is declared `height?: number`, and `narrowEffect`, `synthesizeTable` and `synthesizeDocument` spell their never-failing return type `Effect<A>` instead of `Effect<A, never>`.

- [#230](https://github.com/thomasfosterau/effect-document/pull/230) [`445820d`](https://github.com/thomasfosterau/effect-document/commit/445820debe559d049f67966efe46f50675cd932f) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - `cell.number` builds its node with a constructor function, as `cell.text` does: 40 bytes rather than 56. The CSV reader builds the cells of a column of mostly unique numbers from the number read in place in the text, without making its string first. Together they make `read` of a table of unique numbers about a third faster, and its document about a ninth smaller.

- [#158](https://github.com/thomasfosterau/effect-document/pull/158) [`bd411b4`](https://github.com/thomasfosterau/effect-document/commit/bd411b412a811ab6fd3bed100fe112506ffc5e49) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Harden the OOXML XML parser and OPC package handling.

  XML parser:

  - It now builds its tree iteratively, so 20,000+ levels of nesting no longer overflow the stack.
  - `parseXmlResult` never throws, and invalid character references become U+FFFD.
  - Element namespaces are resolved into a new `ns` field. When `w:val` and `w14:val` both exist, `getAttr` prefers the attribute in the element's own namespace.
  - `mc:AlternateContent` resolves to an understood `mc:Choice`, otherwise to the `mc:Fallback`.
  - DOCTYPE internal subsets are skipped, and entities are never expanded.
  - Names are validated, and duplicate attributes are rejected.

  `OpcReader`:

  - Parts are inflated lazily, within configurable limits on entry count, per-part size and total size (`OpcLimits`, the reader option `limits`).
  - Part names match case-insensitively, and relationship targets are percent-decoded.
  - UTF-16 parts are decoded.
  - `[Content_Types].xml` is checked, so a package of the wrong type fails with `WrongPackageType` instead of reading as empty.

  Readers:

  - Malformed XML reports its part and line/column in `ParseError.position`.
  - The XLSX reader uses the shared `OpcReader`.

  Writers:

  - Zip output is byte-deterministic (fixed `mtime`).

- [#192](https://github.com/thomasfosterau/effect-document/pull/192) [`a7a5c5c`](https://github.com/thomasfosterau/effect-document/commit/a7a5c5cba25f75195f26b4ac4258410636222b67) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The COS parser refuses arrays and dictionaries nested more than `MAX_OBJECT_NESTING` (512) levels deep with a `PdfSyntaxError` carrying `code: "LimitExceeded"`, instead of overflowing the stack; the reader reports it as a `ParseError` with the same code.

- [#162](https://github.com/thomasfosterau/effect-document/pull/162) [`58ae24f`](https://github.com/thomasfosterau/effect-document/commit/58ae24f1266ffe21db23ce2e35d9aab05d528b61) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PDF reader: one-line paragraphs are no longer merged into one paragraph. The paragraph-break threshold now comes from the line spacing inside paragraphs, so the gaps between paragraphs no longer distort it. Double-spaced text is still read as continuous paragraphs.

- [#224](https://github.com/thomasfosterau/effect-document/pull/224) [`82bff9e`](https://github.com/thomasfosterau/effect-document/commit/82bff9e667070a13fd6509592dff6d059e163fb8) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The PDF reader no longer joins a tagged line that ends in a plain hyphen to the next line's first word ([#198](https://github.com/thomasfosterau/effect-document/issues/198)). In Tagged PDF a hyphen added by line breaking is a soft hyphen (U+00AD), so only that one joins a word across lines; a `-` at a line end is part of the text. Untagged files keep the layout heuristic. The writer's own output now round-trips words that end in a hyphen.

- [#205](https://github.com/thomasfosterau/effect-document/pull/205) [`6910111`](https://github.com/thomasfosterau/effect-document/commit/69101112e13ba14ab5b28dafee9a84b843286f98) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PPTX: a list item's later paragraphs now stay in the item, and adjacent ordered lists stay separate. The writer puts an item's bulleted paragraph at its level's margin (`marL`, with a hanging `indent`) and the item's later paragraphs at the same margin without a bullet, as PowerPoint does; the reader attaches an unbulleted paragraph at an open list's margin to that list's last item. Each ordered list's first item carries `startAt`, so the reader begins a new list there, and an ordered list's `start` round-trips. An item that starts with a nested list reads back without the empty bulleted paragraph the writer has to put before it.

- [#153](https://github.com/thomasfosterau/effect-document/pull/153) [`7ddb4dd`](https://github.com/thomasfosterau/effect-document/commit/7ddb4dd8c14fbbebd65de7219565c5a2e127ed91) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - PPTX reader:

  - Shapes inside group shapes (`p:grpSp`) are now read.
  - `b="true"` and `i="true"` are recognised.
  - A `<p:ph>` without a type defaults to `obj`.
  - Title placeholders read as level-1 headers.
  - Field text (`a:fld`) is kept.
  - Paragraph `lvl` nests bullet lists.
  - A slide with a missing relationship or part fails the read instead of being skipped.

  PPTX writer:

  - Nested lists are written with `lvl`.
  - Headers in title placeholders are written without bold, so they round-trip.

- [#229](https://github.com/thomasfosterau/effect-document/pull/229) [`5bab91e`](https://github.com/thomasfosterau/effect-document/commit/5bab91e2dba0bfd60336d1bcd0bde5ed0559b162) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Faster readers (see `vp run bench:<format>`): XLSX builds its rows with `sparseRow` and the shared XML parser no longer allocates per element to check attribute names and namespace declarations (about 25% faster). The PDF reader's per-glyph matrix arithmetic and layout run without per-glyph arrays and regular expressions (reading 200 pages: about 0.58 s → 0.31 s, now level with pdf.js's text extraction); its output is unchanged. The DOCX, PPTX, RTF and PDF readers build text runs with the faster `str`. The XML parser behind the DOCX, PPTX and XLSX readers builds each element's tree and attribute record as it parses (no array of tokens or of attribute pairs per part), and records namespace scopes only for elements that can need them, which makes reading a large XLSX sheet faster than SheetJS's `XLSX.read`. A worksheet's cell data is read by a fast scanner that builds the same elements as the XML parser (and hands anything unusual back to it), so `XLSX.read` of a sheet is about a third faster than SheetJS's on large sheets and about 1.4x on small ones.

- [#180](https://github.com/thomasfosterau/effect-document/pull/180) [`43e873d`](https://github.com/thomasfosterau/effect-document/commit/43e873dc7567f5f83496d3b45602d798b84e1a6a) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The RTF reader decodes cp1252 (`\ansicpg1252`, `\fcharset0`, and the fallback for unsupported code pages such as 437 and 850) by table instead of through `TextDecoder("windows-1252")`, so bytes 0x80–0x9F come out as `€`, `“`, `”`, `–` and the rest of cp1252 on Node 22 too, where `TextDecoder` returned their Latin-1 C1 control characters.

- [#148](https://github.com/thomasfosterau/effect-document/pull/148) [`c78e485`](https://github.com/thomasfosterau/effect-document/commit/c78e4855048638f0106ef3fd802cb75a9015515c) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix the RTF reader's character decoding, formatting state and destinations.

  - `\'hh` escapes are decoded through the active font's `\fcharset` / `\cpg` or the document's `\ansicpg` (cp1252 `\'93` is now `“`), and double-byte code pages (932, 936, 949, 950) combine lead and trail bytes.
  - `Bytes` input is read as 7-bit RTF: 8-bit bytes go through the code page instead of being decoded as UTF-8.
  - `\ucN` sets the `\u` fallback length, a `\'hh` fallback is skipped, `\u` surrogate pairs combine, and an out-of-range `\u` parameter fails with a `ParseError` instead of a defect.
  - `\plain` resets character formatting. Special-character words (`\rquote`, `\emdash`, `\bullet`, ...) and `\-` / `\_` produce their characters.
  - `\cell` separates cells with a tab; `\row`, `\sect`, `\page` and `\column` break paragraphs.
  - Footnotes, `\v` hidden text, `\deleted` revisions, `\fldinst`, `\listtext` and many unstarred destinations (`annotation`, `object`, `shp`, `xe`, `header*`, `rsidtbl`, ...) are no longer read as body text.
  - `\binN` data is skipped; `\tab-y` keeps its hyphen; text after the outermost group is ignored; input that doesn't start with `{\rtf` fails with a `ParseError`.

- [#152](https://github.com/thomasfosterau/effect-document/pull/152) [`1b83198`](https://github.com/thomasfosterau/effect-document/commit/1b83198b03565c43feeb2143bb9a928d231b5d12) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Fix the RTF writer's character escaping and header, and round-trip headings.

  - Characters above U+FFFF are written as a signed UTF-16 surrogate pair (`\u-10179?\u-8704?`), and control characters as `\uN` instead of raw.
  - The header declares `\ansicpg1252` and `\uc1`, and has a font table (`\f0` Helvetica, `\f1` Courier New), a colour table and a stylesheet, so `\deff0` points at a real font.
  - Headings are written with the `heading N` styles (`\sN\outlinelevelN`), and the reader maps `\outlinelevelN` and heading styles back to `Header`.
  - The writer's switches are exhaustive over the profile, so a feature added to the profile without writer support is a compile error.
  - New `RtfWriterOptions`: `lineEnding`, `font`, `fontSize`, `paperWidth` / `paperHeight` and `marginLeft` / `marginRight` / `marginTop` / `marginBottom`.

- [#165](https://github.com/thomasfosterau/effect-document/pull/165) [`286249e`](https://github.com/thomasfosterau/effect-document/commit/286249e7b9f794d79d0475f8a63cbee48d621d08) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Publish built ESM and declarations: every entry point's `exports` now resolves to `dist/` (one bundle per subpath, `sideEffects: false`) instead of the TypeScript sources, and the `effect` peer range is `^4.0.0`.

  Errors are Schema tagged errors throughout. The core's `ParseError`, `WriteError`, `ProfileViolation` and `ConversionError` keep their tags and fields. In `@thomasfosterau/effect-document/pdf/cos`, `PdfSyntaxError` and `PdfFilterError` are tagged errors constructed from an options object (`new PdfSyntaxError({ reason, offset })`, `new PdfFilterError({ filter, reason })`) with the same `message` text, and `rewritePdf` refuses an encrypted file with the new `PdfEncryptedError`. `@thomasfosterau/effect-document/iwork/codec`'s `IworkError` keeps its tag, fields and `message`, and its reasons are also exported as the `IworkErrorReason` schema. The OOXML readers report a missing part as an `OpcError` of the new kind `"MissingPart"` (the `ParseError`'s `cause`) instead of a bare `Error`, and the XLSX writer's failure for a document without worksheets now reads `document contains no worksheets to write`.

  Fixes: an RTF control word named like an `Object.prototype` member (`\constructor`) no longer injects that member's text. Additions: `ComponentPathOrder` (component paths in natural order, as an `Order`; `compareComponentPaths` now returns an `Ordering`), the `ResolvedLimits` type behind `DEFAULT_BUNDLE_LIMITS`, the named `VarintRead` that `readVarint` returns, and a doc comment on every export.

- [#145](https://github.com/thomasfosterau/effect-document/pull/145) [`c66a018`](https://github.com/thomasfosterau/effect-document/commit/c66a018e445017ad45ee81364a19886822254cac) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reader: size each worksheet's grid by the cells that hold a value, so empty `<row>`s and style-only cells no longer extend it, and fail with a `ParseError` when the extent would exceed the new `maxCells` option (default 5,000,000) instead of allocating the grid. `<dimension>` is honoured as a hint within that limit, and the writer now declares it to preserve trailing blank rows and columns.

- [#146](https://github.com/thomasfosterau/effect-document/pull/146) [`100acfa`](https://github.com/thomasfosterau/effect-document/commit/100acfae3433a450665fbdb10bb55be0af79f5df) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reader fixes:

  - Chartsheets, dialogsheets and macrosheets no longer fail the read. They come back as empty worksheets tagged `attr.data.kind`.
  - Rows and cells without an `r` attribute follow the previous row or cell instead of being placed by ordinal.
  - The dependent cells of a shared formula get the master formula translated by their offset, instead of an empty formula.
  - Phonetic guide text (`<rPh>`) is no longer concatenated into strings.
  - `_xHHHH_` escapes are decoded.
  - ISO 8601 `t="d"` cells read as `CellDate`.

- [#241](https://github.com/thomasfosterau/effect-document/pull/241) [`a20ce22`](https://github.com/thomasfosterau/effect-document/commit/a20ce226cb0c51a8476acf48aa82a01d006ba75b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The XLSX reader reads a worksheet's `sheetData` straight into rows, with no element tree, when it holds the plain markup writers emit (`<row>`s of `<c>`s with a `<v>` or a plain inline string). Anything else (a formula, rich text, a comment, unusual markup, a sheet over `maxCells`) is read as before, so documents and errors are unchanged. Reading a 20,000 × 8 sheet takes about a third less time.

- [#186](https://github.com/thomasfosterau/effect-document/pull/186) [`ac6c095`](https://github.com/thomasfosterau/effect-document/commit/ac6c0956a05b65022ef1308c5f32cca592df7b9b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX reader: `maxCells` now bounds the cells of the whole workbook rather than each worksheet, so a small file with many sheets (or many `<sheet>` entries pointing at one worksheet part, each widened by its `<dimension>` hint) can no longer allocate sheets × `maxCells` blank cells. A sheet whose extent exceeds what the sheets before it left fails with a `ParseError`, and a `<dimension>` hint that would exceed it is ignored.

- [#161](https://github.com/thomasfosterau/effect-document/pull/161) [`990f266`](https://github.com/thomasfosterau/effect-document/commit/990f26694047949c7846c6292f0b4a0edc878721) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - The XLSX writer now uses the shared OOXML namespace constants and `zipParts` instead of its own copies.

- [#147](https://github.com/thomasfosterau/effect-document/pull/147) [`56a9bf4`](https://github.com/thomasfosterau/effect-document/commit/56a9bf43c36838d0b24264122125ae4b7e306b42) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - XLSX writer: emit files Excel opens without repair.

  - `NaN` and `±Infinity` are written as `#NUM!` error cells.
  - Characters that are invalid in XML 1.0 are `_xHHHH_`-encoded, and a literal `_xHHHH_` is escaped with `_x005F_`.
  - Sheet names are sanitised deterministically: invalid characters, empty names, `History`, more than 31 characters, and case-insensitive duplicates. See `sanitizeSheetNames`.
  - A leading `=` is stripped from formulas. `CellFormula.formula` is documented as never including it.
  - `<calcPr fullCalcOnLoad="1"/>` is emitted when a formula has no cached result.
  - `sst@count` is now the reference count, with `uniqueCount` as the distinct count.
  - `docProps/core.xml` and `docProps/app.xml` are written.

- [#190](https://github.com/thomasfosterau/effect-document/pull/190) [`802034b`](https://github.com/thomasfosterau/effect-document/commit/802034b7d43b7d18f2ce905ed1ef5e4ea808a554) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Align the zip-bomb limits of the OOXML and iWork readers, so both are configured and fail the same way:

  - OOXML: `OpcLimits` takes iWork's names, `maxEntrySize` (was `maxPartBytes`) and `maxTotalSize` (was `maxTotalBytes`), and every limit is optional (`?: number | undefined`; an explicit `undefined` keeps the default). The defaults are now iWork's: 10,000 entries, 256 MiB per part (was 100 MiB) and 512 MiB in total (was 500 MiB). The reader option is `limits?: OpcLimits` (was `Partial<OpcLimits>`).
  - iWork: `ResolvedLimits` is renamed `ResolvedBundleLimits`, to match OOXML's new `ResolvedOpcLimits`. A limit failure becomes a `ParseError` with `code: "LimitExceeded"`, as OOXML's does, and every reader `ParseError`'s `reason` now names the `IworkError` reason (`Failed to read keynote: Truncated: …`).
  - Both report a limit with the same messages: `more than N zip entries`, `<entry> is N bytes uncompressed, over the M-byte limit` and `the parts read exceed the N-byte total limit`.
