/** The Pandoc profile: every prose feature, with ids, classes and key/value attributes. */

import { ALL_BLOCK_FEATURES, ALL_INLINE_FEATURES } from "../schema/index.ts";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";

/** The features the Pandoc profile allows, as a list. */
export const pandocFeatures = [
  ...ALL_BLOCK_FEATURES,
  ...ALL_INLINE_FEATURES,
  "attr.id",
  "attr.classes",
  "attr.keyValue",
] as const;

/**
 * The Pandoc profile: what Pandoc's document model holds. It has no
 * worksheets, slides, comments or styling, and no media bag in its JSON form,
 * so `narrow` drops a document's embedded resources (their `resource:` URLs stay).
 */
export const Pandoc = defineProfile("pandoc-json", pandocFeatures);

/** The features the Pandoc profile allows, as a type: the phantom of its documents. */
export type PandocFeature = FeaturesOf<typeof Pandoc>;
