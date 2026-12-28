---
"@thomasfosterau/effect-document": patch
---

The CSV writer now guards against CSV (formula) injection by default: `escapeFormulae` is on, so a text field starting with `=`, `+`, `-`, `@`, a tab or a CR is prefixed with `'` and quoted, and spreadsheet apps will not run it as a formula when the file is opened. This applies to the default writer, `Csv.format` / `Csv.tsvFormat` and the `convert` pipeline that writes CSV from other formats. It changes the values, so pass `escapeFormulae: Option.some(false)` for output that programs read back verbatim, such as raw round-tripping.
