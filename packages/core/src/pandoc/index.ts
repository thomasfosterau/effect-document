/**
 * effect-document: pandoc
 *
 * Pandoc's document model in its JSON form (`pandoc -t json`, `pandoc -f
 * json`): a reader and a writer, and schemas for the model itself.
 */

import * as Option from "effect/Option";
import { type Format } from "../index.ts";
import { FORMAT } from "./notes.ts";
import { Pandoc, type PandocFeature } from "./profile.ts";
import { makePandocReader } from "./reader.ts";
import { sniffPandoc } from "./sniff.ts";
import { makePandocWriter } from "./writer.ts";

export * from "./ast.ts";
export * from "./profile.ts";
export {
  makePandocReader,
  PandocReaderLive,
  type PandocReaderOptions,
  PandocReaderTag,
} from "./reader.ts";
export * from "./sniff.ts";
export * from "./writer.ts";

/** The Pandoc profile. */
export const profile = Pandoc;

/** The Pandoc JSON format bundle, for use with `convert`. */
export const format: Format<PandocFeature> = {
  id: FORMAT,
  sniff: Option.some(sniffPandoc),
  extensions: ["json"],
  mimeTypes: ["application/json"],
  readProfile: Pandoc,
  writeProfile: Pandoc,
  reader: Option.some(makePandocReader()),
  writer: Option.some(makePandocWriter()),
};
