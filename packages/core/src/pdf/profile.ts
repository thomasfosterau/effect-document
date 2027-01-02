/**
 * The PDF profile: the prose subset the `/Pdf` entry reads and writes - headings,
 * paragraphs, bullet/ordered lists, tables, code blocks, block quotes and rules, with
 * bold/italic/underline/strikeout runs, superscripts, subscripts, inline code and links.
 *
 * Writing renders all of it. Reading recovers what survives on the page:
 * headings (by font size), paragraphs, lists, code blocks, bold, italic,
 * underlines, strikeouts, superscripts, subscripts, inline code, links and pictures, and tables
 * where the file is tagged; quotes (in untagged files) and rules are only drawn
 * lines and come back as plain text, or not at all.
 */

import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";

/** The features the PDF profile allows, as a list. */
export const pdfFeatures = [
  "block.plain",
  "block.para",
  "block.header",
  "block.bulletList",
  "block.orderedList",
  "block.codeBlock",
  "block.blockQuote",
  "block.horizontalRule",
  // its rows, merged cells, head, foot, caption and alignments; its columns'
  // widths are written and not read
  "block.table",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
  "inline.emph",
  "inline.strong",
  "inline.underline",
  "inline.strikeout",
  "inline.superscript",
  "inline.subscript",
  "inline.code",
  "inline.link",
  // where a link within the document leads: a heading's id, or that of an
  // empty span before the text; ids elsewhere are not kept
  "inline.span",
  "attr.id.header",
  "attr.id.span",
  "inline.image",
  // their width and height
  "attr.keyValue.image",
  // the pictures' files
  "doc.resources",
] as const;

/** The PDF profile. */
export const Pdf = defineProfile("pdf", pdfFeatures);

/** The features the PDF profile allows, as a type: the phantom of its documents. */
export type PdfFeature = FeaturesOf<typeof Pdf>;

/**
 * What the PDF writer preserves through `read(write(doc))`. Block
 * quotes, rules and line breaks aren't recovered by the
 * reader, so those are narrowed away (with a loss report) on write. Inline
 * code is kept: the writer tags its output and the reader takes blocks from
 * the tags, so a monospace run stays inside its paragraph.
 */
export const PdfWrite = defineProfile(
  "pdf-write",
  [
    "block.plain",
    "block.para",
    "block.header",
    "block.bulletList",
    "block.orderedList",
    "block.codeBlock",
    "block.table",
    "inline.str",
    "inline.space",
    "inline.softBreak",
    "inline.emph",
    "inline.strong",
    "inline.underline",
    "inline.strikeout",
    "inline.superscript",
    "inline.subscript",
    "inline.code",
    "inline.link",
    "inline.span",
    "attr.id.header",
    "attr.id.span",
    "inline.image",
    "attr.keyValue.image",
    "doc.resources",
  ] as const,
  {
    // Headings are set in bold, so the reader takes bold in a heading as the
    // heading's own look.
    notWithin: Option.some([
      {
        feature: "inline.strong",
        within: "block.header",
        reason: "headings are bold in PDF, so bold inside one reads back as the heading's own look",
      },
    ]),
  },
);

/** The features of {@link PdfWrite}, what the PDF writer accepts, as a type. */
export type PdfWriteFeature = FeaturesOf<typeof PdfWrite>;
