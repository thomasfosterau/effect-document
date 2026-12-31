---
"@thomasfosterau/effect-document": minor
---

`/rtf` reads and writes tables: merged cells, header rows, column widths and alignment, captions, and tables in cells. The `Rtf` profile now allows `block.table`, so converting to RTF keeps tables. Text in RTF cells, which used to be read as tab-separated paragraphs, is now in a `Table`. A table's foot is written as body rows, with an `rtf.tableFoot` diagnostic.
