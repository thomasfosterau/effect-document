---
"@thomasfosterau/effect-document": minor
---

The DOCX, PPTX and RTF readers report content they leave out as `docx.contentSkipped`, `pptx.contentSkipped` and `rtf.contentSkipped` diagnostics, one for each kind (pictures, footnotes, comments, headers, speaker notes, tables on slides, …) with a count. These count as losses, so `convert` with `onLoss: "fail"` now refuses a file that holds such content. The DOCX reader also keeps text inside `w:dir` and `w:bdo`, which it used to drop.
