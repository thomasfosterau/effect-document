---
"@thomasfosterau/effect-document": minor
---

PDF underlines and strikeouts are read: from the lines that a page draws under and through its text, or from the `TextDecorationType` in a file's tags. The line under a link is the look of links and is left out. `inline.underline` and `inline.strikeout` join the `PdfWrite` profile, so converting to PDF keeps them. `PageText` has the page's horizontal lines as `rules`.
