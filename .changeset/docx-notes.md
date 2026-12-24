---
"@thomasfosterau/effect-document": minor
---

DOCX footnotes are read and written as `Note`s, with the paragraphs, lists, tables and links in them. Endnotes are read as notes too, reported as `docx.endnotes`, since they are written back as footnotes. A profile's `notWithin` rules can now name `inline.note`: `narrow` keeps a feature out of a note's content, as `validate` already did.
