---
"@thomasfosterau/effect-document": patch
---

Bundlers now drop the parts of the library an app doesn't use: `dist/` has one file per module, and the calls each makes while loading are marked pure.
