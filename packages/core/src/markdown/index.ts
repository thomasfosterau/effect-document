/**
 * effect-document: Markdown
 *
 * A reader and a writer for Markdown as GitHub renders it and for CommonMark,
 * and the syntax tree they are built on, for programs that work on Markdown
 * itself.
 */

import * as Option from "effect/Option";
import { type Format } from "../io/index.ts";
import { settingOr } from "../io/settings.ts";
import { CommonMark, type CommonMarkFeature, Gfm, type GfmFeature } from "./profile.ts";
import { makeCommonMarkReader, makeMarkdownReader, type MarkdownReaderOptions } from "./reader.ts";
import { sniffMarkdown } from "./sniff.ts";
import { makeCommonMarkWriter, makeMarkdownWriter, type MarkdownWriterOptions } from "./writer.ts";

export * from "./Markdown.ts";
export * from "./profile.ts";
export {
  makeCommonMarkReader,
  makeMarkdownReader,
  MarkdownReader,
  MarkdownReaderOptions,
} from "./reader.ts";
export * from "./sniff.ts";
export * from "./writer.ts";

/** The profile of Markdown as GitHub renders it. */
export const profile = Gfm;

/** Options for the Markdown format bundles: their reader's and writer's options. */
export interface MarkdownFormatOptions {
  readonly reader?: Option.Option<MarkdownReaderOptions>;
  readonly writer?: Option.Option<MarkdownWriterOptions>;
}

const names = {
  extensions: ["md", "markdown", "mdown", "mkd"],
  mimeTypes: ["text/markdown"],
} as const;

/** Create a Markdown Format bundle with custom reader and writer options. */
export const makeFormat = (options: MarkdownFormatOptions = {}): Format<GfmFeature> => ({
  id: "markdown",
  sniff: Option.some(sniffMarkdown),
  ...names,
  readProfile: Gfm,
  writeProfile: Gfm,
  reader: Option.some(makeMarkdownReader(settingOr(options.reader, {}))),
  writer: Option.some(makeMarkdownWriter(settingOr(options.writer, {}))),
});

/**
 * Markdown as GitHub renders it: CommonMark with tables, strikeout, task
 * lists, footnotes and maths. For use with `convert`.
 */
export const format: Format<GfmFeature> = makeFormat();

/** Create a CommonMark Format bundle with custom reader and writer options. */
export const makeCommonMarkFormat = (
  options: MarkdownFormatOptions = {},
): Format<CommonMarkFeature> => ({
  id: "commonmark",
  sniff: Option.some(sniffMarkdown),
  ...names,
  readProfile: CommonMark,
  writeProfile: CommonMark,
  reader: Option.some(makeCommonMarkReader(settingOr(options.reader, {}))),
  writer: Option.some(makeCommonMarkWriter(settingOr(options.writer, {}))),
});

/** CommonMark without extensions, for use with `convert`. */
export const commonmarkFormat: Format<CommonMarkFeature> = makeCommonMarkFormat();
