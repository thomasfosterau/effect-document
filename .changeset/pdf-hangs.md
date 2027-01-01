---
"@thomasfosterau/effect-document": minor
---

`/pdf` no longer hangs on two kinds of small, hostile file. A stream predictor whose rows have no width (`/Columns 0`) is refused; with the TIFF predictor it was undone forever. Painting nested forms over and over, and replacing text inside nested marked spans (`/ActualText`), now counts towards a new `PdfLimits` entry, `maxRepeatedWork` (10 million operators and characters by default), and the read fails with `LimitExceeded` past it. Painting a form for the first time in a read counts nothing.
