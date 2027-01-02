/** The dates in `Document.meta` (`created`, `modified`), which the formats share as W3CDTF text. */

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { Diagnostic } from "../profile/index.ts";
import type { Meta } from "../schema/index.ts";

/** The keys of `meta` that hold a date. */
const DATE_KEYS = ["created", "modified"] as const;

const W3CDTF =
  /^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?)?)?$/;

/** A date as far as it is given, each part as it is written; `zone` is `Z` or `±hh:mm`. */
export interface MetaDate {
  readonly year: string;
  readonly month: Option.Option<string>;
  readonly day: Option.Option<string>;
  readonly time: Option.Option<{
    readonly hour: string;
    readonly minute: string;
    readonly second: Option.Option<string>;
    readonly zone: string;
  }>;
}

/** The parts of a W3CDTF date: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or a date with `Thh:mm[:ss[.s]]` and `Z` or `±hh:mm`. */
export const metaDate = (text: string): Option.Option<MetaDate> => {
  const match = W3CDTF.exec(text);
  if (match === null || Option.isNone(DateTime.make(text))) return Option.none();
  const [, year = "", month, day, hour, minute, second, zone] = match;
  return Option.some({
    year,
    month: Option.fromUndefinedOr(month),
    day: Option.fromUndefinedOr(day),
    time:
      hour === undefined || minute === undefined || zone === undefined
        ? Option.none()
        : Option.some({ hour, minute, second: Option.fromUndefinedOr(second), zone }),
  });
};

/** `meta[key]` when it is a non-empty string. */
export const metaText = (meta: Meta, key: string): Option.Option<string> =>
  Option.filter(
    Option.filter(Option.fromUndefinedOr(meta[key]), Predicate.isString),
    (text) => text !== "",
  );

/** The date keys of `meta` that hold a string but no date: not written. */
export const invalidDates = (meta: Meta): ReadonlyArray<string> =>
  DATE_KEYS.filter((key) =>
    Option.exists(metaText(meta, key), (text) => Option.isNone(metaDate(text))),
  );

/**
 * The diagnostics a writer reports once after writing `meta`: one
 * `<format>.metadataSkipped` (`dropped-content`, at `["meta", key]`) for each
 * `created` / `modified` value that is not a W3CDTF date and so was not written.
 */
export const metadataDiagnostics = (format: string, meta: Meta): ReadonlyArray<Diagnostic> =>
  invalidDates(meta).map((key): Diagnostic => ({
    format,
    stage: "write",
    code: `${format}.metadataSkipped`,
    severity: "dropped-content",
    path: ["meta", key],
    detail: `meta.${key} is not a W3CDTF date (YYYY, YYYY-MM, YYYY-MM-DD or a date-time with a zone): not written`,
  }));
