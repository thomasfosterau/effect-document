/** The HTML profile: prose with ids, classes and other attributes, its pictures in the file. */

import { ALL_BLOCK_FEATURES, ALL_INLINE_FEATURES } from "../schema/index.ts";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";

/** An inline feature, but a citation. */
type HtmlInlineFeature = Exclude<(typeof ALL_INLINE_FEATURES)[number], "inline.cite">;

const isHtmlInline = (
  feature: (typeof ALL_INLINE_FEATURES)[number],
): feature is HtmlInlineFeature => feature !== "inline.cite";

/** The features the HTML profile allows, as a list. */
export const htmlFeatures = [
  ...ALL_BLOCK_FEATURES,
  ...ALL_INLINE_FEATURES.filter(isHtmlInline),
  "attr.id",
  "attr.classes",
  "attr.keyValue",
  "doc.resources",
] as const;

/**
 * The HTML profile: every prose feature but citations, which HTML has no
 * element for, and attributes but structured styles.
 */
export const Html = defineProfile("html", htmlFeatures);

/** The features the HTML profile allows, as a type: the phantom of its documents. */
export type HtmlFeature = FeaturesOf<typeof Html>;
