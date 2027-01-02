---
"@thomasfosterau/effect-document": minor
---

The DOCX, XLSX and PPTX readers open password-protected files, as Office has written them since 2007: `password: Option.some(Redacted.make("…"))`. A file that Office protects only from changes opens without one. A `.doc`, `.xls` or `.ppt` file of Office 97 to 2003 now fails with the code `Unsupported`; it was `Encrypted`, as if it had a password.
