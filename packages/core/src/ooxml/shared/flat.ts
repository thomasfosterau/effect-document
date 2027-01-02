/**
 * Flat OPC: a package as one XML file, each part an element. Word and
 * PowerPoint save it as "XML Document", and read it where they read a zip.
 */

import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { contentTypesOf, partKey, typeOfPart } from "./contentTypes.ts";
import { decodePart } from "./decodePart.ts";
import { escapeAttr, findChild, findChildren, getAttr, parseXml, type XmlElement } from "./xml.ts";

const NS_FLAT = "http://schemas.microsoft.com/office/2006/xmlPackage";

/** How far into a file its root element's namespace is looked for. */
const HEAD = 4096;

/** A part of a flat package, which has its XML or its bytes. */
export interface FlatPart {
  readonly name: string;
  readonly type: string;
  readonly root: Option.Option<XmlElement>;
  readonly bytes: Option.Option<Uint8Array>;
}

/** Whether a file is a flat package, by its root element. */
export const isFlatPackage = (data: Uint8Array): boolean => {
  const head = decodePart(data.subarray(0, HEAD));
  return /^\s*</.test(head) && head.includes(NS_FLAT);
};

const flatPart = (part: XmlElement): FlatPart => ({
  name: getAttr(part, "name") ?? "",
  type: getAttr(part, "contentType") ?? "",
  root: Option.fromUndefinedOr(findChild(part, "xmlData")?.children[0]),
  bytes: Option.flatMap(Option.fromUndefinedOr(findChild(part, "binaryData")), ({ text }) =>
    Result.getSuccess(Base64.decode(text.replace(/\s+/g, ""))),
  ),
});

/** The parts of a flat package, given its root element, by their keys. */
export const flatParts = (root: XmlElement): ReadonlyMap<string, FlatPart> =>
  new Map(
    findChildren(root, "part")
      .map(flatPart)
      .map((part) => [partKey(part.name), part]),
  );

/** Base64 in lines of 76 characters, as Word writes it. */
const inLines = (data: Uint8Array): string => Base64.encode(data).replace(/.{76}(?=.)/g, "$&\r\n");

/** The flat package of `files`, which the program named by `progId` opens. */
export const flatPackage = (
  files: Readonly<Record<string, string | Uint8Array>>,
  progId: string,
): string => {
  const { "[Content_Types].xml": declared, ...parts } = files;
  const types = contentTypesOf(parseXml(Predicate.isString(declared) ? declared : "<Types/>"));
  const partXml = ([path, content]: readonly [string, string | Uint8Array]): string => {
    const type = Option.getOrElse(typeOfPart(types, path), () => "application/xml");
    const start = `<pkg:part pkg:name="/${escapeAttr(path)}" pkg:contentType="${escapeAttr(type)}"`;
    return Predicate.isString(content)
      ? `${start}><pkg:xmlData>${content.replace(/^<\?xml[^>]*\?>\s*/, "")}</pkg:xmlData></pkg:part>`
      : `${start} pkg:compression="store"><pkg:binaryData>${inLines(content)}</pkg:binaryData></pkg:part>`;
  };
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<?mso-application progid="${progId}"?>\n` +
    `<pkg:package xmlns:pkg="${NS_FLAT}">${Record.toEntries(parts).map(partXml).join("")}</pkg:package>`
  );
};
