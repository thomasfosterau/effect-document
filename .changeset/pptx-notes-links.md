---
"@thomasfosterau/effect-document": minor
---

The PPTX reader and writer keep speaker notes (`Slide.notes`) and links, a link to another slide of the deck being `#slide-2`. The `Pptx` profile gains `deck.notes` and `inline.link`, so converting a read deck to a format without them now reports their loss.
