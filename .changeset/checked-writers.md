---
"@thomasfosterau/effect-document": minor
---

Every format's writer now checks its document against the format's profile. A `Doc<F>` can still break a structural rule (`Strong` inside a heading, for RTF) or hold nodes branded in with `trustAs`; the writers used to drop these without a word. Such a document is now narrowed first, and each kind of change is logged as a `<format>.nonConforming` diagnostic.

- `Writer.write` takes an optional second argument, `{ trusted: Option.some(true) }`, that skips the check for a document `narrow` or `validate` just returned. `convert` passes it.
- `makeWriter(format, profile, render)` builds a writer with the check.
- The XLSX writer widens a link over part of a cell's text over the whole cell, and reports it, where it used to fail. It still fails for a `trusted` document.
- `narrow` keeps the quotation marks of a `Quoted` the target can't hold.
- `profile.is` and `validate` are faster on spreadsheets (87 ms to 2 ms for XLSX's profile on 160,000 cells), so the check costs a write little.
