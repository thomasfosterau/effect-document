/** The files of a book that are not its pages: its package, its contents and what says where they are. */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import type { Meta } from "../schema/index.ts";
import { attribute, escapeText } from "../html/writer.ts";
import { metaDate, metaText } from "../io/metaDates.ts";
import type { Entry } from "./chapters.ts";
import {
  META_ELEMENTS,
  META_LISTS,
  NCX_TYPE,
  PACKAGE_TYPE,
  PAGE_TYPE,
  UNKNOWN,
} from "./conventions.ts";

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';

export const PACKAGE = "EPUB/package.opf";

export const containerXml =
  `${XML}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n` +
  `<rootfiles>\n<rootfile full-path="${PACKAGE}" media-type="${PACKAGE_TYPE}"/>\n</rootfiles>\n</container>\n`;

/** What a book must say of itself. */
export interface Identity {
  readonly title: string;
  readonly language: string;
  readonly identifier: string;
}

const isLanguage = (text: string): boolean =>
  Option.isSome(Option.liftThrowable(Intl.getCanonicalLocales)(text));

/** The language of a document, if it is a language's tag. */
export const languageOf = (meta: Meta): string =>
  Option.getOrElse(Option.filter(metaText(meta, "lang"), isLanguage), () => UNKNOWN.language);

/** A page of a book. */
export const pageXhtml = (
  { title, language }: Pick<Identity, "title" | "language">,
  head: string,
  body: string,
): string =>
  `${XML}<!DOCTYPE html>\n` +
  '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"' +
  `${attribute("lang", language)}${attribute("xml:lang", language)}>\n` +
  `<head>\n<title>${escapeText(title)}</title>\n${head}</head>\n<body>\n${body}\n</body>\n</html>\n`;

// ----------------------------------------------------------------------------
// Contents
// ----------------------------------------------------------------------------

interface Branch {
  readonly entry: Entry;
  readonly children: Array<Branch>;
}

/** The entries, each under the one before it with a higher heading. */
const treeOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Branch> => {
  const roots: Array<Branch> = [];
  const above: Array<Branch> = [];
  for (const entry of entries) {
    const branch: Branch = { entry, children: [] };
    while ((above.at(-1)?.entry.level ?? 0) >= entry.level) above.pop();
    (above.at(-1)?.children ?? roots).push(branch);
    above.push(branch);
  }
  return roots;
};

/** The address of an entry, from the package. */
export type Locate = (entry: Entry) => string;

const navList = (branches: ReadonlyArray<Branch>, locate: Locate): string =>
  `<ol>\n${branches
    .map(({ entry, children }) => {
      const under = Array.isReadonlyArrayEmpty(children) ? "" : `\n${navList(children, locate)}\n`;
      return `<li><a${attribute("href", locate(entry))}>${escapeText(entry.text)}</a>${under}</li>\n`;
    })
    .join("")}</ol>`;

export const navXhtml = (
  identity: Identity,
  entries: ReadonlyArray<Entry>,
  locate: Locate,
): string =>
  pageXhtml(
    identity,
    "",
    `<nav epub:type="toc" role="doc-toc" id="toc">\n<h1>${escapeText(identity.title)}</h1>\n${navList(treeOf(entries), locate)}\n</nav>`,
  );

/** The contents as EPUB 2 has them, for its readers. */
export const ncxXml = (
  { title, identifier }: Identity,
  entries: ReadonlyArray<Entry>,
  locate: Locate,
): string => {
  const places = new Map(entries.map((entry, index) => [entry, index + 1]));
  const point = ({ entry, children }: Branch): string => {
    const order = places.get(entry) ?? 0;
    return (
      `<navPoint id="point-${order}" playOrder="${order}">\n<navLabel><text>${escapeText(entry.text)}</text></navLabel>\n` +
      `<content${attribute("src", locate(entry))}/>\n${children.map(point).join("")}</navPoint>\n`
    );
  };
  return (
    `${XML}<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\n<head>\n` +
    `<meta name="dtb:uid"${attribute("content", identifier)}/>\n</head>\n` +
    `<docTitle><text>${escapeText(title)}</text></docTitle>\n<navMap>\n${treeOf(entries).map(point).join("")}</navMap>\n</ncx>\n`
  );
};

// ----------------------------------------------------------------------------
// The package
// ----------------------------------------------------------------------------

/** A file of a book, by its path from the package. */
export interface ManifestItem {
  readonly id: string;
  readonly href: string;
  readonly mediaType: string;
  readonly properties: string;
}

const element = (name: string, text: string, attributes = ""): string =>
  `<dc:${name}${attributes}>${escapeText(text)}</dc:${name}>\n`;

/** When a document was changed, as the one form a book may have it in. */
const modifiedOf = (meta: Meta): string =>
  metaText(meta, "modified").pipe(
    Option.filter((text) => Option.isSome(metaDate(text))),
    Option.flatMap((text) => DateTime.make(text)),
    Option.match({
      onNone: () => UNKNOWN.modified,
      onSome: (date) => `${DateTime.formatIso(date).slice(0, 19)}Z`,
    }),
  );

const metadataXml = (meta: Meta, identity: Identity): string => {
  const required: Readonly<Record<string, string>> = Record.fromEntries(Object.entries(identity));
  const elements = META_ELEMENTS.map(([name, key]) => {
    const text = Option.getOrElse(metaText(meta, key), () => "");
    if (name === "date") return Option.isSome(metaDate(text)) ? element(name, text) : "";
    const value = required[name] ?? text;
    return value === "" ? "" : element(name, value, name === "identifier" ? ' id="id"' : "");
  });
  const lists = META_LISTS.flatMap(([name, key, between]) =>
    Option.getOrElse(metaText(meta, key), () => "")
      .split(between.trim())
      .map((text) => text.trim())
      .filter((text) => text !== "")
      .map((text) => element(name, text)),
  );
  return `${elements.join("")}${lists.join("")}<meta property="dcterms:modified">${modifiedOf(meta)}</meta>\n`;
};

const itemXml = ({ id, href, mediaType, properties }: ManifestItem): string =>
  `<item id="${id}"${attribute("href", href)} media-type="${mediaType}"${properties === "" ? "" : ` properties="${properties}"`}/>\n`;

/** The files that every book has. */
const OWN: ReadonlyArray<ManifestItem> = [
  { id: "nav", href: "nav.xhtml", mediaType: PAGE_TYPE, properties: "nav" },
  { id: "ncx", href: "toc.ncx", mediaType: NCX_TYPE, properties: "" },
];

/** The package of a book: `pages` are read in their order, and `files` are what they use. */
export const packageXml = (
  meta: Meta,
  identity: Identity,
  pages: ReadonlyArray<ManifestItem>,
  files: ReadonlyArray<ManifestItem>,
): string => {
  const cover = files
    .filter(({ properties }) => properties === "cover-image")
    .map(({ id }) => `<meta name="cover" content="${id}"/>\n`);
  return (
    `${XML}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"${attribute("xml:lang", identity.language)}>\n` +
    `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n${metadataXml(meta, identity)}${cover.join("")}</metadata>\n` +
    `<manifest>\n${OWN.concat(pages, files).map(itemXml).join("")}</manifest>\n` +
    `<spine toc="ncx">\n${pages.map(({ id }) => `<itemref idref="${id}"/>\n`).join("")}</spine>\n</package>\n`
  );
};
