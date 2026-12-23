---
"@thomasfosterau/effect-document": minor
---

**Breaking:** optional values are `Option` in the XLSX, DOCX, PPTX, PDF, RTF and iWork options and results, as they are for CSV.

- An optional member of an options object takes an `Option`; leaving it out still means the default. An explicit `undefined` no longer compiles: pass `Option.none()`.
  - OOXML: `XlsxReaderOptions`, `DocxReaderOptions`, `PptxReaderOptions`, their `…WriterOptions` and `…FormatOptions`, and `OpcLimits`: `makeXlsxReader({ maxRows: 100 })` becomes `makeXlsxReader({ maxRows: Option.some(100) })`, and `limits: { maxEntries: 10 }` becomes `limits: Option.some({ maxEntries: Option.some(10) })`.
  - PDF: `PdfReaderOptions` (`ocr` included), `PdfLimits`, `PdfWriterOptions` and `/pdf/cos`'s `TrailerOptions`.
  - RTF: `RtfWriterOptions`.
  - iWork: `IworkReaderOptions`, `BundleLimits`, `OpenBundleOptions`, `DechunkOptions`, `DecompressOptions`, and the location `withLocation` takes.
- XLSX: `parseA1`, `parseA1Absolute`, `parseA1Range`, `findChild`, `getAttr` and `cellToSpreadsheetMl` return an `Option` instead of `null` or `undefined`, and `RenderedCell.type` is an `Option`.
- PDF: `glyphToUnicode` returns an `Option`. A `TextGlyph` always has `mcid` (an `Option`) and `artifact` (a boolean), and a `PageText` always has `images` (empty when it paints none).
- `/pdf/cos`: `PdfFile`'s `info`, `entry`, `lookupDict`, `lookupArray`, `lookupNumber` and `lookupName`, and `dictOf`, return an `Option`; `lookup` and `resolve` return `null`, not `undefined`, for what is absent, as PDF treats the two alike. The lookups take a `PdfDict`, no longer `undefined`: chain them with `Option.flatMap`. `PdfPage.ref`, `Decoded.imageFilter` and `Decoded.imageParms` are `Option`s, a `LengthResolver` returns one, and `decodeFilters` takes a `ResolvedPdfLimits`.
- iWork codec: `getVarint`, `getBytes`, `getBigInt`, `getSint`, `getDouble` and `getFloat` return an `Option`. The members of a `Field` stay as they were, since a document holds millions.
