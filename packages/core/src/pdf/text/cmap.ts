/**
 * CMaps (ISO 32000-2 §9.7.5, §9.10.3): the code space that splits a string's
 * bytes into character codes, the code-to-CID mapping of a Type 0 font's
 * encoding, and the code-to-Unicode mapping of a `/ToUnicode` CMap.
 */

import * as Record from "effect/Record";
import * as Option from "effect/Option";
import * as HashMap from "effect/HashMap";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import { Lexer } from "../cos/parser.ts";
import { type PdfObject, isName, isString } from "../cos/objects.ts";

interface Range<V> {
  readonly len: number;
  readonly lo: number;
  readonly hi: number;
  readonly value: V;
}

const bytesToCode = (bytes: Uint8Array): number => {
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
};

const utf16 = (bytes: Uint8Array): string => {
  let text = "";
  for (let index = 0; index + 1 < bytes.length; index += 2)
    text += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!);
  if (bytes.length % 2 === 1) text += String.fromCharCode(bytes[bytes.length - 1]!);
  return text;
};

const key = (code: number, len: number): number => code * 4 + (len - 1);

/** A parsed CMap. */
export class CMap {
  /** Code space ranges: which byte lengths make a code. */
  readonly codespaces: Array<Range<null>> = [];
  private readonly unicode = new Map<number, string>();
  private readonly unicodeRanges: Array<
    Range<{ readonly base: Uint8Array } | ReadonlyArray<string>>
  > = [];
  private readonly cids = new Map<number, number>();
  private readonly cidRanges: Array<Range<number>> = [];
  /** The CMap this one extends (`usecmap`), by name. */
  parent?: string | undefined;
  /** Vertical writing mode (`/WMode 1`). */
  vertical = false;

  /** Split a string into character codes using the code space ranges. */
  codes(
    bytes: Uint8Array,
    fallbackLength = 1,
  ): Array<{ readonly code: number; readonly len: number }> {
    const out: Array<{ code: number; len: number }> = [];
    const spaces = this.codespaces;
    let pos = 0;
    while (pos < bytes.length) {
      let matched = 0;
      let code = 0;
      for (let len = 1; len <= 4 && pos + len <= bytes.length; len++) {
        code = code * 256 + bytes[pos + len - 1]!;
        if (spaces.some((space) => space.len === len && code >= space.lo && code <= space.hi)) {
          matched = len;
          break;
        }
      }
      const len =
        matched ||
        (Array.isReadonlyArrayNonEmpty(spaces)
          ? spaces.reduce((total, space) => Math.min(total, space.len), Number.POSITIVE_INFINITY)
          : fallbackLength);
      const smallest = Math.min(len, bytes.length - pos);
      out.push({ code: bytesToCode(bytes.subarray(pos, pos + smallest)), len: smallest });
      pos += smallest;
    }
    return out;
  }

  /** The Unicode text for a code, if the CMap maps it. */
  toUnicode(code: number, len: number): string | undefined {
    const direct = this.unicode.get(key(code, len));
    if (direct !== undefined) return direct;
    for (const unicodeRange of this.unicodeRanges) {
      if (unicodeRange.len !== len || code < unicodeRange.lo || code > unicodeRange.hi) continue;
      if ("base" in unicodeRange.value)
        return incremented(unicodeRange.value.base, code - unicodeRange.lo);
      return unicodeRange.value[code - unicodeRange.lo];
    }
    return undefined;
  }

  /** The CID for a code, if the CMap maps it. */
  toCid(code: number, len: number): number | undefined {
    const direct = this.cids.get(key(code, len));
    if (direct !== undefined) return direct;
    for (const cidRange of this.cidRanges)
      if (cidRange.len === len && code >= cidRange.lo && code <= cidRange.hi)
        return cidRange.value + (code - cidRange.lo);
    return undefined;
  }

  /** Whether the CMap maps any code to Unicode. */
  get hasUnicode(): boolean {
    return this.unicode.size > 0 || Array.isReadonlyArrayNonEmpty(this.unicodeRanges);
  }

  addCodespace(lo: Uint8Array, hi: Uint8Array): void {
    this.codespaces.push({ len: lo.length, lo: bytesToCode(lo), hi: bytesToCode(hi), value: null });
  }

  addUnicode(src: Uint8Array, dst: string): void {
    this.unicode.set(key(bytesToCode(src), src.length), dst);
  }

  addUnicodeRange(lo: Uint8Array, hi: Uint8Array, dst: Uint8Array | ReadonlyArray<string>): void {
    const firstBytesToCodeValue = bytesToCode(lo);
    const secondBytesToCodeValue = bytesToCode(hi);
    if (secondBytesToCodeValue < firstBytesToCodeValue) return;
    if (dst instanceof Uint8Array && secondBytesToCodeValue - firstBytesToCodeValue < 256) {
      for (let code = firstBytesToCodeValue; code <= secondBytesToCodeValue; code++)
        this.unicode.set(key(code, lo.length), incremented(dst, code - firstBytesToCodeValue));
      return;
    }
    this.unicodeRanges.push({
      len: lo.length,
      lo: firstBytesToCodeValue,
      hi: secondBytesToCodeValue,
      value: dst instanceof Uint8Array ? { base: dst } : dst,
    });
  }

  addCid(src: Uint8Array, cid: number): void {
    this.cids.set(key(bytesToCode(src), src.length), cid);
  }

  addCidRange(lo: Uint8Array, hi: Uint8Array, cid: number): void {
    this.cidRanges.push({ len: lo.length, lo: bytesToCode(lo), hi: bytesToCode(hi), value: cid });
  }
}

/** A bfrange destination: the base string with its last byte(s) incremented. */
const incremented = (base: Uint8Array, by: number): string => {
  if (by === 0) return utf16(base);
  const out = base.slice();
  let carry = by;
  for (let index = out.length - 1; index >= 0 && carry > 0; index--) {
    const sum = out[index]! + carry;
    out[index] = sum & 0xff;
    carry = sum >> 8;
  }
  return utf16(out);
};

const dstString = (
  options: PdfObject | undefined,
  glyphName: (name: string) => string | undefined,
): string | undefined =>
  isString(options) ? utf16(options.bytes) : isName(options) ? glyphName(options.name) : undefined;

/** Parse a CMap program (the decoded data of a CMap stream). */
export const parseCMap = (
  data: Uint8Array,
  glyphName: (name: string) => string | undefined = () => undefined,
): CMap => {
  const cmap = new CMap();
  const lexer = new Lexer(data);
  const operands: PdfObject[] = [];
  let section: string | undefined;
  for (;;) {
    const token = lexer.next();
    if (token.kind === "eof") break;
    if (token.kind === "value") {
      operands.push(token.value);
      if (section !== undefined) consume(cmap, section, operands, glyphName);
      else if (operands.length > 3) operands.shift();
      continue;
    }
    if (token.kind === "punct") {
      if (token.char === "[" && section === "bfrange") {
        // an array of destination strings
        const items: string[] = [];
        for (;;) {
          const nextResult = lexer.next();
          if (nextResult.kind === "eof" || (nextResult.kind === "punct" && nextResult.char === "]"))
            break;
          if (nextResult.kind === "value") items.push(dstString(nextResult.value, glyphName) ?? "");
        }
        const [lo, hi] = operands.splice(0, 2);
        if (isString(lo) && isString(hi)) cmap.addUnicodeRange(lo.bytes, hi.bytes, items);
      }
      continue;
    }
    const word = token.word;
    if (word.startsWith("begin") && word.length > 5 && word !== "begincmap") {
      section = word.slice(5);
      operands.length = 0;
      continue;
    }
    if (word.startsWith("end") && word !== "endcmap" && word !== "end") {
      section = undefined;
      operands.length = 0;
      continue;
    }
    if (word === "usecmap") {
      const parent = operands[operands.length - 1];
      if (isName(parent)) cmap.parent = parent.name;
      operands.length = 0;
      continue;
    }
    if (word === "def") {
      const [value, innerValue] = operands.slice(-2);
      if (isName(value, "WMode") && innerValue === 1) cmap.vertical = true;
      operands.length = 0;
      continue;
    }
    operands.length = 0;
  }
  return cmap;
};

/** How one CMap section is read: entries of `size` operands, each applied to the map. */
interface SectionReader {
  readonly size: number;
  readonly apply: (
    cmap: CMap,
    entry: ReadonlyArray<PdfObject | undefined>,
    glyphName: (name: string) => string | undefined,
  ) => void;
}

/** The sections this reader understands; `notdef*` entries are read and ignored. */
const SECTIONS = HashMap.fromIterable<string, SectionReader>(
  Record.toEntries({
    codespacerange: {
      size: 2,
      apply: (cmap, [lo, hi]) => {
        if (isString(lo) && isString(hi)) cmap.addCodespace(lo.bytes, hi.bytes);
      },
    },
    bfchar: {
      size: 2,
      apply: (cmap, [src, dst], glyphName) => {
        const dstStringText = dstString(dst, glyphName);
        if (isString(src) && dstStringText !== undefined) cmap.addUnicode(src.bytes, dstStringText);
      },
    },
    bfrange: {
      size: 3,
      apply: (cmap, [lo, hi, dst]) => {
        if (isString(lo) && isString(hi) && isString(dst))
          cmap.addUnicodeRange(lo.bytes, hi.bytes, dst.bytes);
      },
    },
    cidchar: {
      size: 2,
      apply: (cmap, [src, cid]) => {
        if (isString(src) && Predicate.isNumber(cid)) cmap.addCid(src.bytes, cid);
      },
    },
    notdefchar: { size: 2, apply: () => undefined },
    cidrange: {
      size: 3,
      apply: (cmap, [lo, hi, cid]) => {
        if (isString(lo) && isString(hi) && Predicate.isNumber(cid))
          cmap.addCidRange(lo.bytes, hi.bytes, cid);
      },
    },
    notdefrange: { size: 3, apply: () => undefined },
  }),
);

/** Apply a section's operands as soon as an entry is complete; other sections are discarded. */
const consume = (
  cmap: CMap,
  section: string,
  operands: PdfObject[],
  glyphName: (name: string) => string | undefined,
): void => {
  const reader = HashMap.get(SECTIONS, section);
  if (Option.isNone(reader)) {
    operands.length = 0;
    return;
  }
  const { size, apply } = reader.value;
  while (operands.length >= size) apply(cmap, operands.splice(0, size), glyphName);
};
