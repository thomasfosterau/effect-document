/**
 * The XLSX profiles. Following the profile policy, the write profile
 * holds only what survives `read(write(doc))`; the read profile is what the
 * reader produces, which differs where the reader understands more than the
 * writer emits (non-grid sheets tagged `attr.data.kind`).
 *
 * Column widths (`<cols>`), merged ranges (`<mergeCells>`), custom row
 * heights (`<row ht customHeight="1">`), hidden rows, columns and worksheets
 * (`hidden="1"`, `<sheet state>`) and rich shared strings (bold,
 * italic, underline, strikethrough and superscript / subscript runs)
 * round-trip, and so do cell comments: legacy notes
 * (`xl/commentsN.xml` with the VML drawing Excel shows them with), whose body
 * is paragraphs, and so do threaded comments (replies, a resolved mark, a
 * date), whose text is plain (see `xlsxRules`), and cell and column styles
 * (number format, font, background, borders, alignment and wrapping; the look of a blank cell is
 * read back with `blankCells`), and the workbook's default font. Not (yet) preserved, so narrowed away on write
 * with a loss report: attributes. The fonts, sizes and colours of a rich
 * cell's runs are not read.
 */

import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf, type ProfileOptions } from "../../profile/index.ts";

/** The features the XLSX profile allows, as a list. */
export const xlsxFeatures = [
  "sheet.worksheet",
  "sheet.multiple",
  "sheet.merges",
  "sheet.columns",
  // hidden rows, columns and worksheets: `hidden="1"` and `<sheet state>`
  "sheet.hidden",
  "cell.text",
  "cell.number",
  "cell.boolean",
  "cell.error",
  "cell.blank",
  "cell.date",
  "cell.formula",
  // a rich shared string: runs of text under bold, italic, underline,
  // strikethrough and superscript / subscript marks
  "cell.richText",
  // number format, font, background, borders, alignment and wrapping, of cells and columns
  "cell.style",
  // the font of a cell without a style
  "doc.font",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.strong",
  "inline.emph",
  "inline.underline",
  "inline.strikeout",
  "inline.superscript",
  "inline.subscript",
  // a hyperlink: over a whole cell, as the worksheet's <hyperlinks> holds it
  "inline.link",
  // a cell comment: a legacy note, whose body is paragraphs (`block.para`,
  // allowed only inside a comment: see `xlsxRules`), or a thread of Excel's
  // threaded comments, whose text is plain
  "review.comments",
  "review.threads",
  "block.para",
] as const;

/** The inlines a threaded comment's plain text can't carry. */
const threadPlainFeatures = [
  "inline.strong",
  "inline.emph",
  "inline.underline",
  "inline.strikeout",
  "inline.superscript",
  "inline.subscript",
] as const;

/**
 * The structural rules both XLSX profiles keep: paragraphs only inside
 * a cell comment, and, as SpreadsheetML links a whole cell
 * (`<hyperlink ref>`), a `Link` in a rich cell is its only run.
 */
const xlsxRules: ProfileOptions = {
  notWithin: Option.some([
    {
      feature: "inline.link",
      within: "review.comments",
      reason: "a SpreadsheetML comment holds text, not links",
    },
    {
      feature: "inline.softBreak",
      within: "review.comments",
      reason: "a line break in a SpreadsheetML comment starts a new paragraph",
    },
    // a threaded comment (a thread's root and replies) is plain text, a line per
    // paragraph, so it keeps none of the marks a legacy note's rich runs do
    ...threadPlainFeatures.map((feature) => ({
      feature,
      within: "review.threads" as const,
      reason: "a threaded comment is plain text",
    })),
  ]),
  onlyWithin: Option.some([
    {
      feature: "block.para",
      within: "review.comments",
      reason: "a workbook holds paragraphs only in a cell comment",
    },
  ]),
  whole: Option.some([
    {
      feature: "inline.link",
      within: "cell.richText",
      reason: "SpreadsheetML links a whole cell, not part of its text",
    },
  ]),
};

/** What the XLSX writer preserves. */
export const Xlsx = defineProfile("xlsx", xlsxFeatures, xlsxRules);
/** The features the XLSX profile allows, as a type: the phantom of its documents. */
export type XlsxFeature = FeaturesOf<typeof Xlsx>;

/** What the XLSX reader produces. */
export const XlsxRead = defineProfile(
  "xlsx-read",
  [...xlsxFeatures, "attr.keyValue"] as const,
  xlsxRules,
);
/** The features of {@link XlsxRead}, what the XLSX reader produces, as a type. */
export type XlsxReadFeature = FeaturesOf<typeof XlsxRead>;
