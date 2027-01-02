/**
 * Open Packaging Conventions (OPC) helpers shared by the OOXML formats.
 *
 * An OOXML file (.xlsx/.docx/.pptx) is a ZIP of XML "parts" wired together by
 * relationship (`.rels`) files. These helpers read parts and resolve
 * relationships on the way in, and zip a set of parts on the way out.
 */

import * as Schema from "effect/Schema";
import * as MutableHashSet from "effect/MutableHashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import { strToU8, unzipSync, zipSync } from "fflate";
import type { ParseError as XmlSyntaxError } from "@thomasfosterau/effect-parse";
import * as Record from "effect/Record";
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
import { limitSetting, settingOr } from "../../io/settings.ts";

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
 * Zip-bomb limits for reading a package; any left out (or `none`) take the
 * {@link DEFAULT_OPC_LIMITS} value. The names and defaults match iWork's
 * `BundleLimits`, so every zip-based format is configured the same way.
 */
export const OpcLimits = Schema.Struct({
  /** The most entries the zip may list. Defaults to 10,000. */
  maxEntries: limitSetting,
  /** The largest uncompressed size of any one part read. Defaults to 256 MiB. */
  maxEntrySize: limitSetting,
  /** The most uncompressed bytes inflated for the parts read, in total. Defaults to 512 MiB. */
  maxTotalSize: limitSetting,
});
export type OpcLimits = typeof OpcLimits.Type;

/** {@link OpcLimits} with every limit filled in. */
export interface ResolvedOpcLimits {
  readonly maxEntries: number;
  readonly maxEntrySize: number;
  readonly maxTotalSize: number;
}

/** The default {@link OpcLimits}. */
export const DEFAULT_OPC_LIMITS: ResolvedOpcLimits = {
  maxEntries: 10_000,
  maxEntrySize: 256 * 1024 * 1024,
  maxTotalSize: 512 * 1024 * 1024,
};

/** Fill in every limit left out with its default. */
const resolveLimits = (limits: OpcLimits): ResolvedOpcLimits => ({
  maxEntries: settingOr(limits.maxEntries, DEFAULT_OPC_LIMITS.maxEntries),
  maxEntrySize: settingOr(limits.maxEntrySize, DEFAULT_OPC_LIMITS.maxEntrySize),
  maxTotalSize: settingOr(limits.maxTotalSize, DEFAULT_OPC_LIMITS.maxTotalSize),
});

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

interface Entry {
  readonly name: string;
  readonly originalSize: number;
}

/** The end-of-central-directory signature, `PK\x05\x06`. */
const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06];

/** How far from the end the end-of-central-directory record can start: its 22 bytes plus a comment of up to 64 KiB. */
const EOCD_SEARCH = 22 + 0xffff;

/** Whether `sig` is at offset `at` of `b`. */
const signatureAt = (bytes: Uint8Array, at: number, sig: ReadonlyArray<number>): boolean =>
  sig.every((value, index) => bytes[at + index] === value);

/**
 * What is wrong with a would-be package before unzipping it, if anything
 * fflate would only report as "invalid zip data": a zip whose end-of-central-
 * directory record is missing (a truncated or streamed archive).
 */
const containerProblem = (data: Uint8Array): Option.Option<OpcError> => {
  const tail = data.subarray(Math.max(0, data.length - EOCD_SEARCH));
  const hasEnd = tail.some((_, index) => signatureAt(tail, index, EOCD_SIGNATURE));
  return signatureAt(data, 0, [0x50, 0x4b]) && !hasEnd
    ? Option.some(
        new OpcError(
          "InvalidContainer",
          "a zip without its central directory (truncated, or written as a stream and never finished)",
        ),
      )
    : Option.none();
};

/**
 * A read-only view over an OPC package. Parts are inflated lazily, one at a
 * time when first read, within {@link OpcLimits}; part names match
 * case-insensitively, as OPC requires.
 */
export class OpcReader {
  private readonly entries = new Map<string, Entry>();
  private readonly cache = new Map<string, Uint8Array>();
  /** The relationships already read, by the part they belong to. */
  private readonly relationships = new Map<string, ReadonlyArray<Relationship>>();
  private readonly limits: ResolvedOpcLimits;
  private inflated = 0;
  /** `[Content_Types].xml`, once read (no types when the package has none). */
  private contentTypes: Option.Option<ContentTypes> = Option.none();

  private readonly data: Uint8Array;
  /** The parts of a package that is one XML file, not a zip. */
  private readonly flat: Option.Option<ReadonlyMap<string, FlatPart>>;

  /** `password` opens a protected package. */
  constructor(
    source: Uint8Array,
    limits: OpcLimits = {},
    password: Option.Option<Redacted.Redacted> = Option.none(),
  ) {
    const data = isCompoundFile(source) ? decryptPackage(source, password) : source;
    this.data = data;
    this.limits = resolveLimits(limits);
    this.flat = isFlatPackage(data) ? Option.some(this.readFlat(data)) : Option.none();
    if (Option.isSome(this.flat)) return;
    const notZip = containerProblem(data);
    if (Option.isSome(notZip)) throw notZip.value;
    // List the central directory without inflating anything. fflate reports
    // an unreadable archive only by throwing: it becomes the package's own
    // tagged kind, and an OpcError thrown from the filter stays as it is.
    const listed = Result.try({
      try: () =>
        unzipSync(data, {
          filter: (file) => {
            if (this.entries.size >= this.limits.maxEntries) {
              throw new OpcError(
                "LimitExceeded",
                `more than ${this.limits.maxEntries} zip entries`,
              );
            }
            this.entries.set(file.name.toLowerCase(), {
              name: file.name,
              originalSize: file.originalSize,
            });
            return false;
          },
        }),
      catch: (cause) =>
        cause instanceof OpcError
          ? cause
          : new OpcError("InvalidContainer", `not a readable zip: ${String(cause)}`),
    });
    if (Result.isFailure(listed)) throw listed.failure;
  }

  /** The package's part names (as stored in the zip). */
  get partNames(): ReadonlyArray<string> {
    return [...this.entries.values()].map((entry) => entry.name);
  }

  /** A flat package's parts, which the input is as large as: nothing in it is inflated. */
  private readFlat(data: Uint8Array): ReadonlyMap<string, FlatPart> {
    const { maxEntries, maxTotalSize } = this.limits;
    if (data.length > maxTotalSize)
      throw new OpcError("LimitExceeded", `the file exceeds the ${maxTotalSize}-byte total limit`);
    const root = parseXmlResult(decodePart(data));
    if (Result.isFailure(root)) throw new XmlPartError("", root.failure);
    const parts = flatParts(root.success);
    if (parts.size > maxEntries)
      throw new OpcError("LimitExceeded", `more than ${maxEntries} parts`);
    return parts;
  }

  /** A part of a flat package; none if it is absent, or the package a zip. */
  private flatPart(path: string): Option.Option<FlatPart> {
    return Option.flatMap(this.flat, (parts) => Option.fromUndefinedOr(parts.get(partKey(path))));
  }

  /** The raw bytes of a part, or none if absent, or XML in a flat package. */
  bytes(path: string): Option.Option<Uint8Array> {
    if (Option.isSome(this.flat)) return Option.flatMap(this.flatPart(path), ({ bytes }) => bytes);
    const key = partKey(path);
    const cached = this.cache.get(key);
    if (cached !== undefined) return Option.some(cached);
    const entry = this.entries.get(key);
    if (entry === undefined) return Option.none();
    // charge the declared size before inflating: fflate never inflates past it
    const { maxEntrySize, maxTotalSize } = this.limits;
    if (entry.originalSize > maxEntrySize) {
      throw new OpcError(
        "LimitExceeded",
        `${entry.name} is ${entry.originalSize} bytes uncompressed, over the ${maxEntrySize}-byte limit`,
      );
    }
    if (this.inflated + entry.originalSize > maxTotalSize) {
      throw new OpcError(
        "LimitExceeded",
        `the parts read exceed the ${maxTotalSize}-byte total limit`,
      );
    }
    const out = unzipSync(this.data, { filter: (file) => file.name === entry.name })[entry.name];
    if (out === undefined) return Option.none();
    this.inflated += entry.originalSize;
    this.cache.set(key, out);
    return Option.some(out);
  }

  /**
   * Inflate several parts in one pass over the zip's directory, so reading
   * each later costs a lookup. Reading a part alone walks the whole directory
   * (a deck with hundreds of slides reads thousands of parts), so a reader
   * that knows its parts up front names them here. Parts that are absent or
   * already read are skipped; the limits apply as for {@link OpcReader.bytes}.
   */
  prefetch(paths: ReadonlyArray<string>): void {
    if (Option.isSome(this.flat)) return;
    const wanted = MutableHashSet.fromIterable(paths.map(partKey));
    const { maxEntrySize, maxTotalSize } = this.limits;
    const found = unzipSync(this.data, {
      filter: (file) => {
        const key = file.name.toLowerCase();
        if (!MutableHashSet.has(wanted, key) || this.cache.has(key)) return false;
        if (file.originalSize > maxEntrySize) {
          throw new OpcError(
            "LimitExceeded",
            `${file.name} is ${file.originalSize} bytes uncompressed, over the ${maxEntrySize}-byte limit`,
          );
        }
        if (this.inflated + file.originalSize > maxTotalSize) {
          throw new OpcError(
            "LimitExceeded",
            `the parts read exceed the ${maxTotalSize}-byte total limit`,
          );
        }
        this.inflated += file.originalSize;
        return true;
      },
    });
    Record.toEntries(found).forEach(([name, data]) => this.cache.set(name.toLowerCase(), data));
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

/**
 * The fixed timestamp written into zips so output is byte-for-byte
 * deterministic: 1980-01-01 00:00, the DOS epoch. fflate encodes a zip
 * entry's DOS time from the date's *local* fields, so this is built from
 * local fields, afresh for each zip: the same fields in every time zone, even
 * when the zone changes while the program runs. (A fixed UTC instant, as this
 * once was, is 1979-12-31 west of UTC, which fflate refuses, failing every
 * OOXML write there, and a later hour east of it.)
 */
export const zipMtime = (): Date =>
  // oxlint-disable-next-line effect/use-clock-service -- a fixed epoch, not the current time
  new Date(1980, 0, 1, 0, 0, 0);

/** Zip a set of named parts into OPC package bytes. */
export const zipParts = (
  files: Record<string, string | Uint8Array>,
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Uint8Array => {
  const encoded: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) {
    encoded[path] = Predicate.isString(content) ? strToU8(content) : content;
  }
  return zipSync(encoded, { level, mtime: zipMtime() });
};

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
