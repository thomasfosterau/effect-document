---
"@thomasfosterau/effect-document": patch
---

CSV previews (`maxRows`) find records with the CSV scanner itself, so the rows are always the first rows of a full read. A quote inside an unquoted field (`12" pizza`), a quote in a skipped line, blank lines and comment lines no longer make a preview read too much or too little, and `isTruncated` says exactly whether another record follows. A preview of bytes decodes only the part it needs.
