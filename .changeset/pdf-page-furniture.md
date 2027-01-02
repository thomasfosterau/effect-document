---
"@thomasfosterau/effect-document": minor
---

The PDF reader leaves out the running headers, footers and page numbers of an untagged file, which it read as paragraphs on every page, breaking the ones that run over the page. A `pdf.pageFurniture` diagnostic lists them, and `pageFurniture: Option.some("read")` reads them as before.
