/**
 * The profile algebra: profiles built from profiles, typed at the type
 * level and at runtime alike, so a format's profile can be spelled as "the
 * built-in one, without notes" instead of a hand-copied list that drifts.
 * Structural rules combine as the operation implies: a union keeps only the
 * rules both sides share (a document either side allows is allowed), an
 * intersection keeps every rule of either, and removing features drops the
 * rules about them.
 */

import * as Option from "effect/Option";
import * as Array from "effect/Array";
import { optionOf } from "../io/settings.ts";
import type { Document } from "../schema/document.ts";
import { type Feature, type WithIdFeatures, withIdFeatures } from "../schema/feature.ts";
import { collectFeatures } from "./collect.ts";
import { defineProfile, type NotWithin, type Profile, type ProfileOptions } from "./profile.ts";
import type { FieldValues, OnlyWithin, Whole } from "./rules.ts";

/** Whether `A` is a sub-profile of `B` at the type level: every feature `A` allows, `B` allows too. Structural rules aren't seen here; {@link isSubProfile} checks them. */
export type IsSubProfile<A extends Profile<Feature>, B extends Profile<Feature>> = [
  A extends Profile<infer FA> ? FA : never,
] extends [B extends Profile<infer FB> ? FB : never]
  ? true
  : false;

/** A rule's identity: what it restricts, without its reason. */
const notWithinKey = (notWithin: NotWithin): string =>
  `${notWithin.feature}\u0000${notWithin.within}`;
const onlyWithinKey = (onlyWithin: OnlyWithin): string =>
  `${onlyWithin.feature}\u0000${onlyWithin.within}\u0000${Option.match(optionOf(onlyWithin.where), {
    onNone: () => "\u0000",
    onSome: ({ field, oneOf }) => `${field}\u0000${oneOf.join("\u0001")}`,
  })}`;
const fieldValuesKey = (fieldValues: FieldValues): string =>
  `${fieldValues.feature}\u0000${fieldValues.field}\u0000${fieldValues.oneOf.join("\u0001")}`;
const wholeKey = (whole: Whole): string => `${whole.feature}\u0000${whole.within}`;

/** The rules of `rules` whose identity `others` also holds. */
const shared = <R>(
  rules: ReadonlyArray<R>,
  others: ReadonlyArray<R>,
  key: (r: R) => string,
): ReadonlyArray<R> => {
  const keys = others.map(key);
  return rules.filter((rule) => keys.includes(key(rule)));
};

/** Every rule of `a` and `b`, each identity once (`a`'s reason kept). */
const merged = <R>(
  left: ReadonlyArray<R>,
  right: ReadonlyArray<R>,
  key: (r: R) => string,
): ReadonlyArray<R> =>
  Array.dedupeWith([...left, ...right], (item, other) => key(item) === key(other));

/** The rules of a profile, as `defineProfile` options. */
const rulesOf = (profile: Profile<Feature>): ProfileOptions => ({
  notWithin: Option.some(profile.notWithin),
  onlyWithin: Option.some(profile.onlyWithin),
  fieldValues: Option.some(profile.fieldValues),
  whole: Option.some(profile.whole),
});

/** A profile's features, as a list typed by its phantom: `has` is the check that makes each one an `F`. */
const listOf = <F extends Feature>(profile: Profile<F>): ReadonlyArray<F> =>
  [...profile.features].filter((feature): feature is F => profile.features.has(feature));

/**
 * A profile allowing what either `firstProfile` or `secondProfile` allows: the union of their
 * features, keeping only the structural rules both have, since a document
 * either side accepts must be accepted.
 */
export const unionProfiles = <A extends Feature, B extends Feature>(
  id: string,
  firstProfile: Profile<A>,
  secondProfile: Profile<B>,
): Profile<WithIdFeatures<A | B>> =>
  defineProfile(id, Array.dedupe([...listOf(firstProfile), ...listOf(secondProfile)]), {
    notWithin: Option.some(shared(firstProfile.notWithin, secondProfile.notWithin, notWithinKey)),
    onlyWithin: Option.some(
      shared(firstProfile.onlyWithin, secondProfile.onlyWithin, onlyWithinKey),
    ),
    fieldValues: Option.some(
      shared(firstProfile.fieldValues, secondProfile.fieldValues, fieldValuesKey),
    ),
    whole: Option.some(shared(firstProfile.whole, secondProfile.whole, wholeKey)),
  });

/**
 * A profile allowing only what both `firstProfile` and `secondProfile` allow: the features
 * they share, under every structural rule of either.
 */
export const intersectProfiles = <A extends Feature, B extends Feature>(
  id: string,
  firstProfile: Profile<A>,
  secondProfile: Profile<B>,
): Profile<WithIdFeatures<Extract<A, B>>> =>
  defineProfile(
    id,
    listOf(firstProfile).filter((value): value is Extract<A, B> =>
      secondProfile.features.has(value),
    ),
    {
      notWithin: Option.some(merged(firstProfile.notWithin, secondProfile.notWithin, notWithinKey)),
      onlyWithin: Option.some(
        merged(firstProfile.onlyWithin, secondProfile.onlyWithin, onlyWithinKey),
      ),
      fieldValues: Option.some(
        merged(firstProfile.fieldValues, secondProfile.fieldValues, fieldValuesKey),
      ),
      whole: Option.some(merged(firstProfile.whole, secondProfile.whole, wholeKey)),
    },
  );

/**
 * `profile` without `features`, and without the structural rules about
 * them. Removing `attr.id`, `attr.style` or `attr.keyValue` removes its per-node facets with it.
 *
 * ```ts
 * const NoNotes = withoutFeatures("docx-no-notes", Docx, ["inline.note"] as const);
 * ```
 */
export const withoutFeatures = <F extends Feature, const R extends ReadonlyArray<Feature>>(
  id: string,
  profile: Profile<F>,
  features: R,
): Profile<WithIdFeatures<Exclude<F, R[number]>>> => {
  const removed = withIdFeatures(features);
  const keeps = (result: { readonly feature: Feature; readonly within?: Feature }) =>
    !removed.includes(result.feature) &&
    (result.within === undefined || !removed.includes(result.within));
  return defineProfile(
    id,
    listOf(profile).filter((value): value is Exclude<F, R[number]> => !removed.includes(value)),
    {
      notWithin: Option.some(profile.notWithin.filter(keeps)),
      onlyWithin: Option.some(profile.onlyWithin.filter(keeps)),
      fieldValues: Option.some(profile.fieldValues.filter(keeps)),
      whole: Option.some(profile.whole.filter(keeps)),
    },
  );
};

/**
 * `profile` with `features` added, keeping its structural rules. Adding
 * `attr.id` adds every per-node id facet, as `defineProfile` does.
 *
 * ```ts
 * const WithNotes = extendProfile("rtf-notes", Rtf, ["inline.note"] as const);
 * ```
 */
export const extendProfile = <F extends Feature, const A extends ReadonlyArray<Feature>>(
  id: string,
  profile: Profile<F>,
  features: A,
): Profile<WithIdFeatures<F | A[number]>> =>
  defineProfile(id, Array.dedupe([...listOf(profile), ...features]), rulesOf(profile));

/**
 * Whether every document `left` accepts, `right` accepts too: `left`'s features
 * are all `right`'s, and each of `right`'s structural rules about a feature `left`
 * allows is one of `left`'s (otherwise `left` would accept a document `right`'s rule
 * refuses). {@link IsSubProfile} is the type-level counterpart, without the
 * rules.
 */
export const isSubProfile = (left: Profile<Feature>, right: Profile<Feature>): boolean => {
  if (!listOf(left).every((feature) => right.features.has(feature))) return false;
  const applies = (result: { readonly feature: Feature }) => left.features.has(result.feature);
  const covered = <R extends { readonly feature: Feature }>(
    theirs: ReadonlyArray<R>,
    ours: ReadonlyArray<R>,
    key: (r: R) => string,
  ) => theirs.filter(applies).every((their) => ours.some((our) => key(our) === key(their)));
  return (
    covered(right.notWithin, left.notWithin, notWithinKey) &&
    covered(right.onlyWithin, left.onlyWithin, onlyWithinKey) &&
    covered(right.fieldValues, left.fieldValues, fieldValuesKey) &&
    covered(right.whole, left.whole, wholeKey)
  );
};

/**
 * The smallest profile `doc` conforms to: exactly the features it
 * uses, with no structural rules. Useful to ask which formats can hold a
 * document losslessly: those whose write profile it is a sub-profile of.
 */
export const profileOf = (doc: Document, id = "document"): Profile<Feature> =>
  defineProfile(id, [...collectFeatures(doc)]);
