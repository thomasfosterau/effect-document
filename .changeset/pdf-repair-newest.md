---
"@thomasfosterau/effect-document": patch
---

Repairing a PDF with a broken cross-reference table now takes the last definition of each object in the file. A newer copy in an object stream used to lose to an older plain one, so an edited file could read as it was before the edit.
