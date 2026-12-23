---
"@thomasfosterau/effect-document": minor
---

The Numbers reader reads tables. It used to return each sheet's name and no cells. Text, numbers, booleans, dates, errors and merged ranges are read; each table is a worksheet, named `Sheet::Table` when its sheet holds several. Formulas read as their last result, durations as a number of days and rich text as plain text, each reported as a diagnostic, as are the comments, charts and other objects it leaves out. The Numbers profile gains `cell.date`, `cell.error` and `sheet.merges`.
