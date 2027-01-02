---
"@thomasfosterau/effect-document": minor
---

The PDF reader reads the text that annotations show over the page, which it left out without a word: the values of form fields, each on the line it is filled in on, text boxes and stamps. `annotations: Option.some("skip")` leaves it out. Text in layers that are not shown when the file is opened was read as if it were; it is now left out, with a `pdf.hiddenLayers` diagnostic, unless `hiddenLayers: Option.some("read")` asks for it.
