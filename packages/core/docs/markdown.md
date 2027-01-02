# Markdown (`/Markdown`)

A parser of [CommonMark](https://spec.commonmark.org/0.31.2/) 0.31.2 to a typed syntax tree, with the extensions of [GitHub Flavored Markdown](https://github.github.com/gfm/), footnotes and maths. It needs the `@thomasfosterau/effect-parse` peer.

This is the syntax tree of Markdown itself, for programs that work on it. It is not yet a format: `convert` doesn't take it, and the `Markdown` profile has no reader or writer. To convert Markdown now, go through [Pandoc JSON](pandoc.md).

## Usage

```ts
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";

const root = Result.getOrThrow(Markdown.parse("# Hello, *world*"));

Markdown.parse("- [x] ~~old~~ *new*", { extensions: Option.some(Markdown.gfm) });
Markdown.parse("~~old~~", {
  extensions: Option.some({ ...Markdown.commonmark, strikethrough: true }),
});
```

## Extensions

`Markdown.commonmark` has none of them, and is the default. `Markdown.gfm` has all but `math`.

| Extension          | Adds                                                     |
| ------------------ | -------------------------------------------------------- |
| `tables`           | Tables, with cells between `\|`                          |
| `strikethrough`    | `~text~` and `~~text~~`                                  |
| `taskListItems`    | List items that start with `[ ]` or `[x]`                |
| `autolinkLiterals` | Links from bare URLs, `www.` domains and email addresses |
| `footnotes`        | `[^label]` and `[^label]: …`, as on GitHub               |
| `math`             | TeX between dollar signs                                 |

`math` changes what a `$` means, so it is not in `gfm`. It reads `$…$` and `$$…$$` in text as `inlineMath` nodes, and `$$…$$` on lines of its own as a `math` block, each with its TeX as the `value`. Prices stay text: white space can't follow the first `$` or precede the second, and a digit can't follow the second.

```ts
Markdown.parse("It costs $5, or $x^2$.", {
  extensions: Option.some({ ...Markdown.gfm, math: true }),
});
```

## The tree

The nodes have the types and fields of [mdast](https://github.com/syntax-tree/mdast), so a `switch` on `type` narrows one. There are three differences:

- Each node has a `span`, its offsets in the input, in place of `position`.
- A value that may be absent (a link's `title`, a code block's `lang`) is an `Option`.
- Reference links are resolved to `link` nodes. The definitions are kept as `definition` nodes.

Every node type has a `Schema` of its name, which encodes to plain JSON with `null` for what is absent:

```ts
import * as Schema from "effect/Schema";

const json = Schema.encodeSync(Markdown.Root)(root);
Schema.decodeSync(Markdown.Root)(json); // the same tree
```

## Limits

Every string is Markdown, so nothing in a document's content fails. Parsing fails only when the document is beyond `maxDepth`, how deep nodes nest (200 unless given), or `maxLength`, how long the input is (no limit unless given). The failure is effect-parse's `ParseError`, whose `cause` is an `Option` of a `Markdown.LimitError` with the `limit` and its `maximum`. Within the limits, parsing takes time in proportion to the input, whatever is in it.

```ts
Markdown.parse("a".repeat(200_000), { maxLength: Option.some(100_000) }); // a failure
```

## Untrusted documents

The parser keeps raw HTML as `html` nodes and URLs as they are written, `javascript:` ones included. **Whatever renders the tree must sanitise both.** With `html: Option.some(false)` there are no `html` nodes: tags and comments are read as text.

## API reference

### `@thomasfosterau/effect-document/Markdown`

| Export | Kind | Description |
| --- | --- | --- |
| `parse` | function | Parse a document to a `Result` of its `Root`. |
| `parser` | function | The same as an effect-parse `Parser`, for its runners. In a stream it waits for the end, since a definition there can change what comes before it. |
| `ParserOptions` | interface | `extensions`, `html`, `maxDepth` and `maxLength`. |
| `Extensions` | interface | Which extensions are on. |
| `commonmark`, `gfm` | const | No extension, and every one but `math`. |
| `defaultMaxDepth` | const | The `maxDepth` unless one is given: 200. |
| `LimitError` | class | The document is beyond a limit. |
| `Root` | schema and type | A document. |
| `Block` | schema and type | `Paragraph`, `Heading`, `ThematicBreak`, `Blockquote`, `List`, `Code`, `Math`, `Html`, `Definition`, `FootnoteDefinition` or `Table`, each a schema and type too. |
| `Inline` | schema and type | `Text`, `Break`, `InlineCode`, `InlineMath`, `Emphasis`, `Strong`, `Delete`, `Link`, `Image`, `FootnoteReference` or `Html`, each a schema and type too. |
| `ListItem`, `TableRow`, `TableCell` | schema and type | The children of lists, tables and rows. |
| `Node` | type | Any node. |
| `Span` | schema and type | A node's offsets in the input, `end` excluded. |
| `Encoded` | type | What a node's schema encodes it to. |
