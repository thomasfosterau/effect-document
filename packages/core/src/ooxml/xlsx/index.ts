/**
 * effect-document: xlsx
 *
 * Native Excel (.xlsx) reader and writer. Implements OOXML SpreadsheetML
 * directly - the only third-party dependency is fflate (for zip).
 *
 * Supported: multiple sheets, shared strings, inline strings, numbers, booleans,
 * errors, dates, formulas (not evaluated), cell styles, comments, hyperlinks.
 */

import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { type Format } from "../../io/index.ts";
import { Xlsx, type XlsxFeature, XlsxRead, type XlsxReadFeature } from "./profile.ts";
import { makeXlsxReader, sniffXlsx, type XlsxReaderOptions } from "./reader.ts";
import { makeXlsxWriter, type XlsxWriterOptions } from "./writer.ts";
import { MAIN_TYPES } from "./mainPart.ts";
import { settingOr } from "../../io/settings.ts";

export * from "./a1.ts";
export * from "./xml.ts";
export * from "./cellTypes.ts";
export * from "./profile.ts";
export * from "./reader.ts";
export * from "./writer.ts";

/** The XLSX (write) profile: what survives a write -> read round trip. */
export const profile = Xlsx;

/** Options for the XLSX format bundle: its reader's and writer's options. */
export interface XlsxFormatOptions {
  readonly reader?: Option.Option<XlsxReaderOptions>;
  readonly writer?: Option.Option<XlsxWriterOptions>;
}

/** Create an XLSX Format bundle with custom reader/writer options. */
export const makeFormat = (
  options: XlsxFormatOptions = {},
): Format<XlsxReadFeature, XlsxFeature> => ({
  id: "xlsx",
  sniff: Option.some(sniffXlsx),
  extensions: Record.keys(MAIN_TYPES),
  mimeTypes: Record.values(MAIN_TYPES).map((type) => type.replace(/\.main\+xml$/, "")),
  readProfile: XlsxRead,
  writeProfile: Xlsx,
  reader: Option.some(makeXlsxReader(settingOr(options.reader, {}))),
  writer: Option.some(makeXlsxWriter(settingOr(options.writer, {}))),
});

/** The XLSX format bundle with default options, for use with `convert`. */
export const format: Format<XlsxReadFeature, XlsxFeature> = makeFormat();
