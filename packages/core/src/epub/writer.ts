/**
 * Document → EPUB 3, a page for each chapter. What the HTML writer does to
 * keep a page safe it does here too, and what a book may not have (pictures
 * and links that are not in it) is written so that the book is still valid.
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/encoding/Hex";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Resource } from "../schema/index.ts";
import type { Diagnostic, Doc } from "../profile/index.ts";
import { bytes, logDiagnostics, makeWriter, type Writer } from "../io/index.ts";
import { metadataDiagnostics, metaText } from "../io/metaDates.ts";
import { type PictureContent, pictureContent } from "../io/pictures.ts";
import { checked, optionOf, setting, settingOr } from "../io/settings.ts";
import { sha1 } from "../crypto/cipher.ts";
import { ADDRESS_ATTRIBUTE, decodeData, encodeData, JSON_ATTRIBUTE } from "../html/attributes.ts";
import { pagesOf } from "../html/writer.ts";
import { CompressionLevel, zipOf } from "../zip/archive.ts";
import { type Entry, outlineOf } from "./chapters.ts";
import {
  CONTAINER,
  COVER,
  FORMAT,
  isReference,
  MEDIA_TYPE,
  MIMETYPE,
  PAGE_TYPE,
} from "./conventions.ts";
import {
  containerXml,
  type Identity,
  languageOf,
  type ManifestItem,
  navXhtml,
  ncxXml,
  PACKAGE,
  packageXml,
  pageXhtml,
} from "./parts.ts";
import { Epub, type EpubFeature } from "./profile.ts";
import { allowed, idsIn, type Pair, toXhtml } from "./xhtml.ts";

/** Options for the EPUB writer. */
export const EpubWriterOptions = Schema.Struct({
  /**
   * A heading of this level or above starts a new page, which is a file of its
   * own in the book. Default 1; 0 is one page for everything.
   */
  splitLevel: setting(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))),
  /** A style sheet for the book's pages. */
  css: setting(Schema.String),
  /** How hard to compress, from 0 (not at all) to 9. Default 6. */
  compressionLevel: setting(CompressionLevel),
});
export type EpubWriterOptions = typeof EpubWriterOptions.Type;

/** The pictures that every reading system shows, which are the only ones a book may have. */
const PICTURES = HashMap.make(
  ["image/png", { mediaType: "image/png", extension: "png" }],
  ["image/jpeg", { mediaType: "image/jpeg", extension: "jpg" }],
  ["image/jpg", { mediaType: "image/jpeg", extension: "jpg" }],
  ["image/gif", { mediaType: "image/gif", extension: "gif" }],
  ["image/svg+xml", { mediaType: "image/svg+xml", extension: "svg" }],
  ["image/webp", { mediaType: "image/webp", extension: "webp" }],
);

/** The pictures of a book, each file once. */
class Pictures {
  readonly items: Array<ManifestItem & { readonly data: Uint8Array }> = [];
  private readonly known = new Map<Resource, string>();

  /** Where a picture is, from the package, or nothing if it can't be in a book. */
  add(content: PictureContent, properties = ""): Option.Option<string> {
    if (Predicate.isTagged(content, "Address")) return Option.none();
    const { resource } = content;
    const known = this.known.get(resource);
    if (known !== undefined) return Option.some(known);
    return Option.map(
      HashMap.get(PICTURES, resource.mediaType.toLowerCase()),
      ({ mediaType, extension }) => {
        const id = `image${this.items.length + 1}`;
        const href = `media/${id}.${extension}`;
        this.items.push({ id, href, mediaType, properties, data: resource.bytes });
        this.known.set(resource, href);
        return href;
      },
    );
  }
}

const pageName = (chapter: number): string => `ch${String(chapter + 1).padStart(3, "0")}.xhtml`;

/** An id as a page can have it. */
const pageId = (id: string): string => allowed(id).trim().replaceAll(/\s+/g, "-");

const fragment = (id: string): string => `#${encodeURIComponent(pageId(id))}`;

/** Where an entry of the contents goes, from the package. */
const locate = ({ chapter, id }: Entry): string =>
  `text/${pageName(chapter)}${id === "" ? "" : fragment(id)}`;

const decoded = (text: string): string =>
  Option.getOrElse(Option.liftThrowable(decodeURIComponent)(text), () => text);

/** Where the places of a book are that links go to. */
class Places {
  private readonly chapters: ReadonlyArray<ReadonlySet<string>>;

  constructor(pages: ReadonlyArray<string>) {
    this.chapters = pages.map((html) => new Set(idsIn(html).map(pageId)));
  }

  private place(chapter: number, id: string): Option.Option<string> {
    if (id === "") return Option.none();
    if (this.chapters[chapter]?.has(id) === true) return Option.some(fragment(id));
    const other = this.chapters.findIndex((ids) => ids.has(id));
    return other === -1 ? Option.none() : Option.some(pageName(other) + fragment(id));
  }

  /** Whether the elements with these ids are in a page, as they must be. */
  areIn(chapter: number, ids: string): boolean {
    return ids.split(/\s+/).every((id) => this.chapters[chapter]?.has(id) === true);
  }

  /** The address of a link, if it goes to a place in the book or out of it. */
  link(chapter: number, url: string): Option.Option<string> {
    if (url.startsWith("#"))
      return Option.orElse(this.place(chapter, pageId(url.slice(1))), () =>
        this.place(chapter, pageId(decoded(url.slice(1)))),
      );
    return Option.filter(
      Option.some(url),
      (address) => URL.canParse(address) && !/^file:/i.test(address.trim()),
    );
  }
}

/** What reading systems know a note, and the reference to one, by. */
const noteTypes = (element: string, [name, value]: Pair): ReadonlyArray<Pair> => {
  if (name === "role" && value === "doc-noteref") return [["epub:type", "noteref"]];
  if (name === "role" && value === "doc-endnotes") return [["epub:type", "footnotes"]];
  return element === "li" && name === "id" ? [["epub:type", "footnote"]] : [];
};

/** What only a link that leads somewhere may have. */
const OF_LINKS = HashSet.make("target", "rel", "hreflang", "download", "type");

/** The attributes of a page, in the place of the HTML writer's. */
class PageAttributes {
  private readonly chapter: number;
  private readonly places: Places;
  private readonly used = new Set<string>();

  constructor(chapter: number, places: Places) {
    this.chapter = chapter;
    this.places = places;
  }

  /** An id, once. */
  private id(given: string): ReadonlyArray<Pair> {
    const id = pageId(given);
    if (id === "" || this.used.has(id)) return [];
    this.used.add(id);
    return [["id", id]];
  }

  /** Whether a page may have an attribute, or only as what the reader alone looks for. */
  private isValid(element: string, [name, value]: Pair, isLink: boolean): boolean {
    return isReference(name)
      ? this.places.areIn(this.chapter, value)
      : element !== "a" || isLink || !HashSet.has(OF_LINKS, name);
  }

  of(element: string, attributes: ReadonlyArray<Pair>): ReadonlyArray<Pair> {
    const url = attributes.find(([name]) => name === "href")?.[1] ?? "";
    const address = element === "a" ? this.places.link(this.chapter, url) : Option.some(url);
    const [valid, invalid] = Array.partition(attributes, (pair) =>
      this.isValid(element, pair, Option.isSome(address))
        ? Result.succeed(pair)
        : Result.fail(pair),
    );
    const kept = valid.flatMap((pair): ReadonlyArray<Pair> => {
      const [name, value] = pair;
      if (name === "id") return Array.appendAll(this.id(value), noteTypes(element, pair));
      if (name === JSON_ATTRIBUTE && Array.isReadonlyArrayNonEmpty(invalid)) return [];
      if (name !== "href") return Array.appendAll([pair], noteTypes(element, pair));
      return Option.match(address, {
        onNone: () => [[ADDRESS_ATTRIBUTE, value]],
        onSome: (known) => [[name, known]],
      });
    });
    if (Array.isReadonlyArrayEmpty(invalid)) return kept;
    const json = attributes.find(([name]) => name === JSON_ATTRIBUTE)?.[1] ?? "{}";
    return Array.append(kept, [
      JSON_ATTRIBUTE,
      encodeData({ ...decodeData(json), ...Record.fromEntries(invalid) }),
    ]);
  }
}

/** An identifier for a book that has none: the same for the same text. */
const identifierOf = (pages: ReadonlyArray<string>): string => {
  const hash = sha1(new TextEncoder().encode(pages.join("\n"))).slice(0, 16);
  // a UUID made of a hash says so in two of its digits
  hash[6] = ((hash[6] ?? 0) & 0x0f) | 0x50;
  hash[8] = ((hash[8] ?? 0) & 0x3f) | 0x80;
  const hex = Encoding.encode(hash);
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/** What is reported of a cover that can't be written. */
const coverDiagnostics = (isMissing: boolean): ReadonlyArray<Diagnostic> =>
  isMissing
    ? [
        {
          format: FORMAT,
          stage: "write",
          code: "epub.coverMissing",
          severity: "dropped-content",
          path: ["meta", COVER],
          detail: "the document has no file for its cover that a book can have: not written",
        },
      ]
    : [];

const bookOf = (doc: Doc<EpubFeature>, options: EpubWriterOptions) => {
  const { meta } = doc;
  const resources = Option.getOrElse(doc.resources, () => ({}));
  const { chapters, entries } = outlineOf(doc.blocks, settingOr(options.splitLevel, 1));
  const pictures = new Pictures();
  const coverUrl = metaText(meta, COVER);
  const cover = coverUrl.pipe(
    Option.flatMap((url) => pictureContent(resources, url)),
    Option.flatMap((content) => pictures.add(content, "cover-image")),
  );
  const { pages, diagnostics } = pagesOf(FORMAT, chapters, {
    resources,
    isUnsafe: false,
    isMathml: true,
    addressOf: (content) => Option.map(pictures.add(content), (href) => `../${href}`),
  });
  const contents = pages.map(allowed);
  const places = new Places(contents);
  const title = Option.getOrElse(
    Option.orElse(metaText(meta, "title"), () => Option.fromUndefinedOr(entries[0]?.text)),
    () => "Untitled",
  );
  const identity: Identity = {
    title: allowed(title),
    language: languageOf(meta),
    identifier: allowed(
      Option.getOrElse(metaText(meta, "identifier"), () => identifierOf(contents)),
    ),
  };
  const css = optionOf(options.css);
  const head = Option.isSome(css) ? '<link rel="stylesheet" href="../style.css"/>\n' : "";
  const names = contents.map(
    (_, chapter) => entries.find((entry) => entry.chapter === chapter)?.text ?? identity.title,
  );
  const items = contents.map((html, chapter): ManifestItem => ({
    id: `ch${chapter + 1}`,
    href: `text/${pageName(chapter)}`,
    mediaType: PAGE_TYPE,
    properties: html.includes("<math") ? "mathml" : "",
  }));
  const styles: ReadonlyArray<ManifestItem> = Option.isSome(css)
    ? [{ id: "css", href: "style.css", mediaType: "text/css", properties: "" }]
    : [];
  // a book's contents have an entry at least
  const listed: ReadonlyArray<Entry> = Array.isReadonlyArrayNonEmpty(entries)
    ? entries
    : [{ level: 1, text: identity.title, chapter: 0, id: "" }];
  const files: Record<string, string | Uint8Array> = {
    [MIMETYPE]: MEDIA_TYPE,
    [CONTAINER]: containerXml,
    [PACKAGE]: packageXml(meta, identity, items, Array.appendAll(styles, pictures.items)),
    "EPUB/nav.xhtml": navXhtml(identity, listed, locate),
    "EPUB/toc.ncx": ncxXml(identity, listed, locate),
  };
  if (Option.isSome(css)) files["EPUB/style.css"] = css.value;
  contents.forEach((html, chapter) => {
    const attributes = new PageAttributes(chapter, places);
    files[`EPUB/text/${pageName(chapter)}`] = pageXhtml(
      { title: allowed(names[chapter] ?? identity.title), language: identity.language },
      head,
      toXhtml(html, (element, given) => attributes.of(element, given)),
    );
  });
  for (const { href, data } of pictures.items) files[`EPUB/${href}`] = data;
  return {
    files,
    diagnostics: [
      ...diagnostics,
      ...coverDiagnostics(Option.isSome(coverUrl) && Option.isNone(cover)),
      ...metadataDiagnostics(FORMAT, meta),
    ],
  };
};

/** Create an EPUB Writer. */
export const makeEpubWriter = (given: EpubWriterOptions = {}): Writer<EpubFeature> => {
  const options = checked(EpubWriterOptions, given);
  const write = (doc: Doc<EpubFeature>) =>
    Effect.suspend(() => {
      const { files, diagnostics } = bookOf(doc, options);
      return Effect.as(
        logDiagnostics(diagnostics),
        bytes(zipOf(files, settingOr(options.compressionLevel, 6), [MIMETYPE])),
      );
    });
  return makeWriter(FORMAT, Epub, write);
};

/** An EPUB writer, as a service: a program that depends on it can have one provided. */
export class EpubWriter extends Context.Service<EpubWriter, Writer<EpubFeature>>()(
  "@thomasfosterau/effect-document/EpubWriter",
) {
  /** The EPUB writer with its default options. */
  static readonly layer = Layer.sync(EpubWriter, () => makeEpubWriter());

  /** An EPUB writer with `options`. */
  static readonly layerWith = (options: EpubWriterOptions): Layer.Layer<EpubWriter> =>
    Layer.sync(EpubWriter, () => makeEpubWriter(options));
}
