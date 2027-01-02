---
"@thomasfosterau/effect-document": minor
---

The PDF reader reads when a document was made and changed as `created` and `modified`, in the form DOCX uses, and its language as `lang`. The writer writes them, and `creator`, which were left out. A date that is none is reported as `pdf.metadataSkipped`.
