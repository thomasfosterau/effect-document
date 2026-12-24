---
"@thomasfosterau/effect-document": minor
---

The XLSX reader and writer keep cell and column styles: number format, font, background and alignment, with theme, tinted and indexed colours read as `#RRGGBB`. The `Xlsx` profile gains `cell.style`.

A formatted cell now reads as a node with a `style` (`CellNumber`, `CellText`, …) where it used to be a plain value, and converting a formatted workbook to a format without styles, such as CSV, now reports the styling as lost, which `onLoss: "fail"` refuses. The reader option `cellStyles: Option.some(false)` reads cells as before.

`styledCell(cell, style)` gives a cell, or a plain value, a style.
