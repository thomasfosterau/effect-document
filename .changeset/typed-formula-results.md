---
"@thomasfosterau/effect-document": minor
---

A formula cell's cached `result` is typed: a number, a string, a boolean or a `CellError` (`FormulaResult`), where it was always a string. The XLSX reader and writer keep the type, so Excel no longer shows a number as text until it recalculates, and narrowing a formula away (to CSV, say) leaves a cell of the result's type. A formula without a result is written without a `<v>`, and reads back without one. Code that reads `result` as a string can use `cellToText`.
