/**
 * The structure tree of a tagged PDF: the elements a generator
 * recorded (headings, paragraphs, lists, code, quotes, …) and the marked
 * content on each page that each one owns.
 *
 * Custom structure types are mapped to standard ones through the `/RoleMap`.
 * The walk is bounded (depth and element count) and guards against reference
 * cycles; a tree it can't read is treated as absent, so the reader falls back
 * to inferring structure from the layout.
 */

import * as Option from "effect/Option";
import * as Arr from "effect/Array";
import * as MutableHashSet from "effect/MutableHashSet";
import * as Predicate from "effect/Predicate";
import type { PdfFile } from "../cos/file.ts";
import {
  type PdfDict,
  type PdfObject,
  type PdfRef,
  isArray,
  isDict,
  isRef,
} from "../cos/objects.ts";

/** Marked content on a page: what a structure element owns of the page's glyphs. */
export interface MarkedContent {
  readonly _tag: "Content";
  /** The page's index in the document. */
  readonly page: number;
  readonly mcid: number;
}

/** A structure element: its standard type and its kids, in reading order. */
export interface StructElement {
  readonly _tag: "Element";
  /** The standard structure type (`P`, `H2`, `L`, …), after the role map. */
  readonly type: string;
  /** The type as the file names it, before the role map (a custom `Heading 1`, say). */
  readonly ownType: string;
  readonly kids: ReadonlyArray<StructElement | MarkedContent>;
  /** The list attribute `/ListNumbering` (`Decimal`, `Disc`, …), for an `L`. */
  readonly listNumbering: Option.Option<string>;
  /** The layout attribute `/Placement` (`Block`, `Inline`, …). */
  readonly placement: Option.Option<string>;
}

/** How deep the tree may nest before it is treated as unreadable. */
const MAX_DEPTH = 256;
/** How many elements the tree may have before it is treated as unreadable. */
const MAX_ELEMENTS = 1_000_000;

/** An attribute's value, from an element's `/A` (a dictionary, or an array of them and revision numbers). */
const attribute = (file: PdfFile, elem: PdfDict, key: string): Option.Option<string> => {
  const a = file.resolve(elem.entries.get("A"));
  const dicts = isArray(a) ? a.items.map((x) => file.resolve(x)) : [a];
  return Arr.head(dicts.flatMap((d) => (isDict(d) ? Option.toArray(file.lookupName(d, key)) : [])));
};

/**
 * The document's structure tree; none when it has none, or one that is too
 * deep, too large or not a tree. `pages` are the pages' object
 * references, in document order, to place each element's content.
 */
export const readStructure = (
  file: PdfFile,
  pages: ReadonlyArray<Option.Option<PdfRef>>,
): Option.Option<StructElement> => {
  const found = file.lookupDict(file.catalog, "StructTreeRoot");
  if (Option.isNone(found)) return Option.none();
  const root = found.value;
  const roleMap = file.lookupDict(root, "RoleMap");
  /** A type through the role map (a few steps, to a standard type or a dead end). */
  const role = (type: string): string =>
    // at most 8 steps, so a cycle in the map ends
    Arr.reduce(Arr.range(1, 8), type, (t) =>
      Option.getOrElse(
        Option.flatMap(roleMap, (map) => file.lookupName(map, t)),
        () => t,
      ),
    );
  const pageOf = (ref: PdfObject | undefined): Option.Option<number> =>
    isRef(ref)
      ? Arr.findFirstIndex(
          pages,
          Option.exists((p) => p.num === ref.num && p.gen === ref.gen),
        )
      : Option.none();

  const seen = MutableHashSet.empty<string>();
  let elements = 0;
  let broken = false;

  /** Whether `kid` is met for the first time; a reference met again is a cycle, which breaks the tree. */
  const firstVisit = (kid: PdfObject | undefined): boolean => {
    if (!isRef(kid)) return true;
    const key = `${kid.num} ${kid.gen}`;
    if (MutableHashSet.has(seen, key)) {
      broken = true;
      return false;
    }
    MutableHashSet.add(seen, key);
    return true;
  };

  /** A marked-content reference's content (none for content in a Form XObject's stream, `/Stm`). */
  const markedRef = (d: PdfDict, ownPage: Option.Option<number>): MarkedContent[] => {
    const mcid = file.lookupNumber(d, "MCID");
    const p = Option.orElse(pageOf(d.entries.get("Pg")), () => ownPage);
    return Option.isNone(mcid) || Option.isNone(p) || d.entries.has("Stm")
      ? []
      : [{ _tag: "Content", page: p.value, mcid: mcid.value }];
  };

  /** One kid of an element on `ownPage`: content, a marked-content reference, or an element. */
  const kidOf = (
    kid: PdfObject | undefined,
    ownPage: Option.Option<number>,
    depth: number,
  ): Array<StructElement | MarkedContent> => {
    if (Predicate.isNumber(kid))
      return Option.isNone(ownPage) ? [] : [{ _tag: "Content", page: ownPage.value, mcid: kid }];
    if (!firstVisit(kid)) return [];
    const d = file.resolve(kid);
    if (!isDict(d)) return [];
    const type = file.lookupName(d, "Type");
    if (Option.contains(type, "MCR")) return markedRef(d, ownPage);
    // an annotation (OBJR) adds nothing: links are placed by their rectangles
    if (Option.contains(type, "OBJR") || Option.isNone(file.lookupName(d, "S"))) return [];
    return Option.toArray(element(d, ownPage, depth + 1));
  };

  const element = (
    elem: PdfDict,
    page: Option.Option<number>,
    depth: number,
  ): Option.Option<StructElement> => {
    elements += 1;
    if (depth > MAX_DEPTH || elements > MAX_ELEMENTS) {
      broken = true;
      return Option.none();
    }
    const ownPage = Option.orElse(pageOf(elem.entries.get("Pg")), () => page);
    const k = file.resolve(elem.entries.get("K"));
    const raw = isArray(k) ? k.items : k === null ? [] : [elem.entries.get("K")];
    const kids = raw.flatMap((kid) => (broken ? [] : kidOf(kid, ownPage, depth)));
    const ownType = Option.getOrElse(file.lookupName(elem, "S"), () => "");
    return Option.some({
      _tag: "Element",
      type: role(ownType),
      ownType,
      kids,
      listNumbering: attribute(file, elem, "ListNumbering"),
      placement: attribute(file, elem, "Placement"),
    });
  };

  // the root's kids are the top-level elements; wrap them in one `Document`
  const k = file.resolve(root.entries.get("K"));
  const tops = (isArray(k) ? k.items : k === null ? [] : [root.entries.get("K")]).flatMap((kid) => {
    const d = file.resolve(kid);
    if (!isDict(d) || Option.isNone(file.lookupName(d, "S"))) return [];
    return Option.toArray(element(d, Option.none(), 1));
  });
  if (broken) return Option.none();
  return Option.some({
    _tag: "Element",
    type: "Document",
    ownType: "Document",
    kids: tops,
    listNumbering: Option.none(),
    placement: Option.none(),
  });
};
