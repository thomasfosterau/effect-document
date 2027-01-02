/**
 * effect-document: HTML
 *
 * A reader for any web page or part of one, as browsers understand it, and a
 * writer whose output is safe to show whatever the document holds.
 */

import * as Option from "effect/Option";
import { type Format } from "../io/index.ts";
import { settingOr } from "../io/settings.ts";
import { Html, type HtmlFeature } from "./profile.ts";
import { type HtmlReaderOptions, makeHtmlReader } from "./reader.ts";
import { sniffHtml } from "./sniff.ts";
import { type HtmlWriterOptions, makeHtmlWriter } from "./writer.ts";

export * from "./profile.ts";
export { HtmlReader, HtmlReaderOptions, makeHtmlReader } from "./reader.ts";
export * from "./sniff.ts";
export { HtmlWriter, HtmlWriterOptions, makeHtmlWriter } from "./writer.ts";

/** The HTML profile. */
export const profile = Html;

/** Options for the HTML format bundle: its reader's and writer's options. */
export interface HtmlFormatOptions {
  readonly reader?: Option.Option<HtmlReaderOptions>;
  readonly writer?: Option.Option<HtmlWriterOptions>;
}

/** Create an HTML Format bundle with custom reader and writer options. */
export const makeFormat = (options: HtmlFormatOptions = {}): Format<HtmlFeature> => ({
  id: "html",
  sniff: Option.some(sniffHtml),
  extensions: ["html", "htm", "xhtml"],
  mimeTypes: ["text/html", "application/xhtml+xml"],
  readProfile: Html,
  writeProfile: Html,
  reader: Option.some(makeHtmlReader(settingOr(options.reader, {}))),
  writer: Option.some(makeHtmlWriter(settingOr(options.writer, {}))),
});

/** HTML with the default options, for use with `convert`. */
export const format: Format<HtmlFeature> = makeFormat();
