---
"@thomasfosterau/effect-document": minor
---

Encrypted PDFs are read. A file that opens without a password, only marked as not to be printed or copied from, needs nothing; for the others the PDF reader takes a `password`, as do `openPdf` and `PdfFile.open`. RC4 and AES are supported, in every revision of the standard security handler. `PdfFile.locked` says why a file can't be decrypted, and `PdfEncryptedError` has a `reason`.
