/** Recognising EPUB for `detect`, by the file that says what an archive is. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Sniffer } from "../io/index.ts";
import { isZip, ZipReader } from "../zip/archive.ts";
import { CONTAINER, MEDIA_TYPE, MIMETYPE } from "./conventions.ts";

/** What an archive says it is, and whether it is laid out as a book. */
const claimsOf = Option.liftThrowable((data: Uint8Array) => {
  const zip = new ZipReader(data);
  const type = Option.match(zip.bytes(MIMETYPE), {
    onNone: () => "",
    onSome: (named) => new TextDecoder().decode(named.subarray(0, 64)).trim(),
  });
  return { type, hasContainer: Option.isSome(zip.bytes(CONTAINER)) };
});

/** The EPUB sniffer: certain of an archive that says it is a book, and nearly so of one that is laid out as one. */
export const sniffEpub: Sniffer = (content) => {
  if (Predicate.isTagged(content, "Text") || !isZip(content.bytes)) return Option.none();
  return Option.flatMap(claimsOf(content.bytes), ({ type, hasContainer }) => {
    if (type === MEDIA_TYPE)
      return Option.some({ confidence: 1, evidence: `a zip whose mimetype is ${MEDIA_TYPE}` });
    return type === "" && hasContainer
      ? Option.some({ confidence: 0.9, evidence: `a zip with ${CONTAINER}` })
      : Option.none();
  });
};
