---
"@thomasfosterau/effect-document": minor
---

**Breaking:** a date cell (`CellDate`, `cell.date`) holds an Effect `DateTime.Utc`, not a JavaScript `Date`, and `dateSerial` takes one. A spreadsheet's dates have no time zone: the value's UTC fields are what the cell shows. Build one with `DateTime.makeUnsafe("2026-06-30")`, and get a `Date` back with `DateTime.toDateUtc`. The JSON form is the same ISO 8601 text, but text that is no date now fails to decode, where it used to give an invalid `Date`.

An XLSX cell with an ISO 8601 date and no time zone (`t="d"`) reads as written. It used to be read in the time zone of the computer, and so could be hours or a day off.
