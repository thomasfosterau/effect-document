---
"@thomasfosterau/effect-document": minor
---

`Document` has a `font`: what its text is in wherever a style names nothing else (the new `doc.font` feature). The XLSX reader and writer keep a workbook's default font there, where a workbook in anything but Calibri 11 was written back in Calibri. Converting such a workbook to a format without a default font reports it as formatting lost; the reader option `cellStyles: Option.some(false)` leaves it out. A document marked as a truncated preview now keeps its media bag.
