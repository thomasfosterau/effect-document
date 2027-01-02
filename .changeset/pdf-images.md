---
"@thomasfosterau/effect-document": minor
---

The PDF reader reads pictures: each is an `Image` with its file in the document's media bag, at its place in the text and with its alternate text where the file is tagged. Backgrounds and logos repeated on every page are left out and reported. `images: Option.some("skip")` turns this off. `inline.image` and `doc.resources` join the `Pdf` profile; the PDF writer still writes an image as its alternate text, and now says so in a `pdf.imagesAsText` diagnostic.
