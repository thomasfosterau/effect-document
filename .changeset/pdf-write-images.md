---
"@thomasfosterau/effect-document": minor
---

The PDF writer draws pictures: PNG, JPEG and JPEG 2000 files in the document's media bag or in `data:` addresses, in the line they are in, with their size, link and alternate text. `inline.image`, `attr.keyValue.image` and `doc.resources` join the `PdfWrite` profile, so narrowing to it keeps pictures. Other pictures are still written as their alternate text, and reported. `imageInfo` also reads the size of a JPEG 2000, so writers of every format size one by it.
