import * as Match from "effect/Match";
import type { Content } from "./content.ts";

/** What a trace says of the content of a read or write: its format, and its size in bytes, or in characters for text. */
export const contentAttributes = (format: string, content: Content) => ({
  "document.format": format,
  ...Match.valueTags(content, {
    Bytes: ({ bytes }) => ({ "document.bytes": bytes.length }),
    Text: ({ text }) => ({ "document.characters": text.length }),
  }),
});
