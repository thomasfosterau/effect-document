---
"@thomasfosterau/effect-document": minor
---

The PDF writer embeds fonts: `makePdfWriter({ fonts })` takes TrueType and OpenType files for prose and code, sets each character in the first that has it, and embeds only the glyphs used, so Cyrillic, Greek, Chinese, Japanese and other text no longer becomes `?`. Text in a script that needs shaping is reported as `pdf.textNotShaped`. Output without `fonts` is unchanged.

The PDF reader joins lines of Chinese and Japanese without a space, and no longer puts one after an `/ActualText` that covers several glyphs.
