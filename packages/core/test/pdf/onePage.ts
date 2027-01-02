/** PDFs for the tests, built from their content streams. */

import {
  latin1ToBytes,
  pdfArray,
  PdfBuilder,
  pdfDict,
  pdfName,
  type PdfObject,
  type PdfRef,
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
): Uint8Array => buildPages(contents, () => ({ resources, page, catalog: {} }));

/** A PDF as {@link somePages} makes it, whose parts may refer to objects that `parts` adds. */
export const buildPages = (
  contents: ReadonlyArray<string>,
  parts: (
    pdf: PdfBuilder,
    pages: ReadonlyArray<PdfRef>,
  ) => {
    readonly resources: Record<string, PdfObject>;
    readonly page: Record<string, PdfObject>;
    readonly catalog: Record<string, PdfObject>;
  },
): Uint8Array => {
  const pdf = new PdfBuilder();
  const kids = contents.map(() => pdf.alloc());
  const { resources, page, catalog } = parts(pdf, kids);
  const pages = pdf.alloc();
  contents.forEach((content, index) =>
    pdf.set(
      kids[index]!,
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
  const root = pdfDict({ Type: pdfName("Catalog"), Pages: pages, ...catalog });
  return pdf.build({ root: pdf.add(root) });
};
