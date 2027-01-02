/**
 * Built-in profiles spanning the three document families. They demonstrate the
 * subset mechanism - poorer formats allow fewer features and fewer attribute
 * facets - and serve as ready targets for `narrow`/`convert`.
 *
 * Formats define their own profiles the same way (see `defineProfile`); these
 * are just the common ones.
 */

import * as Option from "effect/Option";
import {
  ALL_ATTR_FEATURES,
  ALL_BLOCK_FEATURES,
  ALL_DECK_FEATURES,
  ALL_DOC_FEATURES,
  ALL_FEATURES,
  ALL_INLINE_FEATURES,
  ALL_REVIEW_FEATURES,
  ALL_SHEET_FEATURES,
} from "../schema/feature.ts";
import { defineProfile } from "./profile.ts";

// ---- spreadsheets ---------------------------------------------------------

/** CSV/TSV: a single worksheet of text/number/boolean/blank cells, no styling. */
export const csvFeatures = [
  "sheet.worksheet",
  "cell.text",
  "cell.number",
  "cell.boolean",
  "cell.blank",
] as const;
/** The CSV profile: one worksheet of text, number, boolean and blank cells (with an optional header row). */
export const Csv = defineProfile("csv", csvFeatures);

/**
 * A full spreadsheet (XLSX/ODS): multi-sheet, all cell types, styling,
 * merges, and cell comments. A comment's body is blocks, so the prose
 * blocks are allowed, but only inside a comment (`onlyWithin`): a spreadsheet
 * document is still worksheets at its top level.
 */
export const Spreadsheet = defineProfile(
  "spreadsheet",
  [
    ...ALL_SHEET_FEATURES,
    ...ALL_INLINE_FEATURES, // rich-text cell runs
    ...ALL_REVIEW_FEATURES,
    ...ALL_BLOCK_FEATURES, // comment bodies, see `onlyWithin`
    ...ALL_ATTR_FEATURES,
    "doc.font",
  ],
  {
    onlyWithin: Option.some(
      ALL_BLOCK_FEATURES.map((feature) => ({
        feature,
        within: "review.comments",
        reason: "a spreadsheet holds prose blocks only in a comment",
      })),
    ),
  },
);

// ---- prose documents ------------------------------------------------------

/**
 * Markdown/Wikitext: common prose with ids & classes, no inline styling. It is
 * wider than what GitHub or CommonMark read: for those, the profiles of `/Markdown`.
 */
export const Markdown = defineProfile("markdown", [
  "block.plain",
  "block.para",
  "block.header",
  "block.codeBlock",
  "block.blockQuote",
  "block.orderedList",
  "block.bulletList",
  "block.horizontalRule",
  "block.table",
  "block.div",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
  "inline.emph",
  "inline.strong",
  "inline.strikeout",
  "inline.code",
  "inline.link",
  "inline.image",
  "inline.quoted",
  "attr.id",
  "attr.classes",
]);

/** HTML/OOXML/ODF prose: the full prose vocabulary with rich attributes. */
export const Html = defineProfile("html", [
  ...ALL_BLOCK_FEATURES,
  ...ALL_INLINE_FEATURES,
  ...ALL_DOC_FEATURES,
  ...ALL_ATTR_FEATURES,
]);

// ---- presentations --------------------------------------------------------

/** Presentations (PPTX/Keynote): slides, shapes, notes, with prose inside. */
export const Presentation = defineProfile("presentation", [
  ...ALL_DECK_FEATURES,
  ...ALL_BLOCK_FEATURES,
  ...ALL_INLINE_FEATURES,
  ...ALL_DOC_FEATURES,
  ...ALL_ATTR_FEATURES,
]);

// ---- everything -----------------------------------------------------------

/** The maximal profile: every feature the schema can express. */
export const Full = defineProfile("full", ALL_FEATURES);
