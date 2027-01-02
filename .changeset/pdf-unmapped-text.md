---
"@thomasfosterau/effect-document": minor
---

The PDF reader reads text that has no `/ToUnicode` map: from embedded Type 1, CFF and TrueType font programs, the predefined CMaps of the older Chinese, Japanese and Korean character sets, ZapfDingbats, and the glyph numbers of Arial, Times New Roman and Courier New when they are not embedded. Characters it still can't read are reported as a `pdf.unreadableText` diagnostic instead of being dropped silently or guessed from unrelated codes. Compressed streams that are cut short are read as far as they go. `PageText` has a new `lostGlyphs` count.
