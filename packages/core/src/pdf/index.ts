/**
 * effect-document: pdf
 *
 * A PDF reader and writer for a prose subset of the schema, built on a
 * dependency-light PDF object layer (`./cos`): parsing (with repair of damaged
 * files), stream filters, text extraction and layout analysis, and writing.
 */

import * as Option from "effect/Option";
import { type Format, makeWriter } from "../io/index.ts";
import { Pdf, type PdfFeature, PdfWrite, type PdfWriteFeature } from "./profile.ts";
import { makePdfReader } from "./reader.ts";
import { makePdfWriter } from "./writer.ts";
import { sniffPdf } from "./sniff.ts";

export * from "./profile.ts";
export * from "./reader.ts";
export * from "./ocr.ts";
export * from "./writer.ts";
export { PdfFontFamily, PdfFonts } from "./fonts/set.ts";
export { PdfFontError } from "./fonts/sfnt.ts";
export * from "./sniff.ts";
export { DEFAULT_PDF_LIMITS, PdfLimits, type ResolvedPdfLimits } from "./cos/limits.ts";
export { decodeTextString, glyphToUnicode } from "./text/encodings.ts";
export {
  type PageImage,
  type PageLink,
  type PageText,
  type TextGlyph,
  extractPageText,
} from "./text/extract.ts";
export { type Glyph, type PdfFont, loadFont } from "./text/font.ts";
export type { Anchor, LinkTarget } from "./text/linkTargets.ts";
export type { PageRule, TextLines } from "./text/rules.ts";
export { layoutBlocks, ReadingOrder } from "./text/layout.ts";

/** The PDF profile. */
export const profile = Pdf;

/** The PDF format bundle, for use with `convert`. */
export const format: Format<PdfFeature, PdfWriteFeature> = {
  id: "pdf",
  sniff: Option.some(sniffPdf),
  extensions: ["pdf"],
  mimeTypes: ["application/pdf"],
  readProfile: Pdf,
  writeProfile: PdfWrite,
  reader: Option.some(makePdfReader()),
  // The writer renders the whole PDF profile; the format only promises what
  // reads back, so `convert` narrows to that.
  writer: Option.some(
    makeWriter("pdf", PdfWrite, (doc) =>
      makePdfWriter().write(doc, { trusted: Option.some(true) }),
    ),
  ),
};
