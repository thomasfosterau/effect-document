---
"@thomasfosterau/effect-document": minor
---

**Breaking:** optional values are `Option` in the CSV options and in the reader, writer, format, `convert` and `detect` API. The other formats' own options are unchanged for now and will follow.

- An optional member of an options object takes an `Option`; leaving it out still means the default. An explicit `undefined` no longer compiles: pass `Option.none()`.
  - `CsvReaderOptions`, `CsvScanOptions`, `CsvInferenceOptions`, `CsvWriterOptions`, `CsvFormatOptions` and `SynthesisSpec`: `makeCsvReader({ treatFirstRowAsHeader: true })` becomes `makeCsvReader({ treatFirstRowAsHeader: Option.some(true) })`. The `options` that `sniffDialect` returns are `Option`s too, so they still pass straight to the reader.
  - `ConvertOptions`: `onLoss: "fail"` becomes `onLoss: Option.some("fail")`.
  - `DetectOptions` and `DetectHints`: `hints: { fileName: "a.csv" }` becomes `hints: Option.some({ fileName: Option.some("a.csv") })`.
  - `WriteOptions`: `{ trusted: true }` becomes `{ trusted: Option.some(true) }`.
- `Format.reader`, `Format.writer`, `Format.sniff` and `Reader.readStream` are `Option`s, and always present: `Csv.format.reader!.read(input)` becomes `Effect.flatMap(Effect.fromOption(Csv.format.reader), (reader) => reader.read(input))`. A format or reader of your own sets the ones it lacks to `Option.none()`.
- `Format.extensions` and `Format.mimeTypes` (and `Detectable`'s) are always present: an empty array when there are none.
- `ScannedTable.headers` and `CsvRows.headers` are `Option`s instead of `null`, and `truncationOf` returns an `Option` instead of `undefined`. A blank value in `CsvRows.rows` is still `null`.
