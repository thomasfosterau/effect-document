---
"@thomasfosterau/effect-document": minor
---

The PDF writer reports text it can't show. Characters outside WinAnsiEncoding (Greek, Cyrillic, CJK, most symbols) are still written as `?`, but a `pdf.charactersReplaced` diagnostic now says how many and which, so `convert` no longer calls such a conversion lossless and `onLoss: "fail"` stops it.
