---
"@thomasfosterau/effect-document": minor
---

A slide's shapes have a place: `geometry`, a `ShapeGeometry` of position, size, rotation and flip in points, on `TextBox`, `Picture`, `TableShape` and `Placeholder`. The PPTX reader and writer keep it, resolving layouts, masters and groups, and the Keynote reader reads position and size. The new feature is `shape.geometry`, which converting a deck to a format without it now reports as lost. A shape without a geometry is still written below the last such shape.
