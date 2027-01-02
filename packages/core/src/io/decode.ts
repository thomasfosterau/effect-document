/** Decoding the bytes of a text format, and reporting those that are no text in its encoding. */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { type Content, contentToText } from "./content.ts";
import type { Diagnostic } from "../profile/index.ts";
import { logDiagnostics } from "./diagnostic.ts";
import { textEncodingOf } from "./textEncoding.ts";

/** What a decoder puts for bytes it can't read. */
const REPLACEMENT = "\uFFFD";

/** Whether all of `bytes` is text in `encoding`. */
export const isTextIn = (bytes: Uint8Array, encoding: string): boolean =>
  Result.isSuccess(Result.try(() => new TextDecoder(encoding, { fatal: true }).decode(bytes)));

/**
 * The diagnostic for `text`, decoded from `content` or its start (from `encoding`,
 * or the one its byte order mark says), when some of
 * the bytes can't be read. A U+FFFD that the content itself has is not one.
 */
export const undecodable = (
  format: string,
  content: Content,
  text: string,
  encoding?: string,
): Option.Option<Diagnostic> => {
  if (Predicate.isTagged(content, "Text") || !text.includes(REPLACEMENT)) return Option.none();
  const used = encoding ?? textEncodingOf(content.bytes);
  if (isTextIn(content.bytes, used)) return Option.none();
  const count = text.split(REPLACEMENT).length - 1;
  return Option.some({
    format,
    stage: "read",
    code: `${format}.undecodableText`,
    severity: "dropped-content",
    path: [],
    detail: `${count} character(s) are not valid ${used.toUpperCase()} and are read as U+FFFD: text in another encoding has to be decoded first`,
  });
};

/** Run `read` on the text of `content`, reporting first what of it can't be decoded. */
export const withText = <A, E, R>(
  format: string,
  content: Content,
  read: (text: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const text = contentToText(content);
    const diagnostics = Option.toArray(undecodable(format, content, text));
    return Array.isReadonlyArrayEmpty(diagnostics)
      ? read(text)
      : Effect.andThen(
          logDiagnostics(diagnostics),
          Effect.suspend(() => read(text)),
        );
  });
