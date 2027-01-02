---
"@thomasfosterau/effect-document": minor
---

RTF pictures are read and written: the `Rtf` profile has `inline.image`, `attr.keyValue.image` and `doc.resources`. The reader takes PNG, JPEG, EMF, WMF and BMP files, those of shapes and embedded objects, and linked pictures; an object is read as its picture or text.

The DOCX reader no longer drops the first paragraph of a footnote when it holds a picture and no text.

Reading a document with very many pictures no longer takes time quadratic in their number, in DOCX, PPTX, RTF and iWork.
