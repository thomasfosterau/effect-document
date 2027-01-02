/** A page's text and its tree of elements. */

import * as Encoding from "@thomasfosterau/effect-xml/Encoding";
import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import { parseDocument } from "@thomasfosterau/effect-xml/Html";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import { type Content, DocumentParseError, logDiagnostics } from "../io/index.ts";
import { isTextIn, undecodable } from "../io/decode.ts";

export const exceeded = (format: string, reason: string, cause?: unknown): DocumentParseError =>
  new DocumentParseError({ format, code: Option.some("LimitExceeded"), reason, cause });

/**
 * The text of a page, in the encoding it says it is in. One that says nothing
 * is UTF-8 if it can be, and in the encoding browsers then take if not.
 */
const textOfPage = Effect.fnUntraced(function* (content: Content, format: string) {
  if (Predicate.isTagged(content, "Text")) return content.text;
  const { bytes } = content;
  const { encoding, source } = yield* Encoding.sniffHtml(bytes, true).pipe(
    Result.map(Option.getOrElse(() => ({ encoding: "utf-8", source: "default" }))),
    Effect.fromResult,
  );
  const used = source === "default" && isTextIn(bytes, "utf-8") ? "utf-8" : encoding;
  const text = yield* Encoding.decodeBytes(bytes, {
    mode: "html",
    encoding: used,
    maxTotalBytes: Infinity,
  });
  yield* logDiagnostics(Option.toArray(undecodable(format, content, text, used)));

  return text;
});

/**
 * The `html` element of a page, or of one made of `content` if it is only a
 * part. `toHtml` makes HTML of what the page is written in.
 */
export const parsePage = (
  content: Content,
  maxDepth: number,
  format: string,
  toHtml: (text: string) => string = identity,
): Effect.Effect<HtmlElement, DocumentParseError> =>
  textOfPage(content, format).pipe(
    Effect.flatMap((text) =>
      parseDocument(toHtml(text), {
        // an address may be a file, and most elements of a page only lay it out
        limits: { maxTextLength: Infinity, maxDepth: maxDepth * 8 },
      }),
    ),
    Effect.mapBoth({
      onSuccess: ({ documentElement }) => documentElement,
      onFailure: (cause) =>
        Predicate.isTagged(cause, "LimitExceeded")
          ? exceeded(format, `The page is past what is read: ${cause.message}`, cause)
          : new DocumentParseError({
              format,
              code: Option.some("MalformedText"),
              reason: `The page can't be read as text: ${cause.message}`,
              cause,
            }),
    }),
  );
