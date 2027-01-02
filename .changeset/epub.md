---
"@thomasfosterau/effect-document": minor
---

A reader for EPUB 2 and 3 books and a writer of EPUB 3, on `/Epub`, which needs the `@thomasfosterau/effect-xml` peer. A book is read as one document, with the links between its pages and the notes in other files, its pictures, its cover and its metadata. The writer makes a page for each chapter and a table of contents.

The HTML reader also knows notes by their `epub:type`.
