---
"@thomasfosterau/effect-document": minor
---

PDF superscripts and subscripts are read and written. The reader finds them by their size and height on the line, or by the `BaselineShift` in a file's tags, so an exponent or a note's mark is no longer plain text. `inline.superscript` and `inline.subscript` join the `Pdf` and `PdfWrite` profiles.
