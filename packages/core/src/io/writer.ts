/**
 * A `Writer<F>` renders a document into a format. Its input is typed `Doc<F>`,
 * so the compiler rejects any document richer than the format can represent -
 * callers must `narrow` (or `convert`) first. This is the "only write what a
 * format can represent" guarantee, enforced statically.
 */

import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import type { LossSummaryItem } from "../profile/loss.ts";
import { narrow } from "../profile/narrow.ts";
import type { Doc, Profile } from "../profile/profile.ts";
import type { Feature } from "../schema/feature.ts";
import type { DocumentWriteError } from "./errors.ts";
import type { Content } from "./content.ts";
import { logDiagnostics } from "./diagnostic.ts";
import { settingOr } from "./settings.ts";
import { contentAttributes } from "./trace.ts";

/** Options for one {@link Writer.write}. */
export interface WriteOptions {
  /**
   * The document is known to conform to the writer's profile (`narrow` or
   * `validate` just returned it), so skip the check. A document that does not
   * conform then loses what the format can't hold without a diagnostic.
   */
  readonly trusted?: Option.Option<boolean>;
}

/** Renders a document of its format's profile into `Content`, failing with a `DocumentWriteError`. */
export interface Writer<F extends Feature> {
  /** The format this writer renders (e.g. "csv", "xlsx"). */
  readonly format: string;
  /** The profile of documents this writer accepts. */
  readonly profile: Profile<F>;
  /**
   * Render a document to target content. The package's writers check it
   * against `profile` first, as `Doc<F>` can't express a profile's structural
   * rules: one that breaks them is narrowed, and each kind of change logged
   * as a `<format>.nonConforming` diagnostic.
   */
  readonly write: (
    doc: Doc<F>,
    options?: WriteOptions,
  ) => Effect.Effect<Content, DocumentWriteError>;
}

/** A `Writer` for some (existentially-quantified) profile. */
export type AnyWriter = Writer<Feature>;

/** What narrowing changed, `item` standing for every loss of its kind, as the diagnostic the writer reports. */
const nonConforming = (format: string, profile: string, item: LossSummaryItem) => ({
  format,
  stage: "write" as const,
  code: `${format}.nonConforming`,
  severity: item.severity,
  path: item.paths[0] ?? [],
  detail: `the document breaks the "${profile}" profile: ${item.feature} ${item.action} ${item.count} time(s)`,
});

/**
 * A {@link Writer} whose `write` checks its document against `profile`
 * before `render` sees it: a document that doesn't conform (built in code,
 * widened from a smaller profile, or branded with `trustAs`) is narrowed, and
 * what that changed is reported as `<format>.nonConforming` diagnostics, one
 * per feature and action. Each write is traced, in a span named
 * `<format>.write`.
 */
export const makeWriter = <F extends Feature>(
  format: string,
  profile: Profile<F>,
  render: (doc: Doc<F>) => Effect.Effect<Content, DocumentWriteError>,
): Writer<F> => ({
  format,
  profile,
  write: (doc, options) =>
    Effect.suspend(() => {
      if (settingOr(options?.trusted, false) || profile.is(doc)) return render(doc);
      const { document, loss } = narrow(doc, profile);
      return Effect.andThen(
        logDiagnostics(loss.summary.map((item) => nonConforming(format, profile.id, item))),
        render(document),
      );
    }).pipe(
      Effect.tap((content) => Effect.annotateCurrentSpan(contentAttributes(format, content))),
      Effect.withSpan(`${format}.write`, { attributes: { "document.format": format } }),
    ),
});
