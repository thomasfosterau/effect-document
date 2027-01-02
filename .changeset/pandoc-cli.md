---
"@thomasfosterau/effect-document": minor
---

`/PandocCli` is a new entry that runs programs. `pandocFormat("rst")` gives a reader and writer for any format the installed `pandoc` knows, for use with `convert`. `pandoc` runs in its sandbox unless `sandbox` is turned off. `runPandocFilter` runs a Pandoc JSON filter over a document.
