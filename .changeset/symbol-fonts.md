---
"@thomasfosterau/effect-document": minor
---

Text in Symbol, Wingdings and Webdings is read as the characters those fonts show: Greek letters, arrows, ticks and so on. RTF read it as the plain letters that share their codes, and left out `SYMBOL` fields without a result. DOCX left out its symbols (`w:sym`), and DOCX and PPTX kept codes of Unicode's private use area.
