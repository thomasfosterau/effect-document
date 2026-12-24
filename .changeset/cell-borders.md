---
"@thomasfosterau/effect-document": minor
---

`Style` has `borders` (each side a `Border`: its kind of line, width in points and colour) and `wrap`, whether text too wide for its cell continues on another line. The XLSX reader and writer keep both, for cells and columns; a border is written as the Excel line nearest its width. Code that builds a `Style` without `Style.make` needs the two new fields.
