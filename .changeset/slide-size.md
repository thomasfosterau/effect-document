---
"@thomasfosterau/effect-document": minor
---

`SlideShow.size` is defined in points, and is kept: the PPTX and Keynote readers read the size of a deck's slides, and the PPTX writer writes it. A deck without a size is now 16:9 (960 by 540 points), PowerPoint's own default, where it was 4:3; set `size` to `new SlideSize({ width: 720, height: 540 })` to keep that. Text, its spacing and list indents are sized by the slide, so a Keynote deck of 1920 by 1080 points is as legible as a smaller one, and titles are larger than other text.
