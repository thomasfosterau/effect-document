/**
 * The text of a SmartArt diagram, from its data part: points, and connections
 * that make them a tree. Its look isn't read.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { type Block, blocksToText, BulletList, Plain } from "../../index.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/index.ts";
import { intAttr } from "./attributes.ts";

/** How deep a diagram's points may nest: people nest them a few levels, and anything deeper is malformed. */
const MAX_DEPTH = 64;

/** A diagram's text. */
export interface DiagramText {
  readonly list: BulletList;
  /** Whether arrows between points have text, which the list has no place for. */
  readonly labelled: boolean;
}

const childrenOf = (el: XmlElement, list: string, item: string): ReadonlyArray<XmlElement> => {
  const found = findChild(el, list);
  return found === undefined ? [] : findChildren(found, item);
};

/** The points under each, in order, by their ids. */
const pointsUnder = (model: XmlElement): ReadonlyMap<string, ReadonlyArray<string>> => {
  const under = new Map<string, Array<readonly [order: number, id: string]>>();
  for (const cxn of childrenOf(model, "cxnLst", "cxn")) {
    // the others lead to the points that draw the diagram
    if ((getAttr(cxn, "type") ?? "parOf") !== "parOf") continue;
    const parent = getAttr(cxn, "srcId") ?? "";
    const order = Option.getOrElse(intAttr("srcOrd", cxn), () => 0);
    const child = [order, getAttr(cxn, "destId") ?? ""] as const;
    const siblings = under.get(parent);
    if (siblings === undefined) under.set(parent, [child]);
    else siblings.push(child);
  }
  return new Map(
    [...under].map(([id, points]) => [id, points.toSorted(([a], [b]) => a - b).map(([, p]) => p)]),
  );
};

const hasText = (block: Block): boolean => blocksToText([block]).trim() !== "";

/**
 * The text of a `dgm:dataModel` as a bullet list, a point's own points nested
 * under it; none when it has no text. `read` reads a point's text.
 */
export const readDiagram = (
  model: XmlElement,
  read: (text: XmlElement) => ReadonlyArray<Block>,
): Option.Option<DiagramText> => {
  const points = childrenOf(model, "ptLst", "pt");
  const byId = new Map(points.map((pt) => [getAttr(pt, "modelId") ?? "", pt]));
  const under = pointsUnder(model);
  const met = new Set<string>();

  const textOf = (pt?: XmlElement): ReadonlyArray<Block> => {
    const text = pt === undefined ? undefined : findChild(pt, "t");
    return text === undefined ? [] : read(text).filter(hasText);
  };
  const itemsUnder = (id: string, depth: number): ReadonlyArray<ReadonlyArray<Block>> => {
    if (depth > MAX_DEPTH) return [];
    return (under.get(id) ?? []).flatMap((child) => {
      if (met.has(child)) return [];
      met.add(child);
      const [first, ...rest] = textOf(byId.get(child));
      const nested = itemsUnder(child, depth + 1);
      // what is under a point without text takes its place
      if (first === undefined) return nested;
      const lead = Predicate.isTagged(first, "Para")
        ? new Plain({ content: first.content })
        : first;
      const list = Arr.isReadonlyArrayEmpty(nested) ? [] : [new BulletList({ items: nested })];
      return [[lead, ...rest, ...list]];
    });
  };

  const items = points
    .filter((pt) => getAttr(pt, "type") === "doc")
    .flatMap((pt) => itemsUnder(getAttr(pt, "modelId") ?? "", 0));
  if (Arr.isReadonlyArrayEmpty(items)) return Option.none();
  const labelled = points.some(
    (pt) =>
      ["parTrans", "sibTrans"].includes(getAttr(pt, "type") ?? "") &&
      Arr.isReadonlyArrayNonEmpty(textOf(pt)),
  );
  return Option.some({ list: new BulletList({ items }), labelled });
};
