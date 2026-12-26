---
"@thomasfosterau/effect-document": minor
---

The new `/Markdown` subpath parses Markdown to a typed syntax tree: CommonMark 0.31.2, with GitHub's extensions, footnotes and `$…$` maths, each optional. It is the parser that was `@thomasfosterau/effect-parse/Markdown`, and needs that package as `/csv` does.

- The tree is [mdast](https://github.com/syntax-tree/mdast)'s, with source offsets, `Option`s for absent values and a schema for each node.
- `html: Option.some(false)` reads tags and comments as text, so the tree has no `html` nodes.
- It is not yet a format that `convert` takes.

Coming from `@thomasfosterau/effect-parse/Markdown`: options are `Option`s, and `extensions` is a whole set, so `{ extensions: { tables: true } }` is now `{ extensions: Option.some({ ...Markdown.commonmark, tables: true }) }`.
