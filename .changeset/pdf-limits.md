---
"@thomasfosterau/effect-document": minor
---

The PDF reader now limits what a file may decompress to, so a small crafted PDF can no longer exhaust memory. `makePdfReader({ limits })`, `openPdf` and `PdfFile.open` take `PdfLimits`: by default 256 MiB a stream, 512 MiB in total and 8 filters a stream. A file past one fails with a `ParseError` whose `code` is `"LimitExceeded"` (a `PdfFilterError` with that `code` from `/pdf/cos`). Raise `maxTotalSize` to read a file whose content streams really are that large. `PdfFile.decodeImage` decodes image data without counting it towards the total. A cross-reference stream whose rows have no width is now refused rather than read without end.
