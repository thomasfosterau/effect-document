/**
 * Links within a file, and to places in others: the destinations of link
 * annotations (ISO 32000-2 §12.3.2), which are a page and a place on it, given
 * there or by a name that the file lists.
 */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { PdfFile, PdfPage } from "../cos/file.ts";
import {
  dictOf,
  isArray,
  isDict,
  isName,
  isRef,
  isString,
  type PdfArray,
  type PdfDict,
  type PdfObject,
} from "../cos/objects.ts";
import { decodeTextString } from "./encodings.ts";
import { apply, pageMatrix } from "./matrix.ts";

/** A place that a link leads to, or that the file has a name for. */
export interface LinkTarget {
  /** Its name, or one made of its page and place. */
  readonly id: string;
  /** The page's index in the document. */
  readonly page: number;
  /** Its left and its top, in the same space as the page's glyphs. */
  readonly at: readonly [left: number, top: number];
}

/** A target that begins at a glyph. */
export interface Anchor {
  readonly id: string;
  /** Whether a link leads to it, and the file does not only have a name for it. */
  readonly isLinked: boolean;
}

/** What a link annotation opens. */
export interface OpenedLink {
  readonly url: string;
  readonly target: Option.Option<LinkTarget>;
}

/** How many names are read, and how many nodes of the tree they are in. */
const MAX_NAMES = 100_000;

/** Which of a destination's numbers are its left and its top; any other shows the page from its top left corner. */
const PLACES = new Map<string, readonly [left: number, top: number]>([
  ["XYZ", [2, 3]],
  ["FitR", [2, 5]],
  ["FitH", [-1, 2]],
  ["FitBH", [-1, 2]],
  ["FitV", [2, -1]],
  ["FitBV", [2, -1]],
]);

const textOf = (value: PdfObject): Option.Option<string> =>
  isString(value)
    ? Option.some(decodeTextString(value.bytes))
    : isName(value)
      ? Option.some(value.name)
      : Option.none();

/** What finds the targets of a file's links. */
export class LinkTargets {
  private readonly file: PdfFile;
  private pages: Option.Option<ReadonlyArray<PdfPage>> = Option.none();
  private readonly pageNumbers = new Map<string, number>();
  private names: Option.Option<ReadonlyMap<string, PdfObject>> = Option.none();

  constructor(file: PdfFile) {
    this.file = file;
  }

  /** What a link annotation opens; none for any other annotation or action. */
  linkOf(annotation: PdfDict): Option.Option<OpenedLink> {
    const { file } = this;
    if (!Option.contains(file.lookupName(annotation, "Subtype"), "Link")) return Option.none();
    const direct = this.within(annotation.entries.get("Dest") ?? null);
    if (Option.isSome(direct)) return direct;
    return Option.flatMap(file.lookupDict(annotation, "A"), (action) => {
      const destination = action.entries.get("D") ?? null;
      return Match.value(Option.getOrElse(file.lookupName(action, "S"), () => "")).pipe(
        Match.when("URI", () =>
          Option.map(textOf(file.lookup(action, "URI")), (url) => ({
            url,
            target: Option.none<LinkTarget>(),
          })),
        ),
        Match.when("GoTo", () => this.within(destination)),
        Match.when("GoToR", () =>
          this.elsewhere(file.lookup(action, "F"), file.resolve(destination)),
        ),
        Match.orElse(() => Option.none<OpenedLink>()),
      );
    });
  }

  /** The places that the file has names for. */
  named(): ReadonlyArray<LinkTarget> {
    return globalThis.Array.from(this.destinations.keys()).flatMap((name) =>
      Option.toArray(this.targetOf(name)),
    );
  }

  /** A link to a place in this file. */
  private within(destination: PdfObject): Option.Option<OpenedLink> {
    const value = this.file.resolve(destination);
    const target = Option.match(textOf(value), {
      onNone: () => (isArray(value) ? this.placeOf(value, Option.none()) : Option.none()),
      onSome: (name) => this.targetOf(name),
    });
    return Option.map(target, (found) => ({ url: `#${found.id}`, target: Option.some(found) }));
  }

  /** A link to another PDF, and to a page or a name in it. */
  private elsewhere(specification: PdfObject, destination: PdfObject): Option.Option<OpenedLink> {
    const { file } = this;
    const path = isDict(specification)
      ? Option.orElse(textOf(file.lookup(specification, "UF")), () =>
          textOf(file.lookup(specification, "F")),
        )
      : textOf(specification);
    const page = isArray(destination) ? file.resolve(destination.items[0]) : null;
    const fragment = Option.match(textOf(destination), {
      onNone: () => (Predicate.isNumber(page) ? `#page=${page + 1}` : ""),
      onSome: (name) => `#${name}`,
    });
    return Option.map(path, (name) => ({ url: `${name}${fragment}`, target: Option.none() }));
  }

  private targetOf(name: string): Option.Option<LinkTarget> {
    const value = this.file.resolve(this.destinations.get(name) ?? null);
    const destination = isDict(value) ? this.file.lookup(value, "D") : value;
    return isArray(destination)
      ? this.placeOf(destination, Option.liftPredicate(name, Predicate.isTruthy))
      : Option.none();
  }

  /** The place an explicit destination gives. */
  private placeOf({ items }: PdfArray, name: Option.Option<string>): Option.Option<LinkTarget> {
    const [page = null, kind = null] = items;
    const index = this.pageOf(page);
    return Option.map(Option.fromUndefinedOr(this.allPages[index]), (found) => {
      const type = this.file.resolve(kind);
      const [left, top] = PLACES.get(isName(type) ? type.name : "") ?? [-1, -1];
      const given = (at: number, otherwise: number): number => {
        const value = this.file.resolve(items[at]);
        return Predicate.isNumber(value) ? value : otherwise;
      };
      const [x0, , , y1] = found.mediaBox;
      const up = given(top, y1);
      const at = apply(pageMatrix(found).matrix, given(left, x0), up);
      return {
        id: Option.getOrElse(name, () =>
          up >= y1 ? `page-${index + 1}` : `page-${index + 1}-${Math.round(y1 - up)}`,
        ),
        page: index,
        at,
      };
    });
  }

  private get allPages(): ReadonlyArray<PdfPage> {
    if (Option.isSome(this.pages)) return this.pages.value;
    const pages = this.file.pages();
    pages.forEach(({ ref }, index) => {
      if (Option.isSome(ref)) this.pageNumbers.set(`${ref.value.num} ${ref.value.gen}`, index);
    });
    this.pages = Option.some(pages);
    return pages;
  }

  /** A page's index, from a reference to it or, in some files, its number; -1 for none. */
  private pageOf(page: PdfObject): number {
    const pages = this.allPages;
    if (Predicate.isNumber(page)) return page;
    if (isRef(page)) return this.pageNumbers.get(`${page.num} ${page.gen}`) ?? -1;
    return pages.findIndex(({ dict }) => dict === page);
  }

  /** The named destinations: of the catalog's dictionary, and of its name tree. */
  private get destinations(): ReadonlyMap<string, PdfObject> {
    if (Option.isSome(this.names)) return this.names.value;
    const { file } = this;
    const names = new Map<string, PdfObject>();
    Option.map(file.lookupDict(file.catalog, "Dests"), ({ entries }) =>
      entries.forEach((value, name) => names.set(name, value)),
    );
    const seen = new Set<PdfDict>();
    const work = Option.toArray(
      Option.flatMap(file.lookupDict(file.catalog, "Names"), (tree) =>
        file.lookupDict(tree, "Dests"),
      ),
    );
    for (let node = work.pop(); node !== undefined; node = work.pop()) {
      if (seen.has(node)) continue;
      seen.add(node);
      const pairs = Option.match(file.lookupArray(node, "Names"), {
        onNone: () => [],
        onSome: ({ items }) => items,
      });
      for (let at = 0; at + 1 < pairs.length && names.size < MAX_NAMES; at += 2) {
        const value = pairs[at + 1] ?? null;
        Option.map(textOf(file.resolve(pairs[at])), (name) => names.set(name, value));
      }
      Option.map(file.lookupArray(node, "Kids"), ({ items }) => {
        for (const kid of items.slice(0, MAX_NAMES - seen.size))
          work.push(...Option.toArray(dictOf(file.resolve(kid))));
      });
    }
    this.names = Option.some(names);
    return names;
  }
}
