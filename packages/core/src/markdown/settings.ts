import type { Extensions } from "./Markdown.ts";

/** What a parse is configured with: the options of `Markdown.parser`, with their defaults filled in. */
export interface Settings extends Extensions {
  readonly html: boolean;
  readonly maxDepth: number;
}
