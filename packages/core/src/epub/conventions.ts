/** What the writer and the reader agree on, and the names of the format's own files. */

export const FORMAT = "epub";

export const MEDIA_TYPE = "application/epub+zip";

/** The file that says what an archive is, and the one that says where its package is. */
export const MIMETYPE = "mimetype";
export const CONTAINER = "META-INF/container.xml";

/** The file that lists the encrypted ones. */
export const ENCRYPTION = "META-INF/encryption.xml";

export const PACKAGE_TYPE = "application/oebps-package+xml";
export const PAGE_TYPE = "application/xhtml+xml";
export const NCX_TYPE = "application/x-dtbncx+xml";

/** The key of `Document.meta` for the address of the picture on a book's cover, as Pandoc names it. */
export const COVER = "cover-image";

/** What a book must say, where a document says nothing of it. The reader leaves them out. */
export const UNKNOWN = { language: "und", modified: "1980-01-01T00:00:00Z" } as const;

/** The id of a heading that the contents go to and that has none of its own. The reader leaves it out. */
export const headingId = (count: number): string => `toc-${count}`;
export const isHeadingId = (id: string): boolean => /^toc-\d+$/.test(id);

/** The metadata of a package, and the keys of `Document.meta` it is for. */
export const META_ELEMENTS = [
  ["title", "title"],
  ["language", "lang"],
  ["identifier", "identifier"],
  ["description", "description"],
  ["publisher", "publisher"],
  ["rights", "rights"],
  ["date", "created"],
] as const;

/** The metadata that a book has one element each for, and what is between them in a document's. */
export const META_LISTS = [
  ["creator", "author", "; "],
  ["subject", "keywords", ", "],
] as const;

/** The attributes whose value is the ids of other elements. */
export const isReference = (name: string): boolean =>
  /^(?:aria-(?:labelledby|describedby|details|controls|owns|flowto|activedescendant|errormessage)|headers)$/.test(
    name,
  );
