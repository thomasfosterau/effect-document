---
"@thomasfosterau/effect-document": minor
---

DOCX table cells keep the shading, borders, vertical alignment and wrapping they set themselves, read and written as `attr.style`. The new `attr.style.tableCell` feature is a cell's style; `attr.style` still allows a style on every node. The DOCX writer reports what Word's tables have no place for: a table's foot (`docx.tableFoot`) and a cell's font or number format (`docx.cellStyleSkipped`).

A worksheet converted to a prose table keeps its merged cells, alignment, shading and borders, and its cells' bold, italic, underline and strikethrough as marks; a prose table converted to a worksheet keeps its cells' styles. These used to be dropped without a report.
