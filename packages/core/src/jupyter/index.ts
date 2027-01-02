/**
 * effect-document: Jupyter
 *
 * A reader and a writer for Jupyter notebooks (`.ipynb`, nbformat 4): each
 * cell is a `Div`, its Markdown is read, and its outputs are in it.
 */

import * as Option from "effect/Option";
import { type Format } from "../io/index.ts";
import { settingOr } from "../io/settings.ts";
import { FORMAT } from "./notes.ts";
import { Jupyter, type JupyterFeature } from "./profile.ts";
import { type JupyterReaderOptions, makeJupyterReader } from "./reader.ts";
import { sniffJupyter } from "./sniff.ts";
import { makeJupyterWriter } from "./writer.ts";

export { Jupyter, type JupyterFeature, jupyterFeatures } from "./profile.ts";
export { JupyterReader, JupyterReaderOptions, makeJupyterReader } from "./reader.ts";
export * from "./sniff.ts";
export { JupyterWriter, makeJupyterWriter } from "./writer.ts";

/** The Jupyter profile. */
export const profile = Jupyter;

/** Options for the Jupyter format bundle: its reader's options. */
export interface JupyterFormatOptions {
  readonly reader?: Option.Option<JupyterReaderOptions>;
}

/** Create a Jupyter Format bundle with custom reader options. */
export const makeFormat = (options: JupyterFormatOptions = {}): Format<JupyterFeature> => ({
  id: FORMAT,
  sniff: Option.some(sniffJupyter),
  extensions: ["ipynb"],
  mimeTypes: ["application/x-ipynb+json"],
  readProfile: Jupyter,
  writeProfile: Jupyter,
  reader: Option.some(makeJupyterReader(settingOr(options.reader, {}))),
  writer: Option.some(makeJupyterWriter()),
});

/** Jupyter notebooks with the default options, for use with `convert`. */
export const format: Format<JupyterFeature> = makeFormat();
