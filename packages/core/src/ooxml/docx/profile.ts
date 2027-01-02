/**
 * The DOCX profile: a rich prose subset of the schema - headings, paragraphs,
 * ordered/bullet lists and tables, with the common inline formatting plus
 * links, plus block quotes, rules and code. A table keeps its
 * merged cells, widths, alignment, head and caption; its foot reads back as
 * body rows. A cell keeps its shading, borders, vertical alignment and wrapping. (No spreadsheets or slides.)
 *
 * Following the profile policy, it holds only what survives
 * `read(write(doc))`. The writer also renders divs and line blocks
 * (flattened) and quotations (as marks), but
 * they don't read back as such, so converting to DOCX narrows them with a
 * loss report until they round-trip.
 */

import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf } from "../../profile/index.ts";

/** The features the DOCX profile allows, as a list. */
export const docxFeatures = [
  "block.plain",
  "block.para",
  "block.header",
  "block.bulletList",
  "block.orderedList",
  // paragraphs in the `Code` or `Quote` style, or a content control around
  // what those can't tell apart; an empty paragraph with a line under it
  "block.codeBlock",
  "block.blockQuote",
  "block.horizontalRule",
  "block.table",
  // a paragraph of pictures with a caption paragraph; any other is flattened
  // to its paragraphs, with a diagnostic
  "block.figure",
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
  "inline.smallCaps",
  "inline.code",
  "inline.link",
  // Word's own equations; the TeX reads back in the form this package writes it in
  "inline.math",
  // a picture, its file in the media bag, or linked; its alternate text is plain
  "inline.image",
  "doc.resources",
  // its width and height
  "attr.keyValue.image",
  // a footnote, with any of the blocks above; an endnote is read as one
  "inline.note",
  // a heading's id, kept as a bookmark around it, and any other bookmarked
  // text as a span with an id; ids elsewhere are not kept
  "inline.span",
  "attr.id.header",
  "attr.id.span",
  // shading, borders, vertical alignment and wrapping; a cell style's font and
  // number format are left out with a diagnostic
  "attr.style.tableCell",
] as const;

/** The DOCX (WordprocessingML) profile. */
export const Docx = defineProfile("docx", docxFeatures, {
  notWithin: Option.some([
    {
      feature: "inline.note",
      within: "inline.note",
      reason: "a note in Word has no notes of its own",
    },
  ]),
});

/** The features the DOCX profile allows, as a type: the phantom of its documents. */
export type DocxFeature = FeaturesOf<typeof Docx>;
