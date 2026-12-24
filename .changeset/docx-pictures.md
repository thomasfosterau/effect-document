---
"@thomasfosterau/effect-document": minor
---

DOCX pictures are read and written: an `Image` with its alternate text, title, size (`width` and `height`) and link, its file in the document's media bag or an address outside it, and a picture with a caption paragraph as a `Figure`. The new `attr.keyValue.image` feature (`KeyValueFeature`) is custom attributes on images only. `narrow` no longer writes an embedded image's `resource:` id into the text it reduces the image to.
