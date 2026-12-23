/**
 * The OOXML XML utilities the XLSX entry exports: `../shared/xml.ts`'s, with
 * the lookups returning an `Option`. The list is explicit, as the shared
 * module's other exports are for the readers alone.
 */

import * as Option from "effect/Option";
import * as Xml from "../shared/xml.ts";

export {
  escapeAttr,
  escapeXml,
  findAll,
  findChildren,
  parseXml,
  parseXmlResult,
  unescapeXml,
  type XmlElement,
} from "../shared/xml.ts";

/** The first direct child with the given local name, if there is one. */
export const findChild = (element: Xml.XmlElement, name: string): Option.Option<Xml.XmlElement> =>
  Option.fromUndefinedOr(Xml.findChild(element, name));

/**
 * An attribute's value, if set, matching with or without a namespace prefix.
 * When several prefixed attributes share the local name (`w:val` and
 * `w14:val`), the one in the element's own namespace wins.
 */
export const getAttr = (element: Xml.XmlElement, name: string): Option.Option<string> =>
  Option.fromUndefinedOr(Xml.getAttr(element, name));
