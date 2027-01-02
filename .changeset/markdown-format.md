---
"@thomasfosterau/effect-document": minor
---

`/Markdown` is a format: `convert` reads and writes Markdown as GitHub renders it (`Markdown.format`) and CommonMark (`Markdown.commonmarkFormat`).

- The reader takes tables, strikeout, task lists, footnotes and maths, resolves reference links, and keeps HTML as raw HTML or, with `html: Option.some(false)`, as text. `maxDepth`, `maxLength` and `maxRepeated` bound what an untrusted document can cost.
- What the writer makes reads back as the same document, with text that looks like markup escaped. What Markdown has no form for, such as merged cells, is reported.
- `sniffMarkdown` lets `detect` recognise Markdown.

The syntax tree and `Markdown.parse` are unchanged, and the built-in `Profiles.Markdown` still allows more than either dialect.
