/** What the writer and the reader agree on where HTML has no element of its own. */

/** What mathematics is between, as MathJax and KaTeX look for it. */
export const MATH_ENDS = {
  inline: ["\\(", "\\)"],
  display: ["\\[", "\\]"],
} as const;

/** The names of `meta` elements, and the keys of `Document.meta` they are for. */
export const META_NAMES = [
  ["author", "author"],
  ["description", "description"],
  ["keywords", "keywords"],
  ["dcterms.subject", "subject"],
  ["dcterms.created", "created"],
  ["dcterms.modified", "modified"],
] as const;
