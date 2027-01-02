/**
 * Opening a PDF file: the cross-reference machinery (ISO 32000-2 §7.5).
 *
 * `PdfFile.open` reads the trailer and the cross-reference chain from the end
 * of the file - classic `xref` tables, cross-reference streams, hybrid files
 * (`/XRefStm`) and incremental updates (`/Prev`) - and then serves indirect
 * objects on demand, including objects packed into object streams. Objects are
 * parsed lazily and cached.
 *
 * Damaged files are common, so when the cross-reference data is missing or
 * points at the wrong place, the file is reconstructed by scanning for
 * `n g obj` headers and `trailer` dictionaries, the way viewers do.
 *
 * The strings and streams of an encrypted file are decrypted when its password
 * is given or is empty. Without it the file still opens when its structure is
 * readable, but says why it is `locked`.
 */

import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as Redacted from "effect/Redacted";
import { type Decoded, decodeFilters } from "./filters.ts";
import {
  attemptRepairable,
  resolvePdfLimits,
  isLimitError,
  type PdfLimits,
  type ResolvedPdfLimits,
} from "./limits.ts";
import {
  type PdfArray,
  type PdfDict,
  type PdfObject,
  type PdfRef,
  type PdfStream,
  dictOf,
  isArray,
  isDict,
  isName,
  isRef,
  isStream,
  isString,
  pdfDict,
} from "./objects.ts";
import {
  Lexer,
  Parser,
  PdfSyntaxError,
  ascii,
  indexOf,
  isKeyword,
  isWhitespace,
  lastIndexOf,
} from "./parser.ts";
import { type Decrypt, makeDecrypt } from "./security.ts";
import { PdfEncryptedError } from "./encrypted.ts";

/** Where an indirect object lives. */
export type XrefEntry =
  | { readonly _tag: "Offset"; readonly offset: number; readonly gen: number }
  | { readonly _tag: "Compressed"; readonly stream: number; readonly index: number }
  | { readonly _tag: "Free" };

/** A page of the document, with its inherited attributes resolved. */
export interface PdfPage {
  /** The page dictionary. */
  readonly dict: PdfDict;
  /** The page's indirect reference, when it has one. */
  readonly ref: Option.Option<PdfRef>;
  /** The (possibly inherited) resource dictionary. */
  readonly resources: PdfDict;
  /** The (possibly inherited) media box `[llx lly urx ury]`. */
  readonly mediaBox: readonly [number, number, number, number];
  /** The (possibly inherited) rotation, in degrees. */
  readonly rotate: number;
}

const STARTXREF = ascii("startxref");
const TRAILER = ascii("trailer");
const OBJ = ascii("obj");

const DEFAULT_MEDIA_BOX = [0, 0, 612, 792] as const;

/** A merged cross-reference table and the trailer that goes with it. */
interface XrefChain {
  xref: Map<number, XrefEntry>;
  trailer: PdfDict;
}

/** One cross-reference section (a table or a stream) and its trailer. */
interface XrefSection {
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
}

/** Whether a byte is an ASCII digit. */
const isDigit = (code?: number): boolean => code !== undefined && code >= 0x30 && code <= 0x39;

/** An indirect object definition (`12 0 obj`) at the start of a line, within the first KiB. */
const OBJECT_START = /(?:^|[\r\n])\s*\d+\s+\d+\s+obj\b/;

/**
 * Whether the first KiB of `bytes` holds an indirect object definition
 * (`12 0 obj`) at the start of a line: a PDF without its `%PDF-` header that
 * `PdfFile.open` still reads, as pdf.js does. `detect`'s PDF sniffer
 * asks the same.
 */
export const opensWithObject = (bytes: Uint8Array): boolean =>
  OBJECT_START.test(String.fromCharCode(...bytes.subarray(0, 1024)));

/** A parsed PDF file. */
export class PdfFile {
  /** The header version (`1.7`), or the catalog's `/Version` when that is later. */
  readonly version: string;
  /** The (merged) trailer dictionary. */
  readonly trailer: PdfDict;
  /** Whether the cross-reference data had to be rebuilt by scanning the file. */
  readonly repaired: boolean;

  private xref: Map<number, XrefEntry>;
  private readonly cache = new Map<number, PdfObject>();
  private readonly objectStreams = new Map<number, Map<number, PdfObject>>();
  private readonly loading = new Set<number>();
  private rebuilt: XrefChain | undefined;
  private readonly password: string;
  private security: Option.Option<Result.Result<Decrypt, string>> = Option.none();
  /** The object `/Encrypt` is in, whose own strings are not encrypted. */
  private encryptNumber = -1;
  /** The limits the file was opened with, the ones left out filled in. */
  readonly limits: ResolvedPdfLimits;
  /** The bytes streams have decoded to so far, image data aside. */
  private decoded = 0;

  readonly bytes: Uint8Array;

  private constructor(bytes: Uint8Array, limits: PdfLimits, password: string) {
    this.bytes = bytes;
    this.password = password;
    this.limits = resolvePdfLimits(limits);
    const header = indexOf(bytes.subarray(0, 1024), ascii("%PDF-"));
    const vm =
      header >= 0
        ? /^(\d\.\d)/.exec(String.fromCharCode(...bytes.subarray(header + 5, header + 8)))
        : null;
    let version = vm?.[1] ?? "1.4";

    // A damaged or missing cross-reference chain is rebuilt by scanning.
    const chain = attemptRepairable(() => {
      const read = this.readXrefChain();
      this.xref = read.xref;
      this.unlock(read.trailer);
      if (!isDict(this.resolve(read.trailer.entries.get("Root"))))
        throw new PdfSyntaxError({ reason: "no document catalog", offset: 0 });
      return read;
    });
    const { xref, trailer, repaired } = Result.match(chain, {
      onSuccess: (read) => ({ ...read, repaired: false }),
      onFailure: () => {
        const rebuilt = this.rebuild();
        this.cache.clear();
        this.objectStreams.clear();
        return { ...rebuilt, repaired: true };
      },
    });
    this.xref = xref;
    this.trailer = trailer;
    this.repaired = repaired;
    if (!isDict(this.resolve(trailer.entries.get("Root")))) {
      // the catalog may be in an object stream, which is encrypted
      if (Option.isSome(this.locked))
        throw new PdfEncryptedError({ operation: "open", reason: this.locked });
      throw new PdfSyntaxError({ reason: "not a PDF file: no document catalog found", offset: 0 });
    }
    const catalogVersion = this.resolve(this.catalog.entries.get("Version"));
    if (
      isName(catalogVersion) &&
      /^\d\.\d$/.test(catalogVersion.name) &&
      catalogVersion.name > version
    ) {
      version = catalogVersion.name;
    }
    this.version = version;
  }

  /**
   * Open a PDF from its bytes. Throws `PdfSyntaxError` if it is not a readable
   * PDF, and `PdfFilterError` if a stream it needs decodes past `limits`.
   *
   * `password` is the user's or the owner's password of an encrypted file.
   * Most open without one, as they are only marked as not to be printed or
   * copied from. One that doesn't open is `locked`, or throws
   * `PdfEncryptedError` when its structure is encrypted as well.
   */
  static open(
    bytes: Uint8Array,
    limits: PdfLimits = {},
    password: Redacted.Redacted = Redacted.make(""),
  ): PdfFile {
    // A file without its header is still read when an object definition
    // starts it (as pdf.js does): the catalog check that follows
    // rejects anything that isn't a PDF after all.
    if (indexOf(bytes.subarray(0, 1024), ascii("%PDF-")) < 0 && !opensWithObject(bytes)) {
      throw new PdfSyntaxError({ reason: "not a PDF file: missing %PDF- header", offset: 0 });
    }
    return new PdfFile(bytes, limits, Redacted.value(password));
  }

  /** Whether the file is encrypted; its strings and streams are readable unless it is {@link locked}. */
  get encrypted(): boolean {
    return this.trailer.entries.has("Encrypt");
  }

  /** Why an encrypted file's strings and streams can't be read; `none` when they can. */
  get locked(): Option.Option<string> {
    return Option.flatMap(this.security, Result.getFailure);
  }

  /** Find the key of a file that is encrypted. What was read before is forgotten, as it was not decrypted. */
  private unlock(trailer: PdfDict): void {
    // rebuilding a file already opened: its key is known
    if (Option.exists(this.security, Result.isSuccess)) return;
    const entry = trailer.entries.get("Encrypt");
    const encrypt = this.resolve(entry);
    if (!isDict(encrypt)) return;
    if (isRef(entry)) this.encryptNumber = entry.num;
    const ids = this.resolve(trailer.entries.get("ID"));
    const id = isArray(ids) ? this.resolve(ids.items[0]) : null;
    this.security = Option.some(
      makeDecrypt(encrypt, isString(id) ? id.bytes : new Uint8Array(0), this.password, (object) =>
        this.resolve(object),
      ),
    );
    this.cache.clear();
    this.objectStreams.clear();
  }

  /** The document catalog (`/Root`). */
  get catalog(): PdfDict {
    // the constructor refuses (or repairs) a file whose `/Root` does not
    // resolve to a dictionary, and the trailer never changes after it
    const root = this.resolve(this.trailer.entries.get("Root"));
    if (!isDict(root)) throw new PdfSyntaxError({ reason: "no document catalog", offset: 0 });
    return root;
  }

  /** The document information dictionary (`/Info`), if any. */
  get info(): Option.Option<PdfDict> {
    const info = this.resolve(this.trailer.entries.get("Info"));
    return isDict(info) ? Option.some(info) : Option.none();
  }

  /** The numbers of every object in the cross-reference data (free entries excluded). */
  objectNumbers(): number[] {
    return Array.sort(
      globalThis.Array.from(this.xref.entries())
        .filter(([, xrefEntry]) => !Predicate.isTagged(xrefEntry, "Free"))
        .map(([count]) => count),
      Order.Number,
    );
  }

  /** Where an object lives, according to the cross-reference data. */
  entry(num: number): Option.Option<XrefEntry> {
    return Option.fromUndefinedOr(this.xref.get(num));
  }

  // ==========================================================================
  // Objects
  // ==========================================================================

  /** Fetch indirect object `num` (`null` when it does not exist, as the spec says). */
  get(num: number): PdfObject {
    const cached = this.cache.get(num);
    if (cached !== undefined) return cached;
    if (this.loading.has(num)) return null; // a reference cycle through /Length
    this.loading.add(num);
    const loaded = Result.try(() => {
      let object = this.load(num, this.xref);
      if (object === undefined && !this.repaired && this.xref.get(num)?._tag === "Offset") {
        // the table points at the wrong place: look the object up by scanning
        this.rebuilt ??= this.rebuild();
        object = this.load(num, this.rebuilt.xref);
      }
      const value = object ?? null;
      this.cache.set(num, value);
      return value;
    });
    this.loading.delete(num);
    // a failure still propagates to the caller, as before, once the guard is released
    if (Result.isFailure(loaded)) throw loaded.failure;
    return loaded.success;
  }

  /** Follow references until a direct object; `null` when there is none, as the spec says. */
  resolve(options?: PdfObject): PdfObject {
    let item = options ?? null;
    for (let hops = 0; isRef(item) && hops < 32; hops++) item = this.get(item.num);
    return isRef(item) ? null : item;
  }

  /** A dictionary entry, dereferenced; an absent entry is `null`, which the spec makes equivalent. */
  lookup(dict: PdfDict, key: string): PdfObject {
    return this.resolve(dict.entries.get(key));
  }

  /** A dictionary entry that is (or refers to) a dictionary, or a stream's dictionary. */
  lookupDict(dict: PdfDict, key: string): Option.Option<PdfDict> {
    return dictOf(this.lookup(dict, key));
  }

  /** A dictionary entry that is (or refers to) an array. */
  lookupArray(dict: PdfDict, key: string): Option.Option<PdfArray> {
    const lookupResult = this.lookup(dict, key);
    return isArray(lookupResult) ? Option.some(lookupResult) : Option.none();
  }

  /** A dictionary entry that is (or refers to) a number. */
  lookupNumber(dict: PdfDict, key: string): Option.Option<number> {
    const lookupResult = this.lookup(dict, key);
    return Predicate.isNumber(lookupResult) ? Option.some(lookupResult) : Option.none();
  }

  /** A dictionary entry that is (or refers to) a name. */
  lookupName(dict: PdfDict, key: string): Option.Option<string> {
    const lookupResult = this.lookup(dict, key);
    return isName(lookupResult) ? Option.some(lookupResult.name) : Option.none();
  }

  /**
   * Decode a stream's data through its filters. What it decodes to counts
   * towards the file's {@link PdfLimits}.
   */
  decode(stream: PdfStream): Decoded {
    return this.decodeWithin(stream, (options) => this.resolve(options));
  }

  /**
   * {@link decode} for an image's data, which counts towards no total: images
   * are read one at a time, and a long scanned file holds gigabytes of them.
   */
  decodeImage(stream: PdfStream): Decoded {
    return decodeFilters(stream.dict, stream.data, (options) => this.resolve(options), this.limits);
  }

  private decodeWithin(stream: PdfStream, resolve: (o?: PdfObject) => PdfObject): Decoded {
    const { maxStreamSize, maxTotalSize } = this.limits;
    const decoded = decodeFilters(stream.dict, stream.data, resolve, {
      ...this.limits,
      maxStreamSize: Math.min(maxStreamSize, maxTotalSize - this.decoded),
    });
    // data with no filter is the file's own bytes
    if (decoded.data !== stream.data) this.decoded += decoded.data.length;
    return decoded;
  }

  private load(num: number, xref: Map<number, XrefEntry>): PdfObject | undefined {
    const xrefEntry = xref.get(num);
    if (xrefEntry === undefined) return undefined;
    if (Predicate.isTagged(xrefEntry, "Compressed"))
      return this.loadCompressed(xrefEntry.stream, num);
    if (!Predicate.isTagged(xrefEntry, "Offset")) return undefined;
    return Result.getOrElse(
      attemptRepairable(() => {
        const parser = this.parserAt(xrefEntry.offset);
        const obj = parser.indirect();
        if (obj.num !== num) return undefined;
        const decrypt = Option.flatMap(this.security, Result.getSuccess);
        return Option.isSome(decrypt) && num !== this.encryptNumber
          ? decrypt.value(obj.object, num, obj.gen)
          : obj.object;
      }),
      () => undefined,
    );
  }

  private parserAt(offset: number): Parser {
    return new Parser(new Lexer(this.bytes, offset), (length) => {
      const resolveResult = this.resolve(length);
      return Predicate.isNumber(resolveResult) ? Option.some(resolveResult) : Option.none();
    });
  }

  /** An object from an object stream (members are found by number; the entry's index is only a hint). */
  private loadCompressed(streamNum: number, num: number): PdfObject | undefined {
    const cached = this.objectStreams.get(streamNum);
    if (cached !== undefined) return cached.get(num);
    const objects = new Map<number, PdfObject>();
    this.objectStreams.set(streamNum, objects);
    const stream = this.get(streamNum);
    if (isStream(stream)) {
      const members = Result.try(() => {
        const orElse = Option.getOrElse(this.lookupNumber(stream.dict, "N"), () => 0);
        const first = Option.getOrElse(this.lookupNumber(stream.dict, "First"), () => 0);
        const data = this.decode(stream).data;
        const header = new Parser(new Lexer(data));
        const offsets: Array<[number, number]> = [];
        for (let index = 0; index < orElse; index++) {
          const objNum = header.object();
          const offset = header.object();
          if (!Predicate.isNumber(objNum) || !Predicate.isNumber(offset)) break;
          offsets.push([objNum, offset]);
        }
        for (const [objNum, offset] of offsets) {
          // skip an unreadable member
          Result.try(() => {
            objects.set(objNum, new Parser(new Lexer(data, first + offset)).object());
          });
        }
      });
      // an undecodable object stream yields no objects, but one past the limits fails every time
      if (Result.isFailure(members) && isLimitError(members.failure)) {
        this.objectStreams.delete(streamNum);
        throw members.failure;
      }
    }
    return objects.get(num);
  }

  // ==========================================================================
  // Cross-reference chain
  // ==========================================================================

  private readXrefChain(): XrefChain {
    const bytes = this.bytes;
    const at = lastIndexOf(bytes, STARTXREF, bytes.length);
    if (at < 0) throw new PdfSyntaxError({ reason: "no startxref", offset: bytes.length });
    const offsetValue = new Parser(new Lexer(bytes, at + STARTXREF.length)).object();
    if (!Predicate.isNumber(offsetValue))
      throw new PdfSyntaxError({ reason: "startxref is not a number", offset: at });

    const xref = new Map<number, XrefEntry>();
    const trailers: PdfDict[] = [];
    const visited = new Set<number>();
    const pending = [offsetValue];
    while (Array.isReadonlyArrayNonEmpty(pending)) {
      const offset = pending.shift()!;
      if (visited.has(offset) || offset < 0 || offset >= bytes.length) continue;
      visited.add(offset);
      const section = this.readXrefSection(offset);
      for (const [num, entry] of section.entries) if (!xref.has(num)) xref.set(num, entry);
      trailers.push(section.trailer);
      const stm = section.trailer.entries.get("XRefStm");
      if (Predicate.isNumber(stm)) {
        // hybrid file: the stream's entries come before the previous section's
        if (!visited.has(stm)) {
          visited.add(stm);
          // a broken hybrid stream: the table alone may still be enough
          attemptRepairable(() => {
            const extra = this.readXrefSection(stm);
            for (const [num, entry] of extra.entries) if (!xref.has(num)) xref.set(num, entry);
          });
        }
      }
      const prev = section.trailer.entries.get("Prev");
      if (Predicate.isNumber(prev)) pending.push(prev);
    }
    return { xref, trailer: mergeTrailers(trailers) };
  }

  private readXrefSection(offset: number): XrefSection {
    const lexer = new Lexer(this.bytes, offset);
    const save = lexer.pos;
    const first = lexer.next();
    if (first.kind === "keyword" && first.word === "xref") return this.readXrefTable(lexer);
    lexer.pos = save;
    return this.readXrefStream(offset);
  }

  private readXrefTable(lexer: Lexer): XrefSection {
    const entries = new Map<number, XrefEntry>();
    const parser = new Parser(lexer);
    for (;;) {
      const startTok = parser.item();
      if (isKeyword(startTok) && startTok.word === "trailer") break;
      const countTok = parser.item();
      if (!Predicate.isNumber(startTok) || !Predicate.isNumber(countTok)) {
        throw new PdfSyntaxError({ reason: "malformed xref subsection", offset: lexer.pos });
      }
      let start = startTok;
      for (let index = 0; index < countTok; index++) {
        const offset = parser.item();
        const gen = parser.item();
        const type = parser.item();
        if (!Predicate.isNumber(offset) || !Predicate.isNumber(gen) || !isKeyword(type)) {
          throw new PdfSyntaxError({ reason: "malformed xref entry", offset: lexer.pos });
        }
        // a common writer bug numbers the first subsection from 1 instead of 0
        if (index === 0 && start === 1 && offset === 0 && gen === 65535 && type.word === "f")
          start = 0;
        const num = start + index;
        if (entries.has(num)) continue;
        entries.set(
          num,
          type.word === "n" && offset > 0 ? { _tag: "Offset", offset, gen } : { _tag: "Free" },
        );
      }
    }
    const trailer = parser.object();
    if (!isDict(trailer))
      throw new PdfSyntaxError({ reason: "trailer is not a dictionary", offset: lexer.pos });
    return { entries, trailer };
  }

  private readXrefStream(offset: number): XrefSection {
    const { object } = this.parserAt(offset).indirect();
    if (!isStream(object) || !isName(object.dict.entries.get("Type"), "XRef")) {
      throw new PdfSyntaxError({ reason: "expected an xref table or stream", offset: offset });
    }
    const dict = object.dict;
    const writer = dict.entries.get("W");
    if (!isArray(writer) || writer.items.length < 3)
      throw new PdfSyntaxError({ reason: "xref stream without /W", offset: offset });
    const widths = writer.items.map((item) => (Predicate.isNumber(item) ? item : 0));
    const sizeEntry = dict.entries.get("Size");
    const size = Predicate.isNumber(sizeEntry) ? sizeEntry : 0;
    const indexObj = dict.entries.get("Index");
    const index = isArray(indexObj)
      ? indexObj.items.map((item) => (Predicate.isNumber(item) ? item : 0))
      : [0, size];
    const { data } = this.decodeWithin(object, (options) => options ?? null);
    const rowLength = widths[0]! + widths[1]! + widths[2]!;
    // rows of no width would never run out
    if (rowLength <= 0)
      throw new PdfSyntaxError({ reason: "xref stream with empty /W", offset: offset });
    const field = (pos: number, width: number): number => {
      let value = 0;
      for (let position = 0; position < width; position++)
        value = value * 256 + data[pos + position]!;
      return value;
    };
    const entries = new Map<number, XrefEntry>();
    let pos = 0;
    for (let step = 0; step + 1 < index.length; step += 2) {
      const start = index[step]!;
      const count = index[step + 1]!;
      for (
        let position = 0;
        position < count && pos + rowLength <= data.length;
        position++, pos += rowLength
      ) {
        const type = widths[0] === 0 ? 1 : field(pos, widths[0]!);
        const f2 = field(pos + widths[0]!, widths[1]!);
        const f3 = field(pos + widths[0]! + widths[1]!, widths[2]!);
        const num = start + position;
        if (entries.has(num)) continue;
        if (type === 1) entries.set(num, { _tag: "Offset", offset: f2, gen: f3 });
        else if (type === 2) entries.set(num, { _tag: "Compressed", stream: f2, index: f3 });
        else entries.set(num, { _tag: "Free" });
      }
    }
    return { entries, trailer: dict };
  }

  // ==========================================================================
  // Reconstruction
  // ==========================================================================

  /** Rebuild the cross-reference data by scanning the whole file. */
  private rebuild(): XrefChain {
    const bytes = this.bytes;
    const defined = plainDefinitions(bytes);
    const xref = new Map<number, XrefEntry>(defined);

    const previous = this.xref;
    this.xref = xref;
    this.cache.clear();
    this.objectStreams.clear();

    const trailers: Array<{ readonly offset: number; readonly dict: PdfDict }> = [];
    for (
      let at = indexOf(bytes, TRAILER);
      at >= 0;
      at = indexOf(bytes, TRAILER, at + TRAILER.length)
    ) {
      // not a trailer after all
      Result.try(() => {
        const objectResult = new Parser(new Lexer(bytes, at + TRAILER.length)).object();
        if (isDict(objectResult)) trailers.push({ offset: at, dict: objectResult });
      });
    }
    // object streams, and xref streams' trailer dictionaries
    const packed: number[] = [];
    for (const [num, { offset }] of defined) {
      const options = this.get(num);
      if (!isStream(options)) continue;
      if (isName(options.dict.entries.get("Type"), "ObjStm")) packed.push(num);
      else if (isName(options.dict.entries.get("Type"), "XRef"))
        trailers.push({ offset, dict: options.dict });
    }
    let trailer = mergeTrailers(newestFirst(trailers));
    // object streams are encrypted, unlike those of the cross-reference data
    this.unlock(trailer);
    // Members of object streams. An incremental update may move an object into
    // an object stream (or out of one), so of an object's definitions, plain or
    // packed, the last in the file wins; a member is where its stream is.
    const members = new Map<number, { readonly offset: number; readonly entry: XrefEntry }>();
    for (const num of packed) {
      const offset = defined.get(num)?.offset ?? 0;
      this.packedIn(num).forEach((member, index) => {
        const newest = members.get(member) ?? defined.get(member);
        if (newest === undefined || newest.offset < offset)
          members.set(member, { offset, entry: { _tag: "Compressed", stream: num, index } });
      });
    }
    for (const [num, { entry }] of members) xref.set(num, entry);
    // objects read so far may be older definitions
    this.cache.clear();
    this.objectStreams.clear();

    if (!isDict(this.resolve(trailer.entries.get("Root")))) {
      // find the catalog ourselves
      for (const [num] of xref) {
        const options = this.get(num);
        if (isDict(options) && isName(options.entries.get("Type"), "Catalog")) {
          const entries = new Map(trailer.entries);
          entries.set("Root", { _tag: "Ref", num, gen: 0 });
          trailer = pdfDict(entries);
          break;
        }
      }
    }
    this.xref = previous;
    this.cache.clear();
    return { xref, trailer };
  }

  /** The numbers of the objects in object stream `num`, up to where it can't be read. */
  private packedIn(num: number): ReadonlyArray<number> {
    const stream = this.get(num);
    const members: number[] = [];
    if (!isStream(stream)) return members;
    // skip an undecodable object stream
    attemptRepairable(() => {
      const count = stream.dict.entries.get("N");
      const header = new Parser(new Lexer(this.decode(stream).data));
      for (let index = 0; index < (Predicate.isNumber(count) ? count : 0); index++) {
        const member = header.object();
        header.object();
        if (Predicate.isNumber(member)) members.push(member);
      }
    });
    return members;
  }

  // ==========================================================================
  // Pages
  // ==========================================================================

  /** The document's pages, in order, with inherited attributes resolved. */
  pages(): PdfPage[] {
    const out: PdfPage[] = [];
    const visited = new Set<PdfDict>();
    const walk = (
      node: PdfObject,
      inherited: {
        resources: Option.Option<PdfDict>;
        mediaBox: Option.Option<PdfObject>;
        rotate: Option.Option<number>;
      },
      depth: number,
    ): void => {
      const found = dictOf(this.resolve(node));
      if (Option.isNone(found) || visited.has(found.value) || depth > 64) return;
      const dict = found.value;
      visited.add(dict);
      const resources = Option.orElse(
        this.lookupDict(dict, "Resources"),
        () => inherited.resources,
      );
      const mediaBox = Option.orElse(
        Option.fromNullishOr(dict.entries.get("MediaBox")),
        () => inherited.mediaBox,
      );
      const rotate = Option.orElse(this.lookupNumber(dict, "Rotate"), () => inherited.rotate);
      const kids = this.lookupArray(dict, "Kids");
      const type = this.lookupName(dict, "Type");
      const isNode = Option.match(type, {
        onNone: () => Option.isSome(kids),
        onSome: (name) => name === "Pages" || (name !== "Page" && Option.isSome(kids)),
      });
      if (isNode) {
        for (const kid of Option.isSome(kids) ? kids.value.items : [])
          walk(kid, { resources, mediaBox, rotate }, depth + 1);
        return;
      }
      out.push({
        dict,
        ref: isRef(node) ? Option.some(node) : Option.none(),
        resources: Option.getOrElse(resources, () => pdfDict()),
        mediaBox: this.box(mediaBox),
        rotate: ((Option.getOrElse(rotate, () => 0) % 360) + 360) % 360,
      });
    };
    walk(
      this.catalog.entries.get("Pages") ?? null,
      { resources: Option.none(), mediaBox: Option.none(), rotate: Option.none() },
      0,
    );
    return out;
  }

  private box(option: Option.Option<PdfObject>): readonly [number, number, number, number] {
    const resolveResult = this.resolve(Option.getOrNull(option));
    if (!isArray(resolveResult) || resolveResult.items.length < 4) return DEFAULT_MEDIA_BOX;
    // at least four items, checked above
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = resolveResult.items.slice(0, 4).map((item) => {
      const node = this.resolve(item);
      return Predicate.isNumber(node) ? node : 0;
    });
    return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  }
}

/** What may come right after `obj`, and right before an object's number, besides white space. */
const AFTER_OBJ = new Set(ascii("<[/%("));
const BEFORE_NUMBER = new Set(ascii(">)]}"));

/** The whole number that is before `at`, with white space between the two, and where it starts. */
const numberBefore = (
  bytes: Uint8Array,
  at: number,
): Option.Option<{ readonly value: number; readonly start: number }> => {
  let end = at;
  while (end > 0 && isWhitespace(bytes[end - 1]!)) end--;
  let start = end;
  while (start > 0 && isDigit(bytes[start - 1])) start--;
  return end === at || start === end
    ? Option.none()
    : Option.some({ value: Number(String.fromCharCode(...bytes.subarray(start, end))), start });
};

/** Where each object is last defined on its own, by scanning the whole file for `n g obj`. */
const plainDefinitions = (
  bytes: Uint8Array,
): ReadonlyMap<number, Extract<XrefEntry, { readonly _tag: "Offset" }>> => {
  const defined = new Map<number, Extract<XrefEntry, { readonly _tag: "Offset" }>>();
  for (let at = indexOf(bytes, OBJ); at >= 0; at = indexOf(bytes, OBJ, at + 3)) {
    const after = bytes[at + 3];
    if (after !== undefined && !isWhitespace(after) && !AFTER_OBJ.has(after)) continue;
    const gen = numberBefore(bytes, at);
    const num = Option.flatMap(gen, ({ start }) => numberBefore(bytes, start));
    if (Option.isNone(gen) || Option.isNone(num)) continue;
    const { value, start: offset } = num.value;
    const before = bytes[offset - 1];
    if (before !== undefined && !isWhitespace(before) && !BEFORE_NUMBER.has(before)) continue;
    defined.set(value, { _tag: "Offset", offset, gen: gen.value.value }); // later definitions win
  }
  return defined;
};

/** Trailers by where they are in the file, the last first. */
const newestFirst = (
  trailers: ReadonlyArray<{ readonly offset: number; readonly dict: PdfDict }>,
): ReadonlyArray<PdfDict> =>
  Array.sort(
    trailers,
    Order.mapInput(
      Order.flip(Order.Number),
      (target: { readonly offset: number }) => target.offset,
    ),
  ).map((target) => target.dict);

/** Merge trailers, newest first: an older trailer only fills keys the newer ones lack. */
const mergeTrailers = (trailers: ReadonlyArray<PdfDict>): PdfDict => {
  const entries = new Map<string, PdfObject>();
  for (const trailer of trailers) {
    for (const [key, value] of trailer.entries) {
      if (
        key === "Prev" ||
        key === "XRefStm" ||
        key === "Type" ||
        key === "W" ||
        key === "Index" ||
        key === "Filter" ||
        key === "DecodeParms" ||
        key === "Length"
      )
        continue;
      if (!entries.has(key)) entries.set(key, value);
    }
  }
  return pdfDict(entries);
};
