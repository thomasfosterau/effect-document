---
"@thomasfosterau/effect-document": minor
---

The DOCX reader reads the text of SmartArt diagrams, as a nested list after the paragraph each is anchored to, where it left them out. A document with one gets a `docx.diagramText` diagnostic, as the diagram's look is not kept.

A paragraph next to a picture or table that is numbered by a `SEQ Figure` or `SEQ Table` field is now its caption, whatever its style. A drawing that can't be read stays before its caption, and so does the text of a text box.
