---
"@thomasfosterau/effect-document": patch
---

PDF text extraction loads a font shared by several pages, and parses a Form XObject painted more than once, only once per file.
