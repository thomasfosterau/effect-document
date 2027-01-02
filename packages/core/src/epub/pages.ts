/**
 * The pages of a book as one page, which the HTML reader then reads: a link
 * from one of them to another is a link within the document, and a note may be
 * in another file than its reference.
 */

import { HtmlAttribute, HtmlElement, type HtmlNode } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { ADDRESS_ATTRIBUTE } from "../html/attributes.ts";
import { attributeValue } from "../html/tree.ts";
import { isHeadingId, isReference } from "./conventions.ts";
import { placeOf } from "./paths.ts";

/** One page, by where it is in the archive. */
export interface BookPage {
  readonly path: string;
  readonly root: HtmlElement;
}

const isElement = (node: HtmlNode): node is HtmlElement => Predicate.isTagged(node, "HtmlElement");

const attributeOf = (name: string, value: string): HtmlAttribute =>
  new HtmlAttribute({ name, value, namespace: Option.none(), prefix: Option.none() });

/** An element with other attributes, or other content. */
const changed = (
  el: HtmlElement,
  attributes: ReadonlyArray<HtmlAttribute>,
  children: ReadonlyArray<HtmlNode> = el.children,
): HtmlElement =>
  new HtmlElement({
    namespace: el.namespace,
    name: el.name,
    attributes,
    children,
    content: el.content,
  });

const withAttribute = (el: HtmlElement, name: string, value: string): HtmlElement =>
  changed(el, [
    ...el.attributes.filter((attribute) => attribute.name !== name),
    attributeOf(name, value),
  ]);

/** Every element under `root`, and itself. */
const elementsOf = (root: HtmlElement): ReadonlyArray<HtmlElement> => {
  const found: globalThis.Array<HtmlElement> = [];
  const stack = [root];
  for (let el = stack.pop(); el !== undefined; el = stack.pop()) {
    found.push(el);
    stack.push(...el.children.filter(isElement));
  }
  return found;
};

/** A file's name, without where it is and what kind it is. */
const stemOf = (path: string): string =>
  path
    .slice(path.lastIndexOf("/") + 1)
    .replace(/\.[^.]*$/, "")
    .replaceAll(/\s+/g, "-");

/** The first element of a page's body, which a link to the page goes to. */
const startOf = ({ root }: BookPage): Option.Option<HtmlElement> =>
  Option.fromUndefinedOr(root.childElements("body")[0]?.children.find(isElement));

/** The ids of a book, where each page has its own, as those of one page. */
class BookIds {
  private readonly used = new Set<string>();
  /** The id in the document of each that is in a page, by the page's path. */
  private readonly ids = new Map<string, Map<string, string>>();
  /** The id of the start of each page that is linked to. */
  private readonly starts = new Map<string, string>();
  readonly linked = new Set<string>();

  constructor(pages: ReadonlyArray<BookPage>) {
    const elements = pages.map((page) => elementsOf(page.root));
    pages.forEach((page, index) => {
      const own = new Map<string, string>();
      for (const el of elements[index] ?? []) {
        const id = attributeValue(el, "id");
        if (id !== "" && !own.has(id)) own.set(id, this.unique(id, page.path));
      }
      this.ids.set(page.path, own);
    });
    const byPath = new Map(pages.map((page) => [page.path, page]));
    pages.forEach((page, index) => {
      for (const el of elements[index] ?? []) {
        const kept = this.known(page.path, attributeValue(el, ADDRESS_ATTRIBUTE));
        if (Option.isSome(kept)) this.linked.add(kept.value);
        const place = placeOf(page.path, attributeValue(el, "href"));
        if (el.name !== "a" || attributeValue(el, "href") === "" || Option.isNone(place)) continue;
        const target = byPath.get(place.value.path);
        if (target === undefined) continue;
        this.linked.add(this.idAt(target, place.value.id));
      }
    });
  }

  /** An id that no other page has: itself if it can be, and after the page's name if not. */
  private unique(id: string, path: string): string {
    const base = this.used.has(id) ? `${stemOf(path)}-${id}` : id;
    let free = base;
    for (let count = 2; this.used.has(free); count++) free = `${base}-${count}`;
    this.used.add(free);
    return free;
  }

  /** The id of a place in a page: of its start, if the page has no such place. */
  private idAt(page: BookPage, id: string): string {
    const known = this.ids.get(page.path)?.get(id) ?? this.starts.get(page.path);
    if (known !== undefined) return known;
    const first = Option.match(startOf(page), {
      onNone: () => "",
      onSome: (el) => attributeValue(el, "id"),
    });
    const start = this.ids.get(page.path)?.get(first) ?? this.unique(stemOf(page.path), page.path);
    this.starts.set(page.path, start);
    return start;
  }

  /** The id of an element of a page. */
  of(path: string, id: string): string {
    return this.ids.get(path)?.get(id) ?? id;
  }

  /** The id in the document of the place that an address leads to, if there is one. */
  private known(from: string, url: string): Option.Option<string> {
    return Option.flatMap(placeOf(from, url), ({ path, id }) =>
      Option.fromUndefinedOr(this.ids.get(path)?.get(id)),
    );
  }

  /** What the writer keeps of a link that can't be one, in the document. */
  keptLink(from: string, url: string): string {
    return Option.match(this.known(from, url), { onNone: () => url, onSome: (id) => `#${id}` });
  }

  /** The id for the start of a page, if something links to it. */
  start(path: string): Option.Option<string> {
    return Option.fromUndefinedOr(this.starts.get(path));
  }

  /** The address in the document of a link in the page `from`, or the link's own if it goes elsewhere. */
  link(from: string, url: string): string {
    return Option.match(
      Option.orElse(this.known(from, url), () =>
        Option.flatMap(placeOf(from, url), ({ path }) => this.start(path)),
      ),
      { onNone: () => url, onSome: (id) => `#${id}` },
    );
  }
}

/** Makes the pages of one book parts of one. */
class PageJoiner {
  private readonly ids: BookIds;
  private readonly pictureAt: (path: string) => Option.Option<string>;

  constructor(ids: BookIds, pictureAt: (path: string) => Option.Option<string>) {
    this.ids = ids;
    this.pictureAt = pictureAt;
  }

  /** A picture's address in the document, if its file is in the book. */
  private picture(from: string, url: string): string {
    return Option.getOrElse(
      Option.flatMap(placeOf(from, url.trim()), ({ path }) => this.pictureAt(path)),
      () => url,
    );
  }

  private attribute(path: string, el: HtmlElement, attribute: HtmlAttribute) {
    const { name, value } = attribute;
    if (name === "id") {
      const id = this.ids.of(path, value);
      return isHeadingId(value) && !this.ids.linked.has(id) ? [] : [attributeOf(name, id)];
    }
    if (isReference(name))
      return [
        attributeOf(
          name,
          value
            .split(/\s+/)
            .map((id) => this.ids.of(path, id))
            .join(" "),
        ),
      ];
    if (name === "href" && el.name === "a" && value !== "")
      return [attributeOf(name, this.ids.link(path, value))];
    if (name === ADDRESS_ATTRIBUTE) return [attributeOf(name, this.ids.keptLink(path, value))];
    if (name === "src" && el.name === "img") return [attributeOf(name, this.picture(path, value))];
    return [attribute];
  }

  /** The pictures in a drawing that does no more than show them, as covers do. */
  private static shownBy(el: HtmlElement): ReadonlyArray<HtmlElement> {
    return elementsOf(el)
      .filter((child) => child.name === "image")
      .map(
        (image) =>
          new HtmlElement({
            namespace: "html",
            name: "img",
            attributes: [
              attributeOf("src", attributeValue(image, "href")),
              attributeOf("alt", attributeValue(el, "aria-label")),
            ],
            children: [],
            content: Option.none(),
          }),
      );
  }

  private nodes(path: string, nodes: ReadonlyArray<HtmlNode>): ReadonlyArray<HtmlNode> {
    return nodes.flatMap((node): ReadonlyArray<HtmlNode> => {
      if (!isElement(node)) return [node];
      const pictures = node.namespace === "svg" ? PageJoiner.shownBy(node) : [];
      return (Array.isReadonlyArrayEmpty(pictures) ? [node] : pictures).map((el) =>
        this.element(path, el),
      );
    });
  }

  private element(path: string, el: HtmlElement): HtmlElement {
    return changed(
      el,
      el.attributes.flatMap((attribute) => this.attribute(path, el, attribute)),
      this.nodes(path, el.children),
    );
  }

  /** The bodies of a page. */
  bodies(page: BookPage): ReadonlyArray<HtmlElement> {
    const first = Option.getOrUndefined(startOf(page));
    return page.root.childElements("body").map((body) => {
      const made = this.element(page.path, body);
      const at = first === undefined ? -1 : made.children.findIndex(isElement);
      const start = this.ids.start(page.path);
      if (at === -1 || Option.isNone(start)) return made;
      return changed(
        made,
        made.attributes,
        made.children.map((node, index) =>
          index === at && isElement(node) ? withAttribute(node, "id", start.value) : node,
        ),
      );
    });
  }
}

/** One page with the bodies of all `pages`; `pictureAt` gives the address of a picture's file. */
export const joinPages = (
  pages: ReadonlyArray<BookPage>,
  pictureAt: (path: string) => Option.Option<string>,
): HtmlElement => {
  const joiner = new PageJoiner(new BookIds(pages), pictureAt);
  return new HtmlElement({
    namespace: "html",
    name: "html",
    attributes: [],
    children: pages.flatMap((page) => joiner.bodies(page)),
    content: Option.none(),
  });
};
