/** The profile of a notebook: Markdown, in cells. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";
import type { Feature } from "../schema/index.ts";
import { gfmFeatures, gfmNotWithin, rawInlineHtml } from "../markdown/profile.ts";

/** The features the Jupyter profile allows, as a list. */
export const jupyterFeatures = Array.appendAll(gfmFeatures, [
  "block.div",
  "attr.id",
  "attr.classes",
  "attr.keyValue",
  "doc.resources",
] as const);

/** What can't have a `Div` in it: a cell is not in anything, and has only Markdown in it. */
const cellOnly = (
  [
    "block.table",
    "block.blockQuote",
    "block.bulletList",
    "block.orderedList",
    "inline.note",
  ] satisfies ReadonlyArray<Feature>
).map((within) => ({
  feature: "block.div" as const,
  within,
  reason: "a Div is a cell of a notebook, and Markdown has no other",
}));

/**
 * The profile of a Jupyter notebook: what Markdown has, in a `Div` for each
 * cell, whose attributes are the cell's metadata, and its pictures in the
 * file. Markdown has no attributes of its own, so those of anything in a cell
 * are not kept.
 */
export const Jupyter = defineProfile("ipynb", jupyterFeatures, {
  notWithin: Option.some(Array.appendAll(gfmNotWithin, cellOnly)),
  fieldValues: Option.some([rawInlineHtml]),
});

/** What a Markdown cell holds: Markdown, and raw text that is shown as it is. */
export const CellMarkdown = defineProfile("ipynb-markdown", gfmFeatures, {
  notWithin: Option.some(gfmNotWithin),
  fieldValues: Option.some([
    rawInlineHtml,
    {
      feature: "block.rawBlock",
      field: "format",
      oneOf: ["html", "latex", "tex", "markdown"],
      reason: "a Markdown cell holds raw HTML, LaTeX and Markdown, and no other raw format",
    },
  ]),
});

/** The features the Jupyter profile allows, as a type: the phantom of its documents. */
export type JupyterFeature = FeaturesOf<typeof Jupyter>;
