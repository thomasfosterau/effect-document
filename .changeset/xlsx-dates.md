---
"@thomasfosterau/effect-document": minor
---

XLSX dates are dates. The reader reads a number whose format shows a day, a month or a year as a `CellDate` (built-in and custom formats, both date systems), where it used to read a `CellNumber`. The writer writes a `CellDate` as Excel does, a formatted number, where it used to write ISO text; a date outside 1900 to 9999 is still text, reported as `xlsx.dateOutOfRange`. The `Xlsx` profile gains `cell.date`, so converting dates to XLSX no longer reports a loss.

A column of dates without a width of its own is widened to show them.
