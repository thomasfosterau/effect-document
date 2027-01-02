---
"@thomasfosterau/effect-document": minor
---

The DOCX profile holds block quotes, horizontal rules and inline code, so converting to Word keeps them where it flattened or dropped them and reported a loss. The reader finds quotes and code by the names of their styles, in Word, LibreOffice and Pandoc files, and lines of code that follow each other are one block.
