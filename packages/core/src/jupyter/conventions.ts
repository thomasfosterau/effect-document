/**
 * How a notebook is in a document, which its reader and writer agree on and
 * Pandoc does the same way: a cell is a `Div` with the class `cell` and its
 * kind, and an output in it one with the class `output` and its kind.
 */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Attributes, Block, Div } from "../schema/index.ts";
import { FORMAT } from "./notes.ts";

export const CELL = "cell";
export const OUTPUT = "output";

/** The class of a `Div` around an output that is Markdown, which has any blocks. */
export const MARKDOWN = "markdown";

/** What is between the names of several authors in a document's metadata. */
export const AUTHORS = "; ";

/** What a cell's `data` has of its attachments that no image in it shows. */
export const ATTACHMENTS = "attachments";

/** The raw formats of the media types that a raw cell names, or an output has. */
const RAW = [
  ["text/html", "html"],
  ["text/latex", "latex"],
  ["text/markdown", "markdown"],
  ["text/restructuredtext", "rst"],
  ["text/asciidoc", "asciidoc"],
  ["application/pdf", "pdf"],
] as const;

const RAW_FORMATS = HashMap.fromIterable<string, string>(
  Array.appendAll(RAW, [
    // what nbconvert calls them
    ["html", "html"],
    ["latex", "latex"],
    ["markdown", "markdown"],
    ["rst", "rst"],
    ["asciidoc", "asciidoc"],
  ]),
);

const MEDIA_TYPES = HashMap.fromIterable<string, string>(
  RAW.map(([mediaType, format]) => [format, mediaType]),
);

/** The format of a raw cell that names none: whatever the notebook is converted to. */
export const ANY_FORMAT = FORMAT;

/** The format of a raw cell by the name it has for it, which is one itself if it is no media type. */
export const rawFormatOf = (name: string): string =>
  Option.getOrElse(HashMap.get(RAW_FORMATS, name), () => (name.includes("/") ? ANY_FORMAT : name));

export const mediaTypeOf = (format: string): Option.Option<string> =>
  HashMap.get(MEDIA_TYPES, format === "tex" ? "latex" : format);

const classesOf = ({ attr }: Div): ReadonlyArray<string> =>
  Option.getOrElse(
    Option.flatMap(attr, ({ classes }) => classes),
    () => [],
  );

/** The classes after `first` of a `Div` whose first class it is. */
const kindOf = (block: Block, first: string): Option.Option<ReadonlyArray<string>> => {
  if (!Predicate.isTagged(block, "Div")) return Option.none();
  const [name, ...kinds] = classesOf(block);
  return name === first ? Option.some(kinds) : Option.none();
};

/** The kind of a cell, if a block is one. */
export const cellKind = (block: Block): Option.Option<string> =>
  Option.flatMap(kindOf(block, CELL), Array.head);

/** The classes that say what an output is, if a block is one. */
export const outputKind = (block: Block): Option.Option<ReadonlyArray<string>> =>
  kindOf(block, OUTPUT);

/** Whether a block is what is around Markdown in an output. */
export const isMarkdownOutput = (block: Block): boolean =>
  Option.exists(kindOf(block, MARKDOWN), Array.isReadonlyArrayEmpty);

/** The `data` of a `Div`. */
export const dataOf = ({ attr }: Div): NonNullable<Option.Option.Value<Attributes["data"]>> =>
  Option.getOrElse(
    Option.flatMap(attr, ({ data }) => data),
    () => ({}),
  );
