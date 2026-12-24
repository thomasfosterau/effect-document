---
"@thomasfosterau/effect-document": minor
---

The Numbers reader reads formulas (`CellFormula`), translated to Excel's references, operators and function names, with their last results; the `Numbers` profile gains `cell.formula`. Formulas Excel has no equivalent for are still read as their last result and reported as `numbers.formulasFlattened`.

The XLSX writer follows the sheets it has to rename (a name with `:` or over 31 characters, or a repeated one) in the formulas that refer to them.
