/**
 * The text of a SmartArt diagram, from its data part: points, and connections
 * that make them a tree. Its look isn't read.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { type Block, blocksToText, BulletList, Plain } from "../../schema/index.ts";
import { type Diagnostic } from "../../profile/index.ts";
import { intAttr } from "./attributes.ts";
import type { OpcReader, Relationship } from "./opc.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "./xml.ts";

/** How deep a diagram's points may nest: people nest them a few levels, and anything deeper is malformed. */
const MAX_DEPTH = 64;

/** A diagram's text. */
interface DiagramText {
  readonly list: BulletList;
  /** Whether arrows between points have text, which the list has no place for. */
  readonly labelled: boolean;
}

/** A diagram as it is read. */
export interface Diagram {
  readonly list: BulletList;
  /** What is left out of it. */
  readonly missing: ReadonlyArray<string>;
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
    [...under].map(([id, points]) => [
      id,
      points.toSorted(([first], [second]) => first - second).map(([, path]) => path),
    ]),
  );
};

const hasText = (block: Block): boolean => blocksToText([block]).trim() !== "";

/**
 * The text of a `dgm:dataModel` as a bullet list, a point's own points nested
 * under it; none when it has no text. `read` reads a point's text.
 */
const textOfModel = (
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
      const list = Array.isReadonlyArrayEmpty(nested) ? [] : [new BulletList({ items: nested })];
      return [[lead, ...rest, ...list]];
    });
  };

  const items = points
    .filter((pt) => getAttr(pt, "type") === "doc")
    .flatMap((pt) => itemsUnder(getAttr(pt, "modelId") ?? "", 0));
  if (Array.isReadonlyArrayEmpty(items)) return Option.none();
  const labelled = points.some(
    (pt) =>
      ["parTrans", "sibTrans"].includes(getAttr(pt, "type") ?? "") &&
      Array.isReadonlyArrayNonEmpty(textOf(pt)),
  );
  return Option.some({ list: new BulletList({ items }), labelled });
};

/** A part's relationships, none when they can't be read. */
export const relsOf = (pkg: OpcReader, part: string): ReadonlyArray<Relationship> =>
  Result.getOrElse(
    Result.try(() => pkg.rels(part)),
    () => [],
  );

/** The diagram whose data is `part`, with the relationships `rels`; none when it has no text, or can't be read. */
export const readDiagram = (
  pkg: OpcReader,
  part: string,
  rels: ReadonlyArray<Relationship>,
  read: (text: XmlElement) => ReadonlyArray<Block>,
): Option.Option<Diagram> =>
  Result.getOrElse(
    Result.try(() =>
      Option.map(
        Option.flatMap(pkg.xml(part), (model) => textOfModel(model, read)),
        ({ list, labelled }): Diagram => ({
          list,
          missing: [
            ...(rels.some(({ type }) => type.endsWith("/image")) ? ["diagrams' pictures"] : []),
            ...(labelled ? ["text on diagrams' arrows"] : []),
          ],
        }),
      ),
    ),
    () => Option.none(),
  );

/** The report of `count` diagrams read as lists. */
export const diagramsRead = (format: string, count: number): ReadonlyArray<Diagnostic> =>
  count === 0
    ? []
    : [
        {
          format,
          stage: "read",
          code: `${format}.diagramText`,
          severity: "converted",
          path: [],
          detail: `${count} diagram(s) read as a list of their text`,
        },
      ];
