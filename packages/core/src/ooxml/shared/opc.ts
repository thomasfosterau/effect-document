/**
 * Open Packaging Conventions (OPC) helpers shared by the OOXML formats.
 *
 * An OOXML file (.xlsx/.docx/.pptx) is a ZIP of XML "parts" wired together by
 * relationship (`.rels`) files. These helpers read parts and resolve
 * relationships on the way in, and zip a set of parts on the way out.
 */

import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { ParseError as XmlSyntaxError } from "@thomasfosterau/effect-parse";
import * as Result from "effect/Result";
import { findChildren, getAttr, parseXmlResult, tokenizerError, type XmlElement } from "./xml.ts";
import {
  type ContentTypes,
  contentTypesOf,
  decodePartName,
  partKey,
  typeOfPart,
} from "./contentTypes.ts";
import { isCompoundFile } from "./compoundFile.ts";
import { decodePart } from "./decodePart.ts";
import { decryptPackage } from "./encryption.ts";
import { type FlatPart, flatParts, isFlatPackage } from "./flat.ts";
import { OpcError } from "./opcError.ts";
import { resolvedLimits, ZipError, type ZipLimits, ZipReader } from "../../zip/archive.ts";

/** A resolved relationship from a `.rels` file. */
export interface Relationship {
  readonly id: string;
  readonly type: string;
  /** Package-absolute target path (leading slash stripped), or the URI of an external target. */
  readonly target: string;
  /** True for `TargetMode="External"` (hyperlink URLs and the like). */
  readonly external: boolean;
}

/** Resolve a relationship target against the base directory of its source part. */
export const resolveTarget = (baseDir: string, target: string): string => {
  const decoded = decodePartName(target.split("#")[0]!);
  if (decoded.startsWith("/")) return decoded.substring(1);
  const segments = [...baseDir.split("/").filter((part) => part !== ""), ...decoded.split("/")];
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "..") resolved.pop();
    else if (segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
};

const dirOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.substring(0, slash);
};

const fileOf = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? path : path.substring(slash + 1);
};

/** The name of the relationships part of the part `partPath` (`""` for the package itself). */
export const relsPartOf = (partPath: string): string => {
  const dir = dirOf(partPath);
  return (dir ? dir + "/" : "") + "_rels/" + fileOf(partPath) + ".rels";
};

/**
 * A part whose XML is malformed, with the parser's positioned error; its
 * `cause` is effect-xml's tagged error when the tokenizer found the fault.
 */
export class XmlPartError extends Error {
  readonly part: string;
  readonly failure: XmlSyntaxError.ParseError<string>;

  constructor(part: string, failure: XmlSyntaxError.ParseError<string>) {
    super(`malformed XML in /${part}: ${failure.message}`, {
      cause: Option.getOrUndefined(tokenizerError(failure)),
    });
    this.part = part;
    this.failure = failure;
  }
}

/** A flat package's parts, which the input is as large as: nothing in it is inflated. */
const readFlat = (data: Uint8Array, limits: ZipLimits): ReadonlyMap<string, FlatPart> => {
  const { maxEntries, maxTotalSize } = resolvedLimits(limits);
  if (data.length > maxTotalSize)
    throw new ZipError("LimitExceeded", `the file exceeds the ${maxTotalSize}-byte total limit`);
  const root = parseXmlResult(decodePart(data));
  if (Result.isFailure(root)) throw new XmlPartError("", root.failure);
  const parts = flatParts(root.success);
  if (parts.size > maxEntries) throw new ZipError("LimitExceeded", `more than ${maxEntries} parts`);
  return parts;
};

/**
 * A read-only view over an OPC package. Parts are inflated lazily, one at a
 * time when first read, within {@link ZipLimits}; part names match
 * case-insensitively, as OPC requires.
 */
export class OpcReader {
  /** The package, where it is a zip. */
  private readonly zip: Option.Option<ZipReader>;
  /** The relationships already read, by the part they belong to. */
  private readonly relationships = new Map<string, ReadonlyArray<Relationship>>();
  /** `[Content_Types].xml`, once read (no types when the package has none). */
  private contentTypes: Option.Option<ContentTypes> = Option.none();

  /** The parts of a package that is one XML file, not a zip. */
  private readonly flat: Option.Option<ReadonlyMap<string, FlatPart>>;

  /** `password` opens a protected package. */
  constructor(
    source: Uint8Array,
    limits: ZipLimits = {},
    password: Option.Option<Redacted.Redacted> = Option.none(),
  ) {
    const data = isCompoundFile(source) ? decryptPackage(source, password) : source;
    const isFlat = isFlatPackage(data);
    this.flat = isFlat ? Option.some(readFlat(data, limits)) : Option.none();
    this.zip = isFlat ? Option.none() : Option.some(new ZipReader(data, limits));
  }

  /** A part of a flat package; none if it is absent, or the package a zip. */
  private flatPart(path: string): Option.Option<FlatPart> {
    return Option.flatMap(this.flat, (parts) => Option.fromUndefinedOr(parts.get(partKey(path))));
  }

  /** The raw bytes of a part, or none if absent, or XML in a flat package. */
  bytes(path: string): Option.Option<Uint8Array> {
    if (Option.isSome(this.flat)) return Option.flatMap(this.flatPart(path), ({ bytes }) => bytes);
    return Option.flatMap(this.zip, (zip) => zip.bytes(partKey(path)));
  }

  /**
   * Inflate several parts in one pass over the zip's directory, so reading
   * each later costs a lookup. Reading a part alone walks the whole directory
   * (a deck with hundreds of slides reads thousands of parts), so a reader
   * that knows its parts up front names them here. Parts that are absent or
   * already read are skipped; the limits apply as for {@link OpcReader.bytes}.
   */
  prefetch(paths: ReadonlyArray<string>): void {
    if (Option.isSome(this.zip)) this.zip.value.prefetch(paths.map(partKey));
  }

  /** The text of a part (UTF-8 or UTF-16, by BOM or declaration), or none if absent. */
  text(path: string): Option.Option<string> {
    return Option.map(this.bytes(path), decodePart);
  }

  /**
   * A part parsed as XML, or none if absent; malformed XML throws an
   * {@link XmlPartError}. `fastContentOf` names an element whose content is
   * read by the fast scanner (see `parseXmlResult`).
   */
  xml(path: string, fastContentOf?: string): Option.Option<XmlElement> {
    const flat = Option.flatMap(this.flatPart(path), ({ root }) => root);
    if (Option.isSome(flat)) return flat;
    return Option.map(this.text(path), (text) => {
      const result = parseXmlResult(text, fastContentOf);
      if (Result.isFailure(result)) throw new XmlPartError(path.replace(/^\//, ""), result.failure);
      return result.success;
    });
  }

  /** The relationships declared for the given part (resolved to absolute paths). */
  rels(partPath: string): ReadonlyArray<Relationship> {
    const known = this.relationships.get(partPath);
    if (known !== undefined) return known;
    const read = this.readRels(partPath);
    this.relationships.set(partPath, read);
    return read;
  }

  private readRels(partPath: string): ReadonlyArray<Relationship> {
    const dir = dirOf(partPath);
    const root = this.xml(relsPartOf(partPath));
    if (Option.isNone(root)) return [];
    return findChildren(root.value, "Relationship").map((child) => {
      const target = getAttr(child, "Target") ?? "";
      // External targets (hyperlink URLs, etc.) are absolute - never resolve them.
      const external = getAttr(child, "TargetMode") === "External";
      return {
        id: getAttr(child, "Id") ?? "",
        type: getAttr(child, "Type") ?? "",
        target: external ? target : resolveTarget(dir, target),
        external,
      };
    });
  }

  /** Resolve the single root-relationship target whose type ends with `suffix`. */
  rootTarget(suffix: string, fallback: string): string {
    const rootRels = this.rels(""); // "_rels/.rels"
    return (
      rootRels.find((rootRel) => !rootRel.external && rootRel.type.endsWith(suffix))?.target ??
      fallback
    );
  }

  /**
   * A part's content type from `[Content_Types].xml` (an Override for the part,
   * else the Default for its extension); none if the package declares none.
   */
  contentType(path: string): Option.Option<string> {
    if (Option.isSome(this.flat)) return Option.map(this.flatPart(path), ({ type }) => type);
    const types = Option.getOrElse(this.contentTypes, () =>
      Option.match(this.xml("[Content_Types].xml"), {
        onNone: () => ({ defaults: new Map(), overrides: new Map() }),
        onSome: contentTypesOf,
      }),
    );
    this.contentTypes = Option.some(types);
    return typeOfPart(types, path);
  }

  /**
   * Fail with a "WrongPackageType" OpcError when the main part's declared
   * content type isn't one of `accepted` (e.g. a .xlsx given to the DOCX
   * reader). Packages without `[Content_Types].xml` are not checked.
   */
  expectMainPart(path: string, format: string, accepted: ReadonlyArray<string>): void {
    if (Option.isNone(this.flat) && Option.isNone(this.text("[Content_Types].xml"))) return;
    const type = this.contentType(path);
    if (!Option.exists(type, (text) => accepted.includes(text))) {
      throw new OpcError(
        "WrongPackageType",
        `not a ${format} package: main part /${path} has content type "${Option.getOrElse(type, () => "none")}"`,
      );
    }
  }
}

/** What a reader reports of the macros of the main part whose relationships these are: none is read, or run. */
export const macrosIn = (rels: ReadonlyArray<Relationship>): ReadonlyArray<string> =>
  rels.filter((rel) => rel.type.endsWith("/vbaProject")).map(() => "macros");

/** The standard XML declaration prefixed to every OOXML part. */
export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The OPC package-relationships namespace. */
export const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
/** The officeDocument relationships namespace. */
export const NS_REL_DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** The content-types namespace. */
export const NS_CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";

/** A part the format requires, parsed; `what` names it in the "MissingPart" error when it is absent. */
export const requiredXml = (pkg: OpcReader, path: string, what: string): XmlElement => {
  const root = pkg.xml(path);
  if (Option.isNone(root)) throw new OpcError("MissingPart", `missing ${what} part: ${path}`);
  return root.value;
};
