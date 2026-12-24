---
"@thomasfosterau/effect-document": minor
---

The DOCX reader gives each table cell the borders and shading it has from the table or its style (first row, bands and so on), as well as its own. A plain grid adds nothing, and a table without lines now reads as one: its cells have borders of width 0. Two tables in a row are written with an empty paragraph between them, as Word would join them into one, and an empty paragraph between two tables is not read as content.
