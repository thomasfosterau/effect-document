---
"@thomasfosterau/effect-document": minor
---

DOCX tables keep their merged cells, column widths, alignment and captions, read and written. Cells of a merged table used to be read and written without their spans, so later cells moved to the wrong column. A table nested at a cell's end, or a row without cells, is now written in a form word processors open. Only the leading rows marked as headers are read as a table's head.

A table converted to a worksheet keeps its merged cells, and reports the caption it loses. One converted to paragraphs starts with its caption, which used to be dropped without a report.

`tableGrid` places a table's cells on its grid, and `tableText` gives their text by row and column.
