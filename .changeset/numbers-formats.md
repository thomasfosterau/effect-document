---
"@thomasfosterau/effect-document": minor
---

The Numbers reader keeps cells' number formats, as Excel format codes in `style.numberFormat`: decimals, currency, percentages, dates, durations, fractions and custom formats. The `Numbers` profile gains `cell.style`, so a Numbers document needs narrowing for a format without cell styles, such as CSV. A format Excel has no equivalent for is reported as `numbers.formatsApproximated`; the new `cellStyles` option (`NumbersReaderOptions`) set to false leaves formats out. The Pages reader gives a table's cells as the text they show.
