/** The EPUB profile: what its pages hold, which are HTML. */

import { htmlFeatures } from "../html/profile.ts";
import { defineProfile, type FeaturesOf } from "../profile/index.ts";

/** The features the EPUB profile allows, as a list. */
export const epubFeatures = htmlFeatures;

/** The EPUB profile: what HTML has, as a book is pages of it. */
export const Epub = defineProfile("epub", epubFeatures);

/** The features the EPUB profile allows, as a type: the phantom of its documents. */
export type EpubFeature = FeaturesOf<typeof Epub>;
