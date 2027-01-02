---
"@thomasfosterau/effect-document": minor
---

The PDF reader reads text that doesn't run left to right along the page, and can read columns in order.

- Text that runs in another direction than the rest of its page was dropped; each run is now a paragraph. Pages set sideways read as any other, text along a curve is one line, and vertical writing follows its columns. `rotatedText: Option.some("skip")` leaves rotated text out.
- Hebrew and Arabic come out in logical order, with their letters' presentation forms read as the letters.
- `readingOrder: Option.some("layout")` reads an untagged page by where its lines are, one column after another, for files that show their columns mixed. The default is still the file's own order.
- `TextGlyph` has a new `angle` and `vertical`.
- Pages with thousands of links are read in a fraction of the time.
