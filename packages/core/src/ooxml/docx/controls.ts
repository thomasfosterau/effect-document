/**
 * Content controls (`w:sdt`) the writer puts around blocks whose style alone
 * doesn't say where they start and end: a quote of more than paragraphs, one
 * right after another, a code block right after another. Word shows and keeps
 * them, and the reader knows them by their tag.
 */

import * as Option from "effect/Option";
import { findChild, type XmlElement } from "../shared/xml.ts";
import { childVal } from "./numbering.ts";

/** What a control of the writer's holds. */
export interface BlockControl {
  readonly kind: "quote" | "code";
  /** The left indent of the list item it is in, in twentieths of a point, 0 outside lists. */
  readonly indent: number;
  readonly content: XmlElement;
}

const TAG = /^document-(quote|code)-(\d{1,6})$/;

/** A `w:sdt` as a control of the writer's, if it is one. */
export const blockControl = (sdt: XmlElement): Option.Option<BlockControl> => {
  if (sdt.name !== "sdt") return Option.none();
  const properties = findChild(sdt, "sdtPr");
  const content = findChild(sdt, "sdtContent");
  if (properties === undefined || content === undefined) return Option.none();
  return Option.map(
    Option.flatMapNullishOr(childVal(properties, "tag"), (tag) => TAG.exec(tag)),
    ([, kind, indent]) => ({
      kind: kind === "code" ? "code" : "quote",
      indent: Number(indent),
      content,
    }),
  );
};

/** `content` in a control. */
export const controlXml = (kind: BlockControl["kind"], indent: number, content: string): string =>
  `<w:sdt><w:sdtPr><w:tag w:val="document-${kind}-${indent}"/></w:sdtPr>` +
  `<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
