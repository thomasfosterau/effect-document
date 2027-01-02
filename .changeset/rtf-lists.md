---
"@thomasfosterau/effect-document": minor
---

RTF lists are read and written: the `Rtf` profile has `block.bulletList` and `block.orderedList`. The reader takes them from the list tables (`\listtable`, `\ls`, `\ilvl`) and from the numbering of single paragraphs that WordPad and Word 6 write (`\pn`), with their nesting, start, and number style and punctuation. Converting DOCX to RTF no longer drops lists.
