---
"@thomasfosterau/effect-document": minor
---

`toSlides` makes a deck of a document, starting a slide at each heading of the slide level by Pandoc's rules, and `convert` takes a `transform` to make such a change between reading and narrowing: DOCX to PPTX with `transform: Option.some(toSlides)` gives a slide a heading. The PPTX writer now fits shapes without a `geometry` on the slide, making pictures and then text smaller where there is too little room, and scales text that is too long for its box.
