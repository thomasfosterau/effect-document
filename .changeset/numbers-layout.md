---
"@thomasfosterau/effect-document": minor
---

The Numbers reader reads column widths, row heights, hidden rows, columns and sheets, and styled text in cells (`CellRichText`, with character styles and links), which it used to drop. The `Numbers` profile gains `sheet.columns`, `sheet.hidden`, `cell.richText` and the inline features rich text needs. `numbers.richTextFlattened` is now reported only for cells with lists, whose labels are not read.
