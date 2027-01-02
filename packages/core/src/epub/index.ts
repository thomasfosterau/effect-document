/**
 * effect-document: EPUB
 *
 * A reader for the books of EPUB 2 and 3, and a writer of EPUB 3, whose
 * pages are made as the HTML format makes them.
 */

import * as Option from "effect/Option";
import { type Format } from "../io/index.ts";
import { settingOr } from "../io/settings.ts";
import { FORMAT, MEDIA_TYPE } from "./conventions.ts";
import { Epub, type EpubFeature } from "./profile.ts";
import { type EpubReaderOptions, makeEpubReader } from "./reader.ts";
import { sniffEpub } from "./sniff.ts";
import { type EpubWriterOptions, makeEpubWriter } from "./writer.ts";

export * from "./profile.ts";
export { EpubReader, EpubReaderOptions, makeEpubReader } from "./reader.ts";
export * from "./sniff.ts";
export { EpubWriter, EpubWriterOptions, makeEpubWriter } from "./writer.ts";

/** The EPUB profile. */
export const profile = Epub;

/** Options for the EPUB format bundle: its reader's and writer's options. */
export interface EpubFormatOptions {
  readonly reader?: Option.Option<EpubReaderOptions>;
  readonly writer?: Option.Option<EpubWriterOptions>;
}

/** Create an EPUB Format bundle with custom reader and writer options. */
export const makeFormat = (options: EpubFormatOptions = {}): Format<EpubFeature> => ({
  id: FORMAT,
  sniff: Option.some(sniffEpub),
  extensions: ["epub"],
  mimeTypes: [MEDIA_TYPE],
  readProfile: Epub,
  writeProfile: Epub,
  reader: Option.some(makeEpubReader(settingOr(options.reader, {}))),
  writer: Option.some(makeEpubWriter(settingOr(options.writer, {}))),
});

/** EPUB with the default options, for use with `convert`. */
export const format: Format<EpubFeature> = makeFormat();
