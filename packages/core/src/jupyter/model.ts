/**
 * A notebook as its file has it (nbformat 4): cells, and the outputs of the
 * ones with code. What programs commonly leave out may be missing.
 */

import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import { AttrValue } from "../schema/index.ts";

/** Text, whole or as its lines. */
const Lines = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
export type Lines = typeof Lines.Type;

/** Any JSON value, which a document's attributes can have as well. */
export type Json = AttrValue;

export const isJsonArray = (value: Json): value is ReadonlyArray<Json> => Array.isArray(value);

export const JsonObject = Schema.Record(Schema.String, AttrValue);
export type JsonObject = typeof JsonObject.Type;

/** One output in several forms, each under its media type. */
const MimeBundle = JsonObject;
export type MimeBundle = typeof MimeBundle.Type;

const Count = Schema.optional(Schema.NullOr(Schema.Finite));

const Output = Schema.Struct({
  output_type: Schema.String,
  metadata: Schema.optional(JsonObject),
  execution_count: Count,
  // stream
  name: Schema.optional(Schema.String),
  text: Schema.optional(Lines),
  // execute_result and display_data
  data: Schema.optional(MimeBundle),
  // error
  ename: Schema.optional(Schema.String),
  evalue: Schema.optional(Schema.String),
  traceback: Schema.optional(Lines),
});
export type Output = typeof Output.Type;

const Cell = Schema.Struct({
  cell_type: Schema.String,
  id: Schema.optional(Schema.String),
  metadata: Schema.optional(JsonObject),
  source: Lines,
  attachments: Schema.optional(Schema.Record(Schema.String, MimeBundle)),
  execution_count: Count,
  outputs: Schema.optional(Schema.Array(Output)),
});
export type Cell = typeof Cell.Type;

export const Notebook = Schema.Struct({
  nbformat: Schema.Finite,
  nbformat_minor: Schema.optional(Schema.Finite),
  metadata: Schema.optional(JsonObject),
  cells: Schema.Array(Cell),
});
export type Notebook = typeof Notebook.Type;
