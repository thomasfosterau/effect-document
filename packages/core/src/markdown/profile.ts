/**
 * The profiles of the two Markdown dialects: `Gfm`, what GitHub renders, and
 * `CommonMark`. Markdown has no ids, classes, underline or citations, and a
 * table's cell holds only text.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";
import type { Feature } from "../schema/index.ts";

/** The features the CommonMark profile allows, as a list. */
export const commonmarkFeatures = [
  "block.plain",
  "block.para",
  "block.header",
  "block.codeBlock",
  "block.rawBlock",
  "block.blockQuote",
  "block.orderedList",
  "block.bulletList",
  "block.horizontalRule",
  "inline.str",
  "inline.space",
  "inline.softBreak",
  "inline.lineBreak",
  "inline.emph",
  "inline.strong",
  "inline.code",
  "inline.rawInline",
  "inline.link",
  "inline.image",
] as const;

/** The features the GitHub Markdown profile allows, as a list. */
export const gfmFeatures = Array.appendAll(commonmarkFeatures, [
  "block.table",
  "inline.strikeout",
  "inline.math",
  "inline.note",
] as const);

const htmlOnly = <Raw extends "block.rawBlock" | "inline.rawInline">(feature: Raw) => ({
  feature,
  field: "format",
  oneOf: ["html"],
  reason: "Markdown holds raw HTML, and no other raw format",
});

/** What text may hold of raw text: HTML. */
export const rawInlineHtml = htmlOnly("inline.rawInline");

const rawHtml = [htmlOnly("block.rawBlock"), rawInlineHtml];

const linkInLink = {
  feature: "inline.link",
  within: "inline.link",
  reason: "a Markdown link can't hold another",
} as const;

/** The blocks a table's cell can't hold: all but text. */
const notInTable = (
  [
    "block.header",
    "block.codeBlock",
    "block.rawBlock",
    "block.blockQuote",
    "block.orderedList",
    "block.bulletList",
    "block.horizontalRule",
    "block.table",
  ] satisfies ReadonlyArray<Feature>
).map((feature) => ({
  feature,
  within: "block.table" as const,
  reason: "a cell of a Markdown table holds only text",
}));

/** What GitHub's Markdown can't have within what. */
export const gfmNotWithin = Array.append(notInTable, linkInLink);

/** The profile of CommonMark without extensions: no tables, strikeout, maths or footnotes. */
export const CommonMark = defineProfile("commonmark", commonmarkFeatures, {
  notWithin: Option.some([linkInLink]),
  fieldValues: Option.some(rawHtml),
});

/** The profile of Markdown as GitHub renders it: CommonMark with tables, strikeout, maths and footnotes. */
export const Gfm = defineProfile("markdown", gfmFeatures, {
  notWithin: Option.some(gfmNotWithin),
  fieldValues: Option.some(rawHtml),
});

/** The features the CommonMark profile allows, as a type: the phantom of its documents. */
export type CommonMarkFeature = FeaturesOf<typeof CommonMark>;

/** The features the GitHub Markdown profile allows, as a type: the phantom of its documents. */
export type GfmFeature = FeaturesOf<typeof Gfm>;
