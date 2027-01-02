---
"@thomasfosterau/effect-document": minor
---

RTF footnotes are read and written: the `Rtf` profile has `inline.note`. An endnote is read as one, with an `rtf.endnotes` diagnostic.

A profile's `notWithin` rules no longer reach into a note inside the node they are for, as a note is a text of its own. So a code block in a footnote in a Markdown table's cell, or bold in a footnote in an RTF heading, is kept.
