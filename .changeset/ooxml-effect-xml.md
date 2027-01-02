---
"@thomasfosterau/effect-document": minor
---

**Breaking:** the XLSX, DOCX and PPTX entries read XML with [`@thomasfosterau/effect-xml`](https://www.npmjs.com/package/@thomasfosterau/effect-xml), a new optional peer. Install it beside `@thomasfosterau/effect-parse` when you use them: `pnpm add @thomasfosterau/effect-xml`.

Reading is stricter, as XML requires. A file with an undeclared entity, a reference to a character XML forbids, or a raw control character now fails with a `DocumentParseError` that says where, as it is not well-formed XML. A literal line break or tab in an attribute reads as a space, and a carriage return in text as a line feed. Entities a file declares are never expanded: a reference to one fails.
