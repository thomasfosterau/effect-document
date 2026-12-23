---
"@thomasfosterau/effect-document": minor
---

**Breaking:** the optional fields of the tagged errors are `Option`s.

- `ParseError`'s `code` and `position`, every member of `SourcePosition`, and `ConversionError`'s `loss`: `error.code === "LimitExceeded"` becomes `Option.contains(error.code, "LimitExceeded")`, and `error.position?.row` becomes `Option.flatMap(error.position, (p) => p.row)`.
- `IworkError`'s `component`, `objectId` and `offset`, and the `code` of `PdfSyntaxError` and `PdfFilterError`.
- `applyFilter` (`/pdf/cos`) takes its decode parameters as an `Option`, none when left out.
- Build a position with `SourcePosition.make({ row: Option.some(3) })`, which fills in the rest.

An error's `cause` stays plain, as it is JavaScript's own `Error` property. The encoded (JSON) form of the errors is unchanged.

New: `PdfDictEntries`, the entries `pdfDict` takes.
