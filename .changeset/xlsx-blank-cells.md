---
"@thomasfosterau/effect-document": minor
---

Two XLSX reader options. `blankCells` reads empty cells that have a style, as `CellBlank`s: the borders and fills of empty cells, and the far edges of merged ranges. `cellDates: Option.some(false)` leaves dates as Excel's serial numbers. Neither changes what a reader without them gives.
