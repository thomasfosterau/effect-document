---
"@thomasfosterau/effect-document": minor
---

The DOCX reader reads the bold, italics, underline, strikeout, small caps and superscript a character style gives (Word's `Strong` and `Emphasis`, for example), and double strikethrough, which were lost. Text Word hides was read as if it were shown; it is now left out, with a `docx.contentSkipped` diagnostic.
