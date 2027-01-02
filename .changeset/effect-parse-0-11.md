---
"@thomasfosterau/effect-document": minor
---

**Breaking:** the optional peer `@thomasfosterau/effect-parse` is now `^0.11.0` (was `^0.6.2`), and the peer `effect` is `^4.2.0` (was `^4.1.5`). The package now installs beside the current effect-xml and effect-rdf, which need effect-parse 0.7 or later. To upgrade, move both peers. `Markdown.parse` fails with effect-parse's `ParseError`, whose `cause` and `description` are now `Option`s: read the limit with `Option.map(error.cause, (cause) => cause.limit)`.
