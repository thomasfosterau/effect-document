/**
 * The RTF profile: a small prose subset - paragraphs, headings, lists and tables with
 * bold, italic, underlined, struck out, small-caps, superscript and subscript text. A table keeps its
 * merged cells, widths, alignment, head and caption; its foot reads back as
 * body rows. RTF (in this subset)
 * has no classes or quotes, so converting a richer
 * document to RTF forces those features to be narrowed away.
 */

import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";

/** The features the RTF profile allows, as a list. */
export const rtfFeatures = [
  "block.para",
  "block.plain",
  "block.header",
  "block.bulletList",
  "block.orderedList",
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
  "inline.smallCaps",
  "inline.link",
  // an equation, as TeX
  "inline.math",
  // a heading's id, kept as a bookmark around it, and any other bookmarked
  // text as a span with an id; ids elsewhere are not kept
  "inline.span",
  "attr.id.header",
  "attr.id.span",
  // a footnote, with any of the blocks above; an endnote is read as one
  "inline.note",
  // a picture, its file in the media bag, or linked; its alternate text is plain
  "inline.image",
  "doc.resources",
  // its width and height
  "attr.keyValue.image",
] as const;

/**
 * The RTF profile. Links are underlined, so the reader takes an underline in a
 * link, if the text around it has none, as the link's look. Headings are set in bold, so the reader takes bold in a
 * heading as the heading's own look: `Strong` inside a `Header` doesn't
 * round-trip, and `narrow` unwraps it with a loss entry.
 */
export const Rtf = defineProfile("rtf", rtfFeatures, {
  notWithin: Option.some([
    {
      feature: "inline.strong",
      within: "block.header",
      reason: "headings are bold in RTF, so bold inside one reads back as the heading's own look",
    },
    {
      feature: "inline.underline",
      within: "inline.link",
      reason:
        "links are underlined in RTF, so underlining inside one reads back as the link's own look",
    },
    {
      feature: "inline.note",
      within: "inline.note",
      reason: "a note in Word has no notes of its own",
    },
  ]),
});

/** The features the RTF profile allows, as a type: the phantom of its documents. */
export type RtfFeature = FeaturesOf<typeof Rtf>;
