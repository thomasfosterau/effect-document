/**
 * effect-document: pptx
 *
 * A native PowerPoint (.pptx / PresentationML) reader and writer for a
 * presentation subset: slides of text-box / placeholder shapes whose content is
 * paragraphs, headings and lists with bold/italic/underline/strike runs and
 * links, and their speaker notes.
 */

import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { type Format } from "../../io/index.ts";
import { Pptx, type PptxFeature, PptxRead, type PptxReadFeature } from "./profile.ts";
import { makePptxReader, sniffPptx, type PptxReaderOptions } from "./reader.ts";
import { makePptxWriter, type PptxWriterOptions } from "./writer.ts";
import { MAIN_TYPES } from "./mainPart.ts";
import { settingOr } from "../../io/settings.ts";

export * from "./profile.ts";
export * from "./reader.ts";
export * from "./writer.ts";

/** The PPTX profile. */
export const profile = Pptx;

/** Options for the PPTX format bundle: its reader's and writer's options. */
export interface PptxFormatOptions {
  readonly reader?: Option.Option<PptxReaderOptions>;
  readonly writer?: Option.Option<PptxWriterOptions>;
}

/** Create a PPTX Format bundle with custom reader/writer options. */
export const makeFormat = (
  options: PptxFormatOptions = {},
): Format<PptxReadFeature, PptxFeature> => ({
  id: "pptx",
  sniff: Option.some(sniffPptx),
  extensions: Record.keys(MAIN_TYPES),
  mimeTypes: Record.values(MAIN_TYPES).map((type) => type.replace(/\.main\+xml$/, "")),
  readProfile: PptxRead,
  writeProfile: Pptx,
  reader: Option.some(makePptxReader(settingOr(options.reader, {}))),
  writer: Option.some(makePptxWriter(settingOr(options.writer, {}))),
});

/** The PPTX format bundle with default options, for use with `convert`. */
export const format: Format<PptxReadFeature, PptxFeature> = makeFormat();
