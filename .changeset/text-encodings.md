---
"@thomasfosterau/effect-document": minor
---

CSV, TSV, Markdown and Pandoc JSON given as bytes in UTF-16 with a byte-order mark, such as Excel's "Unicode Text", are read as UTF-16, as `contentToText` now does; they were read as UTF-8, which gave nonsense. Bytes that are not valid UTF-8, such as Windows-1252 text, are still read as U+FFFD, and are now reported as a `<format>.undecodableText` diagnostic. Decode such content first with `decodeText` from `/Encoding`.
