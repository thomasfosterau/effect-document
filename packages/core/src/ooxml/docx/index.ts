/**
 * effect-document: docx
 *
 * A native Word (.docx / WordprocessingML) reader and writer covering a rich
 * prose subset: headings, paragraphs, runs (bold/italic/underline/strike/
 * super/sub/small-caps), hyperlinks, bullet/ordered lists and tables.
 */

import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { type Format } from "../../io/index.ts";
import { Docx, type DocxFeature } from "./profile.ts";
import { makeDocxReader, sniffDocx, type DocxReaderOptions } from "./reader.ts";
import { makeDocxWriter, type DocxWriterOptions } from "./writer.ts";
import { MAIN_TYPES } from "./mainPart.ts";
import { settingOr } from "../../io/settings.ts";

export * from "./profile.ts";
export * from "./reader.ts";
export * from "./writer.ts";

/** The DOCX profile. */
export const profile = Docx;

/** Options for the DOCX format bundle: its reader's and writer's options. */
export interface DocxFormatOptions {
  readonly reader?: Option.Option<DocxReaderOptions>;
  readonly writer?: Option.Option<DocxWriterOptions>;
}

/** Create a DOCX Format bundle with custom reader/writer options. */
export const makeFormat = (options: DocxFormatOptions = {}): Format<DocxFeature> => ({
  id: "docx",
  sniff: Option.some(sniffDocx),
  extensions: Record.keys(MAIN_TYPES),
  mimeTypes: Record.values(MAIN_TYPES).map((type) => type.replace(/\.main\+xml$/, "")),
  readProfile: Docx,
  writeProfile: Docx,
  reader: Option.some(makeDocxReader(settingOr(options.reader, {}))),
  writer: Option.some(makeDocxWriter(settingOr(options.writer, {}))),
});

/** The DOCX format bundle with default options, for use with `convert`. */
export const format: Format<DocxFeature> = makeFormat();
