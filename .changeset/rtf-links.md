---
"@thomasfosterau/effect-document": minor
---

RTF links and bookmarks are read and written: the `Rtf` profile has `inline.link`, `inline.span`, `attr.id.header` and `attr.id.span`, and keeps `inline.underline` out of links, which are underlined in RTF.

In DOCX, a link to a bookmark in another document keeps the document's address as well as the bookmark, and a link's screen tip is read and written as its `title`.
