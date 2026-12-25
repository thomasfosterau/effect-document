---
"@thomasfosterau/effect-document": minor
---

`Slide` gains `hidden` and `section` (features `deck.hidden` and `deck.section`): the PPTX reader and writer keep hidden slides and the names of a deck's sections, and the Keynote reader reads skipped slides as hidden. A conversion that shows hidden slides, or leaves section names out, reports it as a loss.
