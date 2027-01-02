---
"@thomasfosterau/effect-document": minor
---

RTF superscript, subscript and small caps are read and written: the `Rtf` profile has `inline.superscript`, `inline.subscript` and `inline.smallCaps`. The reader also takes every kind of underline and double strikes, and the italics, small caps and underlines of a heading's style are no longer formatting of its text.

`narrow` now keeps a feature out of the inlines a profile's `notWithin` rules name, such as a link in a link in Markdown or underlined text in an RTF link. It had left it there without reporting it, so the narrowed document broke its profile.
