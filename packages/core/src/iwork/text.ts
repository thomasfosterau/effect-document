/**
 * Extracting paragraphs from a `TSWP.StorageArchive` payload.
 *
 * A storage's `text` (field 3) is the body content with paragraphs separated by
 * newlines within a single string. We split on newlines (and on the control
 * characters that mark section, page and column breaks), drop the object-
 * replacement character (U+FFFC, an inline-attachment placeholder), and skip
 * speaker-note storages by default. Character/paragraph styling is not yet read.
 */

import * as Option from "effect/Option";
import { decodeUtf8, getAllBytes, getVarint, parseMessage } from "./protobuf.ts";
import { STORAGE_KIND_FIELD, STORAGE_KIND, STORAGE_TEXT_FIELD } from "./registry.ts";
import { settingOr } from "../io/settings.ts";
import { isVarint } from "./varint.ts";

const OBJECT_REPLACEMENT = /\uFFFC/g;

/** A paragraph end, or a section, page or column break (U+0004 to U+0006). */
// oxlint-disable-next-line no-control-regex -- the breaks are control characters
const PARAGRAPH_BREAK = /[\n\u0004-\u0006]/;

/** The storage's `KindType`, if it says (it defaults to a text box). */
export const storageKind = (payload: Uint8Array): Option.Option<number> =>
  getVarint(parseMessage(payload), STORAGE_KIND_FIELD);

/** How many inline objects (tables, images, shapes) the storage's text holds the place of. */
export const attachmentCount = (payload: Uint8Array): number =>
  getAllBytes(parseMessage(payload), STORAGE_TEXT_FIELD).reduce(
    (n, chunk) => n + (decodeUtf8(chunk).match(OBJECT_REPLACEMENT)?.length ?? 0),
    0,
  );

/** A storage's whole text, its line breaks kept and inline objects dropped. */
export const storageText = (payload: Uint8Array): string =>
  getAllBytes(parseMessage(payload), STORAGE_TEXT_FIELD)
    .map(decodeUtf8)
    .join("")
    .replace(OBJECT_REPLACEMENT, "");

/** Split a `StorageArchive` payload into its text paragraphs (non-empty lines). */
export const storageParagraphs = (
  payload: Uint8Array,
  options: { readonly includeNotes?: Option.Option<boolean> } = {},
): string[] => {
  const fields = parseMessage(payload);
  if (
    !settingOr(options.includeNotes, false) &&
    isVarint(fields, STORAGE_KIND_FIELD, STORAGE_KIND.NOTE)
  )
    return [];

  const out: string[] = [];
  for (const chunk of getAllBytes(fields, STORAGE_TEXT_FIELD)) {
    const text = decodeUtf8(chunk).replace(OBJECT_REPLACEMENT, "");
    for (const line of text.split(PARAGRAPH_BREAK)) {
      if (line.trim() !== "") out.push(line);
    }
  }
  return out;
};
