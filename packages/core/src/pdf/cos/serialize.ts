/**
 * Writing PDF objects and files (ISO 32000-2 §7.3, §7.5).
 *
 * `serializeObject` renders one object; `PdfBuilder` assembles a whole file -
 * numbered indirect objects, a classic cross-reference table and a trailer -
 * and `rewritePdf` saves a `PdfFile` back out (with any edits made to its
 * objects), expanding object streams into plain objects.
 */

import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import type { PdfFile, XrefEntry } from "./file.ts";
import { flateEncode } from "./filters.ts";
import {
  type PdfObject,
  type PdfRef,
  type PdfStream,
  isName,
  isRef,
  isStream,
  latin1ToBytes,
  pdfArray,
  type PdfDictEntries,
  pdfDict,
  pdfName,
  pdfRef,
  pdfStream,
  pdfString,
} from "./objects.ts";
import { optionOf, settingOr } from "../../io/settings.ts";

const NAME_SAFE = /^[!-~]$/;
const NAME_ESCAPE = new Set("()<>[]{}/%#");

const formatNumber = (count: number): string => {
  if (!Number.isFinite(count)) return "0";
  if (Number.isInteger(count)) return String(count);
  const replaceText = count.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return replaceText === "-0" ? "0" : replaceText;
};

const formatName = (name: string): string => {
  let out = "/";
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code <= 0xff && NAME_SAFE.test(ch) && !NAME_ESCAPE.has(ch)) out += ch;
    else
      for (const bound of code <= 0xff ? [code] : new TextEncoder().encode(ch))
        out += "#" + bound.toString(16).padStart(2, "0").toUpperCase();
  }
  return out;
};

const formatString = (bytes: Uint8Array, hex: boolean): string => {
  if (hex) {
    let out = "<";
    for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
    return out + ">";
  }
  let out = "(";
  for (const byte of bytes) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += "\\" + String.fromCharCode(byte);
    else if (byte === 0x0d) out += "\\r";
    else if (byte === 0x0a) out += "\\n";
    else if (byte >= 0x20 && byte < 0x7f) out += String.fromCharCode(byte);
    else out += "\\" + byte.toString(8).padStart(3, "0");
  }
  return out + ")";
};

/** Render an object as PDF syntax. Streams render their dictionary and raw data. */
export const serializeObject = (options: PdfObject): Uint8Array => {
  const chunks: Uint8Array[] = [];
  let text = "";
  const flush = (): void => {
    if (text !== "") chunks.push(latin1ToBytes(text));
    text = "";
  };
  const writeArray = (items: ReadonlyArray<PdfObject>): void => {
    text += "[";
    items.forEach((item, index) => {
      if (index > 0) text += " ";
      write(item);
    });
    text += "]";
  };
  const writeDict = (entries: ReadonlyMap<string, PdfObject>): void => {
    text += "<<";
    for (const [key, value] of entries) {
      text += formatName(key) + " ";
      write(value);
      text += " ";
    }
    text += ">>";
  };
  const writeStream = (item: PdfStream): void => {
    const entries = new Map(item.dict.entries);
    entries.set("Length", item.data.length);
    writeDict(entries);
    text += "\nstream\n";
    flush();
    chunks.push(item.data);
    text += "\nendstream";
  };
  const write = (item: PdfObject): void => {
    if (item === null) text += "null";
    else if (Predicate.isBoolean(item)) text += item ? "true" : "false";
    else if (Predicate.isNumber(item)) text += formatNumber(item);
    else if (Predicate.isTagged(item, "Name")) text += formatName(item.name);
    else if (Predicate.isTagged(item, "String")) text += formatString(item.bytes, item.hex);
    else if (Predicate.isTagged(item, "Ref")) text += `${item.num} ${item.gen} R`;
    else if (Predicate.isTagged(item, "Array")) writeArray(item.items);
    else if (Predicate.isTagged(item, "Dict")) writeDict(item.entries);
    else if (Predicate.isTagged(item, "Stream")) writeStream(item);
  };
  write(options);
  flush();
  return concat(chunks);
};

const concat = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const out = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
};

/** A stream whose data is Flate-compressed (unless compression would not help). */
export const flateStream = (data: Uint8Array, entries: PdfDictEntries = {}): PdfStream => {
  const compressed = flateEncode(data);
  if (compressed.length >= data.length) return pdfStream(pdfDict(entries), data);
  return pdfStream(pdfDict({ ...entries, Filter: pdfName("FlateDecode") }), compressed);
};

/** Options for the file trailer. */
export interface TrailerOptions {
  /** The document catalog. */
  readonly root: PdfRef;
  /** The document information dictionary. */
  readonly info?: Option.Option<PdfRef>;
  /** Extra trailer entries (e.g. `/ID`, `/Encrypt`). */
  readonly extra?: Option.Option<Record<string, PdfObject>>;
  /** The header version (default `1.7`). */
  readonly version?: Option.Option<string>;
}

/**
 * Write a complete file from numbered objects: header, objects in number
 * order, a cross-reference table and the trailer.
 */
export const serializeFile = (
  objects: ReadonlyMap<number, { readonly object: PdfObject; readonly gen?: number }>,
  options: TrailerOptions,
): Uint8Array => {
  const chunks: Uint8Array[] = [];
  let pos = 0;
  const push = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    pos += bytes.length;
  };
  // the binary comment marks the file as binary for transfer tools
  push(latin1ToBytes(`%PDF-${settingOr(options.version, "1.7")}\n%\xe2\xe3\xcf\xd3\n`));

  const nums = Array.sort(globalThis.Array.from(objects.keys()), Order.Number);
  const size = (nums[nums.length - 1] ?? 0) + 1;
  const offsets = new Map<number, { offset: number; gen: number }>();
  for (const num of nums) {
    const { object, gen = 0 } = objects.get(num)!;
    offsets.set(num, { offset: pos, gen });
    push(latin1ToBytes(`${num} ${gen} obj\n`));
    push(serializeObject(object));
    push(latin1ToBytes("\nendobj\n"));
  }

  const xrefAt = pos;
  let xref = `xref\n0 ${size}\n0000000000 65535 f\r\n`;
  for (let count = 1; count < size; count++) {
    const entry = offsets.get(count);
    xref +=
      entry === undefined
        ? "0000000000 65535 f\r\n"
        : `${String(entry.offset).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n\r\n`;
  }
  push(latin1ToBytes(xref));
  const trailer = pdfDict({
    Size: size,
    Root: options.root,
    Info: Option.getOrUndefined(optionOf(options.info)),
    ...settingOr(options.extra, {}),
  });
  push(latin1ToBytes("trailer\n"));
  push(serializeObject(trailer));
  push(latin1ToBytes(`\nstartxref\n${xrefAt}\n%%EOF\n`));
  return concat(chunks);
};

/** Assembles a new PDF file from indirect objects. */
export class PdfBuilder {
  private readonly objects = new Map<number, { object: PdfObject }>();
  private next = 1;

  /** Reserve an object number, to be filled with `set`. */
  alloc(): PdfRef {
    return pdfRef(this.next++);
  }

  /** Add an indirect object, returning its reference. */
  add(object: PdfObject): PdfRef {
    const ref = this.alloc();
    this.set(ref, object);
    return ref;
  }

  /** Set (or replace) the object a reference points at. */
  set(ref: PdfRef, object: PdfObject): void {
    this.objects.set(ref.num, { object });
  }

  /** Render the file. Every allocated number must have been set. */
  build(options: TrailerOptions): Uint8Array {
    return serializeFile(this.objects, options);
  }
}

/** A trailer `/ID`: two copies of a 16-byte identifier derived from `seed`. */
export const fileId = (seed: Uint8Array): PdfObject => {
  // FNV-1a over the seed, stretched to 16 bytes; uniqueness, not secrecy, is the point
  const id = new Uint8Array(16);
  let step = 0x811c9dc5;
  for (let index = 0; index < 16; index++) {
    for (let innerIndex = index; innerIndex < seed.length; innerIndex += 16)
      step = Math.imul(step ^ seed[innerIndex]!, 0x01000193) >>> 0;
    step = Math.imul(step ^ index, 0x01000193) >>> 0;
    id[index] = step & 0xff;
  }
  return pdfArray([pdfString(id, true), pdfString(id, true)]);
};

/** An operation that cannot handle an encrypted file was given one. */
export class PdfEncryptedError extends Schema.TaggedError<
  PdfEncryptedError,
  { readonly brand: unique symbol }
>()("PdfEncryptedError", { operation: Schema.String }) {
  override get message(): string {
    return `${this.operation}: encrypted files are not supported`;
  }
}

/** The generation an object is stored under: only one written in place has its own. */
const generationOf = (entry: XrefEntry): number =>
  Predicate.isTagged(entry, "Offset") ? entry.gen : 0;

/**
 * Save a parsed file as a new, self-contained PDF: every object keeps its
 * number, members of object streams become plain objects, and the
 * cross-reference streams and object streams themselves are dropped.
 * `overrides` replaces (or, with `null`, deletes) objects by number.
 *
 * Encrypted files are refused: their objects can't be moved out of object
 * streams without decrypting them.
 */
export const rewritePdf = (
  file: PdfFile,
  overrides: ReadonlyMap<number, PdfObject> = new Map(),
): Uint8Array => {
  if (file.encrypted) throw new PdfEncryptedError({ operation: "rewritePdf" });
  const objects = new Map<number, { object: PdfObject; gen: number }>();
  for (const num of file.objectNumbers()) {
    if (num === 0) continue;
    const gen = Option.match(file.entry(num), { onNone: () => 0, onSome: generationOf });
    const object = overrides.has(num) ? overrides.get(num)! : file.get(num);
    if (object === null) continue;
    if (
      isStream(object) &&
      (isName(object.dict.entries.get("Type"), "XRef") ||
        isName(object.dict.entries.get("Type"), "ObjStm"))
    )
      continue;
    objects.set(num, { object, gen });
  }
  for (const [num, object] of overrides) {
    if (!objects.has(num) && object !== null) objects.set(num, { object, gen: 0 });
  }
  // a repaired trailer may hold the catalog or info dictionary directly
  // a fold, not `Math.max(...keys)`: a spread of every object number
  // overflows the stack on a file with that many objects
  let free = Array.reduce(objects.keys(), 0, (total, num) => Math.max(total, num)) + 1;
  const indirect = (options: PdfObject): PdfRef => {
    if (isRef(options)) return options;
    const ref = pdfRef(free++);
    objects.set(ref.num, { object: options, gen: 0 });
    return ref;
  };
  // a parsed file always has a root: opening one without a catalog fails
  const root = indirect(file.trailer.entries.get("Root") ?? null);
  const info = Option.map(Option.fromNullishOr(file.trailer.entries.get("Info")), indirect);
  const id = file.trailer.entries.get("ID");
  return serializeFile(objects, {
    root,
    info,
    extra: Option.map(Option.fromUndefinedOr(id), (ID) => ({ ID })),
    version: Option.some(file.version),
  });
};
