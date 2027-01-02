/**
 * A Keynote show's slide order: `KN.DocumentArchive.show` →
 * `KN.ShowArchive.slideTree` → its slide nodes, each node's slide and then the
 * slides nested under it, depth first. Component ids are not show order, so
 * the reader sorts slide components by this instead.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import { SlideSize } from "../schema/index.ts";
import type { IworkObject } from "./archive.ts";
import { decodeComponent, type IworkBundle } from "./bundle.ts";
import type { IworkError } from "./errors.ts";
import { type Field, getBytes, getFloat, parseMessage } from "./protobuf.ts";
import {
  DOCUMENT_COMPONENT,
  DOCUMENT_SHOW_FIELD,
  KN_DOCUMENT_ARCHIVE,
  KN_SHOW_ARCHIVE,
  KN_SLIDE_NODE_ARCHIVE,
  SHOW_SIZE_FIELD,
  SHOW_SLIDE_TREE_FIELD,
  SIZE_HEIGHT_FIELD,
  SIZE_WIDTH_FIELD,
  SLIDE_NODE_CHILDREN_FIELD,
  SLIDE_NODE_SKIPPED_FIELD,
  SLIDE_NODE_SLIDE_FIELD,
  SLIDE_TREE_ROOT_NODE_FIELD,
  SLIDE_TREE_SLIDES_FIELD,
} from "./registry.ts";
import { varintOr0 } from "./varint.ts";
import { makeObjectResolver, type ObjectResolver, referenceAt, referencesAt } from "./resolver.ts";

/** How deep slide nodes may nest: Keynote nests slides a few levels; anything deeper is a malformed tree. */
const MAX_SLIDE_DEPTH = 64;

/** The fields of an object's message of `type`, if it has one. */
const messageOf = (obj: IworkObject, type: number): Option.Option<ReadonlyArray<Field>> =>
  Option.map(
    Array.findFirst(obj.messages, (message) => message.type === type),
    (iworkMessage) => parseMessage(iworkMessage.payload),
  );

/** The fields of the object `id`'s message of `type`; `None` when it is absent or of another type. */
const resolved = (
  resolver: ObjectResolver,
  id: bigint,
  type: number,
): Result.Result<Option.Option<ReadonlyArray<Field>>, IworkError> =>
  Result.map(resolver.resolve(id), (obj) =>
    Option.flatMap(obj, (iworkObject) => messageOf(iworkObject, type)),
  );

/** What a walk of the slide nodes has met: its nodes, which guards against a cycle, and the slides the show skips. */
interface Walk {
  readonly seen: Set<bigint>;
  readonly hidden: Set<bigint>;
}

/** The slide ids under the slide nodes `nodes`, in show order. */
const slidesUnder = (
  resolver: ObjectResolver,
  nodes: ReadonlyArray<bigint>,
  walk: Walk,
  depth: number,
): Result.Result<ReadonlyArray<bigint>, IworkError> => {
  if (depth > MAX_SLIDE_DEPTH) return Result.succeed([]);
  return Result.map(
    Result.all(
      nodes.map((id) => {
        if (walk.seen.has(id)) return Result.succeed<ReadonlyArray<bigint>>([]);
        walk.seen.add(id);
        return Result.flatMap(resolved(resolver, id, KN_SLIDE_NODE_ARCHIVE), (node) =>
          Option.match(node, {
            onNone: () => Result.succeed<ReadonlyArray<bigint>>([]),
            onSome: (fields) =>
              Result.map(
                slidesUnder(
                  resolver,
                  referencesAt(fields, SLIDE_NODE_CHILDREN_FIELD),
                  walk,
                  depth + 1,
                ),
                (children) => {
                  const slide = Option.toArray(referenceAt(fields, SLIDE_NODE_SLIDE_FIELD));
                  if (varintOr0(fields, SLIDE_NODE_SKIPPED_FIELD) !== 0)
                    slide.forEach((skipped) => walk.hidden.add(skipped));
                  return [...slide, ...children];
                },
              ),
          }),
        );
      }),
    ),
    Array.flatten,
  );
};

/** The top-level slide nodes of a show: `slideTree.slides`, or the deprecated root node's children. */
const topNodes = (
  resolver: ObjectResolver,
  show: ReadonlyArray<Field>,
): Result.Result<ReadonlyArray<bigint>, IworkError> => {
  const tree = getBytes(show, SHOW_SLIDE_TREE_FIELD);
  if (Option.isNone(tree)) return Result.succeed([]);
  const fields = parseMessage(tree.value);
  const slides = referencesAt(fields, SLIDE_TREE_SLIDES_FIELD);
  if (Array.isReadonlyArrayNonEmpty(slides)) return Result.succeed(slides);
  return Option.match(referenceAt(fields, SLIDE_TREE_ROOT_NODE_FIELD), {
    onNone: () => Result.succeed([]),
    onSome: (root) =>
      Result.map(resolved(resolver, root, KN_SLIDE_NODE_ARCHIVE), (node) =>
        Option.match(node, {
          onNone: () => [],
          onSome: (normals) => referencesAt(normals, SLIDE_NODE_CHILDREN_FIELD),
        }),
      ),
  });
};

/** A Keynote show. */
export interface Show {
  /** The ids of its slides, in order. */
  readonly slides: ReadonlyArray<bigint>;
  /** The ids of those it skips. */
  readonly hidden: ReadonlySet<bigint>;
  /** The size of a slide. */
  readonly size: Option.Option<SlideSize>;
}

/** A show that can't be found, or says nothing. */
export const NO_SHOW: Show = { slides: [], hidden: new Set(), size: Option.none() };

/** The numbers of the message in a message's field `field`: a `TSP.Point`, or a `TSP.Size`. */
export const pairAt = (
  fields: ReadonlyArray<Field>,
  field: number,
  [first, second]: readonly [first: number, second: number],
): Option.Option<readonly [first: number, second: number]> =>
  Option.flatMap(getBytes(fields, field), (payload) => {
    const pair = parseMessage(payload);
    return Option.all([getFloat(pair, first), getFloat(pair, second)]);
  });

/** The width and height of the `TSP.Size` in a message's field `field`, unless either is zero. */
export const sizeAt = (fields: ReadonlyArray<Field>, field: number) =>
  Option.filter(pairAt(fields, field, [SIZE_WIDTH_FIELD, SIZE_HEIGHT_FIELD]), (sides) =>
    sides.every((side) => side > 0),
  );

/**
 * The show of a Keynote bundle, with no slides when the document root, its
 * show or its slide tree can't be found (an older or partial package), so the
 * reader falls back to component order. Fails only on a component that is
 * there but malformed.
 */
export const readShow = (bundle: IworkBundle): Result.Result<Show, IworkError> =>
  Result.flatMap(decodeComponent(bundle, DOCUMENT_COMPONENT), (objects) => {
    const root = Array.findFirst(objects, (iworkObject) =>
      iworkObject.messages.some((message) => message.type === KN_DOCUMENT_ARCHIVE),
    );
    const showId = Option.flatMap(root, (iworkObject) =>
      Option.flatMap(messageOf(iworkObject, KN_DOCUMENT_ARCHIVE), (fields) =>
        referenceAt(fields, DOCUMENT_SHOW_FIELD),
      ),
    );
    if (Option.isNone(showId)) return Result.succeed(NO_SHOW);
    return Result.flatMap(makeObjectResolver(bundle), (resolver) =>
      Result.flatMap(resolved(resolver, showId.value, KN_SHOW_ARCHIVE), (show) =>
        Option.match(show, {
          onNone: () => Result.succeed(NO_SHOW),
          onSome: (fields) =>
            Result.flatMap(topNodes(resolver, fields), (nodes) => {
              const walk: Walk = { seen: new Set(), hidden: new Set() };
              return Result.map(slidesUnder(resolver, nodes, walk, 0), (slides) => ({
                slides,
                hidden: walk.hidden,
                // Keynote measures in points
                size: Option.map(
                  sizeAt(fields, SHOW_SIZE_FIELD),
                  ([width, height]) => new SlideSize({ width, height }),
                ),
              }));
            }),
        }),
      ),
    );
  });

/** The slide id a slide component is named after: `Index/Slide-8060.iwa` and `Slide-8060-2.iwa` are slide 8060's. */
const SLIDE_ID = /\/Slide-(\d+)(?:-\d+)?\.iwa$/;

/** The slide a component is named after. */
export const slideIdOf = (path: string): Option.Option<bigint> =>
  Option.map(Option.fromUndefinedOr(SLIDE_ID.exec(path)?.[1]), BigInt);

/**
 * Slide component paths in show order: each by the position of the
 * slide it is named after (a component's identifier is its root object's, the
 * slide), components of the same slide and those of slides the show doesn't
 * list keeping their given order, the unlisted after the listed.
 */
export const inShowOrder = (
  paths: ReadonlyArray<string>,
  order: ReadonlyArray<bigint>,
): ReadonlyArray<string> => {
  const rank = (path: string): number => {
    const at = Option.match(slideIdOf(path), {
      onNone: () => -1,
      onSome: (id) => order.indexOf(id),
    });
    return at === -1 ? order.length : at;
  };
  // a stable sort keeps the natural order within each rank
  return Array.sort(paths, Order.mapInput(Order.Number, rank));
};
