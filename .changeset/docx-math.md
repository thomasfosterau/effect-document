---
"@thomasfosterau/effect-document": minor
---

Word's equations are read and written. They were left out with a diagnostic, and a document's `Math` was dropped on the way to DOCX. An equation is TeX in `Math`, and Word's own equation in the file, and `inline.math` joins the `Docx` profile. The TeX reads back in one form (`{x}^{2}` as `x^2`), and a command that is not known is kept as text.
