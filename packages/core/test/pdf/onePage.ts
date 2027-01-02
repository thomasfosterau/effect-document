/** PDFs for the tests, built from their content streams. */

import {
  latin1ToBytes,
  pdfArray,
  PdfBuilder,
  pdfDict,
  pdfName,
  type PdfObject,
  pdfStream,
} from "../../src/pdf/cos/index.ts";

/** A one-page PDF with the given content stream and resources. */
export const onePage = (
  content: string,
  resources: Record<string, PdfObject>,
  page: Record<string, PdfObject> = {},
): Uint8Array => somePages([content], resources, page);

/** A PDF with a page for each of `contents`, all with the same resources. */
export const somePages = (
  contents: ReadonlyArray<string>,
  resources: Record<string, PdfObject>,
  page: Record<string, PdfObject> = {},
): Uint8Array => {
  const pdf = new PdfBuilder();
  const pages = pdf.alloc();
  const kids = contents.map((content) =>
    pdf.add(
      pdfDict({
        Type: pdfName("Page"),
        Parent: pages,
        MediaBox: pdfArray([0, 0, 612, 792]),
        Contents: pdf.add(pdfStream(pdfDict(), latin1ToBytes(content))),
        Resources: pdfDict(resources),
        ...page,
      }),
    ),
  );
  pdf.set(pages, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray(kids), Count: kids.length }));
  return pdf.build({ root: pdf.add(pdfDict({ Type: pdfName("Catalog"), Pages: pages })) });
};
