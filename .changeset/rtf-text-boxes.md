---
"@thomasfosterau/effect-document": minor
---

The RTF reader reads the text of text boxes, which goes after the paragraph each is anchored in; before, it was left out. Shapes without text are still reported in the `rtf.contentSkipped` diagnostic, now including Word 6 drawings (`\do`). It also reads text that follows `\*\cs` in a group, takes the Unicode text of `\upr`, and decodes the DOS code pages 437, 850 and 866 (`\pc`, `\pca`).
