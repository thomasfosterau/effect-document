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

import { annotationMcid } from "./annotations.ts";
import * as Option from "effect/Option";
import * as Array from "effect/Array";
import * as MutableHashSet from "effect/MutableHashSet";
import * as Predicate from "effect/Predicate";
import type { PdfFile } from "../cos/file.ts";
import {
  type PdfDict,
  type PdfObject,
  type PdfRef,
  dictOf,
  isArray,
  isDict,
  isRef,
  isString,
} from "../cos/objects.ts";
import { decodeTextString } from "./encodings.ts";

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
  /** The layout attribute `/BaselineShift`, where it is not 0: above the line, or below it. */
  readonly baselineShift: Option.Option<number>;
  /** The layout attribute `/TextDecorationType` (`Underline`, `LineThrough`, …). */
  readonly decoration: Option.Option<string>;
  /** The alternate text (`/Alt`) of a picture. */
  readonly alt: Option.Option<string>;
  /** What a table's cell (`TH`, `TD`) says of itself. */
  readonly cell: Option.Option<CellAttributes>;
}

/** A table cell's attributes: how many columns and rows it takes, and its alignment (`/TextAlign`). */
export interface CellAttributes {
  readonly colSpan: Option.Option<number>;
  readonly rowSpan: Option.Option<number>;
  readonly align: Option.Option<string>;
}

/** How deep the tree may nest before it is treated as unreadable. */
const MAX_DEPTH = 256;
/** How many elements the tree may have before it is treated as unreadable. */
const MAX_ELEMENTS = 1_000_000;

/** An attribute's value as `lookup` finds it in an element's `/A` (a dictionary, or an array of them and revision numbers). */
const attributeWith = <A>(
  file: PdfFile,
  elem: PdfDict,
  lookup: (dict: PdfDict) => Option.Option<A>,
): Option.Option<A> => {
  const resolveResult = file.resolve(elem.entries.get("A"));
  const dicts = isArray(resolveResult)
    ? resolveResult.items.map((item) => file.resolve(item))
    : [resolveResult];
  return Array.head(dicts.flatMap((dict) => (isDict(dict) ? Option.toArray(lookup(dict)) : [])));
};

const attribute = (file: PdfFile, elem: PdfDict, key: string): Option.Option<string> =>
  attributeWith(file, elem, (dict) => file.lookupName(dict, key));

const cellAttributes = (file: PdfFile, elem: PdfDict): CellAttributes => {
  const span = (key: string): Option.Option<number> =>
    Option.filter(
      attributeWith(file, elem, (dict) => file.lookupNumber(dict, key)),
      (cells) => Number.isInteger(cells) && cells > 1,
    );
  return {
    colSpan: span("ColSpan"),
    rowSpan: span("RowSpan"),
    align: attribute(file, elem, "TextAlign"),
  };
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
    Array.reduce(Array.range(1, 8), type, (accumulated) =>
      Option.getOrElse(
        Option.flatMap(roleMap, (map) => file.lookupName(map, accumulated)),
        () => accumulated,
      ),
    );
  const pageOf = (ref?: PdfObject): Option.Option<number> =>
    isRef(ref)
      ? Array.findFirstIndex(
          pages,
          Option.exists((pdfRef) => pdfRef.num === ref.num && pdfRef.gen === ref.gen),
        )
      : Option.none();

  const seen = MutableHashSet.empty<string>();
  let elements = 0;
  let broken = false;

  /** Whether `kid` is met for the first time; a reference met again is a cycle, which breaks the tree. */
  const firstVisit = (kid?: PdfObject): boolean => {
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
  const markedRef = (pdfDict: PdfDict, ownPage: Option.Option<number>): MarkedContent[] => {
    const mcid = file.lookupNumber(pdfDict, "MCID");
    const option = Option.orElse(pageOf(pdfDict.entries.get("Pg")), () => ownPage);
    return Option.isNone(mcid) || Option.isNone(option) || pdfDict.entries.has("Stm")
      ? []
      : [{ _tag: "Content", page: option.value, mcid: mcid.value }];
  };

  /** The text an annotation shows; a link has none, and is placed by its rectangle. */
  const annotationRef = (pdfDict: PdfDict, ownPage: Option.Option<number>): MarkedContent[] => {
    const ref = pdfDict.entries.get("Obj");
    const annotation = dictOf(file.resolve(ref));
    const page = Option.orElse(pageOf(pdfDict.entries.get("Pg")), () =>
      Option.orElse(
        Option.flatMap(annotation, ({ entries }) => pageOf(entries.get("P"))),
        () => ownPage,
      ),
    );
    return !isRef(ref) ||
      Option.isNone(page) ||
      Option.exists(annotation, (dict) => Option.contains(file.lookupName(dict, "Subtype"), "Link"))
      ? []
      : [{ _tag: "Content", page: page.value, mcid: annotationMcid(ref.num) }];
  };

  /** One kid of an element on `ownPage`: content, a marked-content reference, or an element. */
  const kidOf = (
    kid: PdfObject,
    ownPage: Option.Option<number>,
    depth: number,
  ): Array<StructElement | MarkedContent> => {
    if (Predicate.isNumber(kid))
      return Option.isNone(ownPage) ? [] : [{ _tag: "Content", page: ownPage.value, mcid: kid }];
    if (!firstVisit(kid)) return [];
    const data = file.resolve(kid);
    if (!isDict(data)) return [];
    const type = file.lookupName(data, "Type");
    if (Option.contains(type, "MCR")) return markedRef(data, ownPage);
    if (Option.contains(type, "OBJR")) return annotationRef(data, ownPage);
    if (Option.isNone(file.lookupName(data, "S"))) return [];
    return Option.toArray(element(data, ownPage, depth + 1));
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
    const key = file.resolve(elem.entries.get("K"));
    const raw = isArray(key) ? key.items : key === null ? [] : [elem.entries.get("K") ?? null];
    const kids = raw.flatMap((kid) => (broken ? [] : kidOf(kid, ownPage, depth)));
    const ownType = Option.getOrElse(file.lookupName(elem, "S"), () => "");
    const type = role(ownType);
    return Option.some({
      _tag: "Element",
      type,
      ownType,
      kids,
      listNumbering: attribute(file, elem, "ListNumbering"),
      placement: attribute(file, elem, "Placement"),
      decoration: attribute(file, elem, "TextDecorationType"),
      baselineShift: Option.filter(
        attributeWith(file, elem, (dict) => file.lookupNumber(dict, "BaselineShift")),
        Predicate.isTruthy,
      ),
      alt: Option.map(Option.liftPredicate(file.lookup(elem, "Alt"), isString), ({ bytes }) =>
        decodeTextString(bytes)
          .replaceAll(/\p{Cc}+/gu, " ")
          .trim(),
      ),
      cell:
        type === "TH" || type === "TD" ? Option.some(cellAttributes(file, elem)) : Option.none(),
    });
  };

  // the root's kids are the top-level elements; wrap them in one `Document`
  const resolveResult = file.resolve(root.entries.get("K"));
  const tops = (
    isArray(resolveResult)
      ? resolveResult.items
      : resolveResult === null
        ? []
        : [root.entries.get("K")]
  ).flatMap((kid) => {
    const data = file.resolve(kid);
    if (!isDict(data) || Option.isNone(file.lookupName(data, "S"))) return [];
    return Option.toArray(element(data, Option.none(), 1));
  });
  if (broken) return Option.none();
  return Option.some({
    _tag: "Element",
    type: "Document",
    ownType: "Document",
    kids: tops,
    listNumbering: Option.none(),
    placement: Option.none(),
    baselineShift: Option.none(),
    decoration: Option.none(),
    alt: Option.none(),
    cell: Option.none(),
  });
};
