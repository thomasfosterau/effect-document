---
"@thomasfosterau/effect-document": patch
---

iWork `.iwa` components written as LZFSE containers (`bvx*` blocks) now decode instead of failing with "expected chunk type 0x00": `dechunk` detects the `bvx` magic and decodes `bvxn` (LZVN-compressed) blocks with a new dependency-free LZVN decoder, plus `bvx-` (raw) and `bvx$` (end-of-stream) blocks. Recent iWork versions write some components this way (e.g. a Numbers `Index/OperationStorage.iwa`). `bvx1`/`bvx2` (LZFSE proper) do not appear in `.iwa` files and fail with a clear typed `Malformed` error; truncated or malformed containers fail with a positioned `IworkError`, never a defect, under the same stream size limits as the Snappy framing.
