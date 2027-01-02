/** What a book's package says of it: its files, the order of its pages, and its metadata. */

import * as Xml from "@thomasfosterau/effect-xml/Xml";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import { DocumentParseError, type ParseErrorCode, SourcePosition } from "../io/index.ts";
import type { Meta } from "../schema/index.ts";
import type { ZipReader } from "../zip/archive.ts";
import {
  CONTAINER,
  ENCRYPTION,
  FORMAT,
  META_ELEMENTS,
  META_LISTS,
  PACKAGE_TYPE,
  UNKNOWN,
} from "./conventions.ts";
import { placeOf } from "./paths.ts";

/** A file that the package lists. */
export interface Item {
  readonly path: string;
  readonly mediaType: string;
  readonly properties: ReadonlyArray<string>;
}

/** A book as its package has it. */
interface Book {
  readonly items: ReadonlyArray<Item>;
  /** Its pages, in the order they are read in. */
  readonly pages: ReadonlyArray<Item>;
  readonly cover: Option.Option<Item>;
  readonly meta: Meta;
}

export const failure = (code: ParseErrorCode, reason: string, part = "", cause?: unknown) =>
  new DocumentParseError({
    format: FORMAT,
    code: Option.some(code),
    reason,
    position:
      part === "" ? Option.none() : Option.some(SourcePosition.make({ part: Option.some(part) })),
    cause,
  });

const wordsOf = (text: string): ReadonlyArray<string> =>
  text.split(/\s+/).filter((word) => word !== "");

const valueOf = (el: Xml.XmlElement, name: string): string =>
  Option.getOrElse(el.attribute(name), () => "").trim();

/** The elements of `el` with a local name, whatever their namespace: old books have the wrong ones. */
const named = (el: Xml.XmlElement, name: string): ReadonlyArray<Xml.XmlElement> =>
  el.elements.filter((child) => child.name.local === name);

const textOf = (el: Xml.XmlElement): string => el.textContent.trim().replaceAll(/\s+/g, " ");

/** The root element of a part, if the archive has it. */
const partOf = Effect.fnUntraced(function* (zip: ZipReader, path: string) {
  const bytes = zip.bytes(path);
  if (Option.isNone(bytes)) return Option.none<Xml.XmlElement>();
  const parsed = yield* Xml.parseBytes(bytes.value).pipe(
    Effect.mapError((cause) =>
      failure("MalformedXml", `malformed XML in ${path}: ${cause.message}`, path, cause),
    ),
  );

  return Option.some(parsed.root);
});

/** The ways of hiding a font, which is no text and is not read. */
const FONT_ALGORITHMS = HashSet.make(
  "http://www.idpf.org/2008/embedding",
  "http://ns.adobe.com/pdf/enc#RC",
);

/** The files that are encrypted, and not only hidden fonts. */
const encryptedIn = (encryption: Xml.XmlElement): ReadonlyArray<string> =>
  encryption.elements.flatMap((data) => {
    const [method] = named(data, "EncryptionMethod");
    if (method !== undefined && HashSet.has(FONT_ALGORITHMS, valueOf(method, "Algorithm")))
      return [];
    return named(data, "CipherData")
      .flatMap((cipher) => named(cipher, "CipherReference"))
      .flatMap((reference) => Option.toArray(placeOf("", valueOf(reference, "URI"))))
      .map(({ path }) => path);
  });

/** Where the package is that the container names first. */
const packagePath = Effect.fnUntraced(function* (zip: ZipReader) {
  const container = yield* partOf(zip, CONTAINER);
  const files = Option.toArray(container)
    .flatMap((root) => named(root, "rootfiles"))
    .flatMap((list) => named(list, "rootfile"));
  const found = files.find((file) => valueOf(file, "media-type") === PACKAGE_TYPE) ?? files[0];
  if (found === undefined)
    return yield* failure("MissingPart", `no package named in ${CONTAINER}`, CONTAINER);

  return valueOf(found, "full-path").replace(/^\//, "");
});

/** What EPUB 3 says of an element in a `meta` of its own, which `refines` it. */
const refinement = (metas: ReadonlyArray<Xml.XmlElement>, el: Xml.XmlElement, property: string) => {
  const id = valueOf(el, "id");
  const found = metas.find(
    (meta) =>
      id !== "" && valueOf(meta, "refines") === `#${id}` && valueOf(meta, "property") === property,
  );
  return found === undefined ? "" : textOf(found);
};

const metaOf = (root: Xml.XmlElement, metadata: Xml.XmlElement): Meta => {
  const meta: Record<string, string> = {};
  const put = (key: string, text: string): void => {
    if (text !== "") meta[key] = text;
  };
  const metas = named(metadata, "meta");
  for (const [name, key] of META_ELEMENTS) {
    const found = named(metadata, name);
    const isMain = (el: Xml.XmlElement): boolean =>
      name === "title"
        ? refinement(metas, el, "title-type") === "main"
        : name === "identifier" && valueOf(el, "id") === valueOf(root, "unique-identifier");
    const chosen = found.find(isMain) ?? found[0];
    if (chosen !== undefined) put(key, textOf(chosen));
  }
  for (const [name, key, between] of META_LISTS)
    put(
      key,
      named(metadata, name)
        .map(textOf)
        .filter((text) => text !== "")
        .join(between),
    );
  const modified = metas.find((el) => valueOf(el, "property") === "dcterms:modified");
  if (modified !== undefined) put("modified", textOf(modified));
  if (meta["lang"] === UNKNOWN.language) delete meta["lang"];
  if (meta["modified"] === UNKNOWN.modified) delete meta["modified"];
  return meta;
};

/** Read the package of a book. */
export const readPackage = Effect.fnUntraced(function* (zip: ZipReader) {
  const path = yield* packagePath(zip);
  const found = yield* partOf(zip, path);
  if (Option.isNone(found)) return yield* failure("MissingPart", `missing package: ${path}`, path);
  const root = found.value;
  const byId = new Map(
    named(root, "manifest")
      .flatMap((manifest) => named(manifest, "item"))
      .flatMap((item) =>
        Option.toArray(placeOf(path, valueOf(item, "href"))).map(
          (place): readonly [string, Item] => [
            valueOf(item, "id"),
            {
              path: place.path,
              mediaType: valueOf(item, "media-type"),
              properties: wordsOf(valueOf(item, "properties")),
            },
          ],
        ),
      ),
  );
  const items = globalThis.Array.from(byId.values());
  const pages = named(root, "spine")
    .flatMap((spine) => named(spine, "itemref"))
    .flatMap((itemref) =>
      Option.toArray(Option.fromUndefinedOr(byId.get(valueOf(itemref, "idref")))),
    );
  const metadata = Option.fromUndefinedOr(named(root, "metadata")[0]);
  // EPUB 2 books have their cover's id in a `meta`
  const oldCover = Option.toArray(metadata)
    .flatMap((el) => named(el, "meta"))
    .filter((el) => valueOf(el, "name") === "cover")
    .flatMap((el) => Option.toArray(Option.fromUndefinedOr(byId.get(valueOf(el, "content")))));
  const cover = Option.fromUndefinedOr(
    [...items.filter((item) => item.properties.includes("cover-image")), ...oldCover].find((item) =>
      item.mediaType.startsWith("image/"),
    ),
  );
  const encryption = yield* partOf(zip, ENCRYPTION);
  const encrypted = HashSet.fromIterable(Option.toArray(encryption).flatMap(encryptedIn));
  const locked = pages.find((page) => HashSet.has(encrypted, page.path));
  if (locked !== undefined)
    return yield* failure("Encrypted", `${locked.path} is encrypted (DRM)`, locked.path);
  if (Array.isReadonlyArrayEmpty(pages))
    return yield* failure("MissingPart", "the package lists no pages", path);
  const book: Book = {
    items,
    pages,
    cover,
    meta: Option.match(metadata, { onNone: () => ({}), onSome: (el) => metaOf(root, el) }),
  };

  return book;
});
