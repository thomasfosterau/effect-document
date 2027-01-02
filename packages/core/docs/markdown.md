# Markdown (`/Markdown`)

A reader and a writer for Markdown, and the syntax tree they are built on. It needs the `@thomasfosterau/effect-parse` peer.

- `format` is Markdown as GitHub renders it: [CommonMark](https://spec.commonmark.org/0.31.2/) 0.31.2 with the tables, strikeout, task lists and bare links of [GitHub Flavored Markdown](https://github.github.com/gfm/), footnotes and maths.
- `commonmarkFormat` is CommonMark alone.

For Pandoc's extensions (attributes, divs, citations, definition lists), go through [Pandoc JSON](pandoc.md).

## Converting

```ts
import { Io } from "@thomasfosterau/effect-document";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";

const toDocx = Io.convert({
  from: Markdown.format,
  to: Docx.format,
  input: Io.text("# Hello, *world*"),
});
```

### Reading

- A tight list's text is `Plain`, a loose one's `Para`. A task starts with "☐ " or "☒ ", which the writer turns back into `[ ]` and `[x]`.
- `<br>` is a line break. Other HTML is `RawBlock` and `RawInline` with the format `html`; with `html: Option.some(false)` it is text.
- Footnotes are `Note`s where they are referred to, and reference links have their targets. `maxRepeated` bounds what that can add to a document, 10,000,000 characters unless given. `maxDepth` and `maxLength` bound the rest.
- Only a code block's language is kept of its info string, with a `markdown.codeInfo` diagnostic for the rest.

### Writing

What the writer makes reads back as the same document, so text that looks like markup is escaped. Where Markdown has no plain form:

- A character beside emphasis is written as a reference (`&#97;*(b)*`) where CommonMark would not see the emphasis.
- `<!-- -->` stands between two formulas with nothing between them, and `<br>` is a break in a heading or a cell. A code span with `\|` in a cell is `<code>`.
- A list right after another takes a different marker. `bullet` chooses the first.
- A table loses merged cells, widths, its caption's place and its foot, with a `markdown.tableStructure` diagnostic. Its first row is the head only if the document has one: without, the head is empty.
- Letters and roman numerals in a list become digits (`markdown.listNumbering`).

A bare address in text, such as `https://example.com`, becomes a link when it is read again, as on GitHub. Its text stays the same.

## The syntax tree

`parse` gives the syntax tree of Markdown itself, for programs that work on it.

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

### Extensions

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

### Nodes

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

### Limits

Every string is Markdown, so nothing in a document's content fails. Parsing fails only when the document is beyond `maxDepth`, how deep nodes nest (200 unless given), or `maxLength`, how long the input is (no limit unless given). The failure is effect-parse's `ParseError`, whose `cause` is an `Option` of a `Markdown.LimitError` with the `limit` and its `maximum`. Within the limits, parsing takes time in proportion to the input, whatever is in it.

```ts
Markdown.parse("a".repeat(200_000), { maxLength: Option.some(100_000) }); // a failure
```

## Untrusted documents

The reader and the parser keep raw HTML and URLs as they are written, `javascript:` ones included. **Whatever renders the document must sanitise both.** With `html: Option.some(false)`, for the reader and the parser alike, tags and comments are read as text.

## API reference

### `@thomasfosterau/effect-document/Markdown`

| Export | Kind | Description |
| --- | --- | --- |
| `format`, `commonmarkFormat` | const | The format bundles, for use with `convert`. |
| `makeFormat`, `makeCommonMarkFormat` | function | Create a format bundle with reader and writer options. |
| `profile`, `Gfm` | const | The profile of Markdown as GitHub renders it. Not `gfm`, the parser's extensions. |
| `CommonMark` | const | The profile of CommonMark. |
| `gfmFeatures`, `commonmarkFeatures` | const | The features each profile allows, as a list. |
| `GfmFeature`, `CommonMarkFeature` | type | The same, as a type. |
| `makeMarkdownReader`, `makeCommonMarkReader` | function | Create a Reader. |
| `MarkdownReaderOptions` | schema | `html`, `maxDepth`, `maxLength` and `maxRepeated`. |
| `MarkdownReader` | class | The reader as a service: `MarkdownReader.layer` provides the default one, and `MarkdownReader.layerWith(options)` one with options. |
| `makeMarkdownWriter`, `makeCommonMarkWriter` | function | Create a Writer. |
| `MarkdownWriterOptions` | schema | `bullet`. |
| `MarkdownWriter` | class | The writer as a service, with the same two layers. |
| `sniffMarkdown` | const | The sniffer for `detect`: text with Markdown's markup, never more than a good guess. |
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
