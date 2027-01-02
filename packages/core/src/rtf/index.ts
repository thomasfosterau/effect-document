/**
 * effect-document: rtf
 *
 * A Rich Text Format reader and writer for a small prose subset: paragraphs
 * and headings with bold, italic, underline, strikeout, small-caps, superscript and subscript runs.
 */

import * as Option from "effect/Option";
import { type Format } from "../io/index.ts";
import { Rtf, type RtfFeature } from "./profile.ts";
import { makeRtfReader } from "./reader.ts";
import { makeRtfWriter } from "./writer.ts";
import { sniffRtf } from "./sniff.ts";

export * from "./profile.ts";
export * from "./reader.ts";
export * from "./writer.ts";
export * from "./sniff.ts";

/** The RTF profile. */
export const profile = Rtf;

/** The RTF format bundle, for use with `convert`. */
export const format: Format<RtfFeature> = {
  id: "rtf",
  sniff: Option.some(sniffRtf),
  extensions: ["rtf"],
  mimeTypes: ["application/rtf", "text/rtf"],
  readProfile: Rtf,
  writeProfile: Rtf,
  reader: Option.some(makeRtfReader()),
  writer: Option.some(makeRtfWriter()),
};
