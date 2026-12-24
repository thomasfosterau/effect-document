---
"@thomasfosterau/effect-document": minor
---

Number formats can be shown as Excel shows them. `numberFormatter(code)` gives the text of a number, a date's serial (`dateSerial`) or a string in a format code: thousands, percentages, fractions, scientific notation, dates and elapsed times, conditions and sections, in US English. `displayText(cell)` does so for a cell and its `style.numberFormat`.

The XLSX reader option `formatted: Option.some(true)` reads each cell as the text Excel displays, so converting a workbook to CSV can give `25.6%` where it gives `0.256` by default.
