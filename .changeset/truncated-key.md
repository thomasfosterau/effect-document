---
"@thomasfosterau/effect-document": minor
---

A truncated preview is marked under the metadata key `"effect-document/truncated"` (was `"truncated"`), so it no longer overwrites a source file's own `truncated` metadata. **Breaking** only for code that reads `meta.truncated` directly: use `isTruncated`, `truncationOf` or `TRUNCATED_META_KEY`.
