---
"@thomasfosterau/effect-document": minor
---

The DOCX reader finds headings and lists through the document's styles, and numbers lists as Word does.

- Headings are found by outline level, the paragraph's own or its style's, and by the style's built-in name, so a document made in German or French Word keeps its headings. Before, only the English style ids `Heading1` to `Heading6` were known. Levels 7 to 9 are read as level 6, with a `docx.headingLevel` diagnostic.
- A paragraph whose style puts it in a list (`List Bullet`, `List Number 2`) is a list item.
- A list that goes on after other text starts at its next number, not at 1, and a definition that takes its levels from a list style, or a list that changes one, is followed.
- Ordered lists keep their `numberStyle` and `numberDelim`, read and written. Decimal numbers with a full stop leave both unset.

The DOCX writer gives a nested ordered list its `start` at its own level. Word ignored it before, and could go on counting from an earlier list.
