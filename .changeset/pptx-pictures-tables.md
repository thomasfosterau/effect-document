---
"@thomasfosterau/effect-document": minor
---

The PPTX reader and writer keep a slide's pictures (`Picture`: file, alternate text and size) and tables (`TableShape`: merged cells, column widths, alignment, a head and a foot row). The `Pptx` profile gains `shape.picture`, `shape.table`, `doc.resources` and the new facet `attr.keyValue.picture`, so converting a read deck to a format without them now reports their loss. A deck narrowed to prose keeps its pictures as images, which were dropped without a report.
