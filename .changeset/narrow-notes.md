---
"@thomasfosterau/effect-document": minor
---

`narrow` and `convert` keep more of what a target has no node for. Footnotes, which were dropped, go to the end of the document as a numbered list (`[1]`), or after the word in brackets where the target has notes but not there, or in a cell or slide. The lines of a line block, a code block or a raw block that becomes a paragraph stay lines; a line block's ran together. A heading that becomes a paragraph is bold. The loss entry for a note is now `converted`.
