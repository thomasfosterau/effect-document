---
"@thomasfosterau/effect-document": minor
---

PDF links within a document are read and written. A link's target becomes the id of a heading, or of a `Span` before the text or picture it leads to, and the writer makes named destinations of both. `inline.span`, `attr.id.header` and `attr.id.span` join the `Pdf` and `PdfWrite` profiles.
