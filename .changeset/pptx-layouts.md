---
"@thomasfosterau/effect-document": minor
---

The PPTX writer gives a deck real layouts (Title Slide, Title and Text, Title Only, Blank) in place of a single blank one. A title without a `geometry`, and the body text or subtitle when nothing else needs room, take their place from the layout, so titles sit at one height, a title slide is centred, and slides follow a new template. Text is marked with the language in the document's metadata (`meta.lang`); without one it is no longer marked as US English.
