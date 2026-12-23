---
"@thomasfosterau/effect-document": minor
---

The Pages reader reads the document's body text alone. It used to mix in headers, footers, footnotes, table cells and template text, in no useful order. Tables, images and shapes placed in the text are reported as `pages.attachmentsSkipped`; a page-layout document, which has no body, is read as its text boxes and reported as `pages.noBody`.

A reader given another iWork app's document (a `.key` read as Pages) now fails with the new `IworkErrorReason` `WrongIworkApp`, naming the app that made it, where it used to return an empty document or template text.
