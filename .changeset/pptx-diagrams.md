---
"@thomasfosterau/effect-document": minor
---

The PPTX reader reads the text of SmartArt diagrams, as a text box holding a nested list, where it left diagrams out. Each deck with one gets a `pptx.diagramText` diagnostic, as the diagram's look is not kept.
