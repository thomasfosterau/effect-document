/**
 * effect-document: pdf/cos
 *
 * The low-level PDF object layer ("COS"): the object model, the lexer and
 * parser, stream filters, the cross-reference machinery for opening (and
 * repairing) files, and the serializer for writing them.
 */

export * from "./objects.ts";
export * from "./parser.ts";
export * from "./filters.ts";
export { DEFAULT_PDF_LIMITS, PdfFilterError, PdfLimits, type ResolvedPdfLimits } from "./limits.ts";
export * from "./file.ts";
export * from "./encrypted.ts";
export * from "./serialize.ts";
