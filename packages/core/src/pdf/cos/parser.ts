/**
 * The PDF lexer and object parser (ISO 32000-2 §7.2-7.3), over raw bytes.
 *
 * A PDF file is binary with random access (the cross-reference table points at
 * byte offsets), so this is a hand-written cursor over a `Uint8Array` rather
 * than a grammar: the parser is positioned at an offset, reads one object, and
 * reports where it stopped. It is deliberately lenient in the ways real files
 * need - wrong stream `/Length`s, junk between tokens, unterminated arrays and
 * dictionaries - and throws a positioned `PdfSyntaxError` only when there is
 * no sensible reading.
 *
 * The same lexer tokenizes content streams, where bare keywords are operators
 * (see `parseContentStream`).
 */

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";
import {
  type PdfDict,
  type PdfObject,
  type PdfStream,
  pdfArray,
  pdfDict,
  pdfName,
  pdfRef,
  pdfStream,
  pdfString,
} from "./objects.ts";
import { optionField } from "../../schema/attributes.ts";

/** A syntax error at a byte offset in the input. */
export class PdfSyntaxError extends Schema.TaggedError<
  PdfSyntaxError,
  { readonly brand: unique symbol }
>()("PdfSyntaxError", {
  reason: Schema.String,
  /** The byte offset the error was found at. */
  offset: Schema.Finite,
  /**
   * A machine-readable failure class. `"LimitExceeded"`: arrays and
   * dictionaries nest deeper than {@link MAX_OBJECT_NESTING}.
   */
  code: optionField(Schema.Literal("LimitExceeded")),
}) {
  override get message(): string {
    return `${this.reason} (at byte ${this.offset})`;
  }
}

// ============================================================================
// Character classes
// ============================================================================

const WHITESPACE = new Uint8Array(256);
for (const code of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITESPACE[code] = 1;
const DELIMITER = new Uint8Array(256);
for (const character of "()<>[]{}/%") DELIMITER[character.charCodeAt(0)] = 1;

/** Whether a byte is PDF white-space (NUL, tab, LF, FF, CR or space). */
export const isWhitespace = (code: number): boolean => WHITESPACE[code] === 1;
const isRegular = (code: number): boolean => WHITESPACE[code] === 0 && DELIMITER[code] === 0;
const isDigit = (code: number): boolean => code >= 0x30 && code <= 0x39;

const hexValue = (code: number): number =>
  code >= 0x30 && code <= 0x39
    ? code - 0x30
    : code >= 0x41 && code <= 0x46
      ? code - 0x37
      : code >= 0x61 && code <= 0x66
        ? code - 0x57
        : -1;

// ============================================================================
// Lexer
// ============================================================================

/** A bare keyword: `obj`, `stream`, `R`, or a content-stream operator. */
export interface Keyword {
  readonly _tag: "Keyword";
  readonly word: string;
}

/** A lexical token. Scalars, strings and names are already objects. */
export type Token =
  | { readonly kind: "value"; readonly value: PdfObject }
  | { readonly kind: "keyword"; readonly word: string }
  | { readonly kind: "punct"; readonly char: "[" | "]" | "<<" | ">>" | "{" | "}" }
  | { readonly kind: "eof" };

const EOF: Token = { kind: "eof" };
const DICT_OPEN: Token = { kind: "punct", char: "<<" };
const DICT_CLOSE: Token = { kind: "punct", char: ">>" };

/** The byte a one-letter escape (`\n`, `\r`, `\t`, `\b`, `\f`) stands for, if `end` is one. */
const simpleEscape = (end: number): number | undefined => {
  if (end === 0x6e) return 0x0a;
  if (end === 0x72) return 0x0d;
  if (end === 0x74) return 0x09;
  if (end === 0x62) return 0x08;
  return end === 0x66 ? 0x0c : undefined;
};

/** The one-byte punctuation token a byte starts (`[`, `]`, `{`, `}`), if any. */
const bracketAt = (code: number): Token | undefined => {
  if (code === 0x5b) return { kind: "punct", char: "[" };
  if (code === 0x5d) return { kind: "punct", char: "]" };
  if (code === 0x7b) return { kind: "punct", char: "{" };
  return code === 0x7d ? { kind: "punct", char: "}" } : undefined;
};

/** A cursor over PDF bytes. */
export class Lexer {
  pos: number;

  readonly buf: Uint8Array;

  constructor(buf: Uint8Array, pos = 0) {
    this.buf = buf;
    this.pos = pos;
  }

  /** Skip whitespace and comments. */
  skipWhitespace(): void {
    const buf = this.buf;
    while (this.pos < buf.length) {
      const bufEntry = buf[this.pos]!;
      if (WHITESPACE[bufEntry] === 1) this.pos++;
      else if (bufEntry === 0x25) {
        // % comment, to the end of the line
        while (this.pos < buf.length && buf[this.pos] !== 0x0a && buf[this.pos] !== 0x0d)
          this.pos++;
      } else break;
    }
  }

  /** Read the next token. */
  next(): Token {
    this.skipWhitespace();
    const buf = this.buf;
    if (this.pos >= buf.length) return EOF;
    const start = this.pos;
    const bufEntry = buf[this.pos]!;
    const bracket = bracketAt(bufEntry);
    if (bracket !== undefined) {
      this.pos++;
      return bracket;
    }
    if (bufEntry === 0x3c) return this.lessThan();
    if (bufEntry === 0x3e) return this.greaterThan();
    if (bufEntry === 0x28) return { kind: "value", value: this.literalString() };
    if (bufEntry === 0x2f) return { kind: "value", value: this.name() };
    if (bufEntry === 0x29) {
      this.pos++; // a stray `)`
      return this.next();
    }
    if (isDigit(bufEntry) || bufEntry === 0x2b || bufEntry === 0x2d || bufEntry === 0x2e)
      return { kind: "value", value: this.number() };
    while (this.pos < buf.length && isRegular(buf[this.pos]!)) this.pos++;
    if (this.pos === start) {
      this.pos++;
      return this.next();
    }
    let word = "";
    for (let index = start; index < this.pos; index++) word += String.fromCharCode(buf[index]!);
    return { kind: "keyword", word };
  }

  /** At `<`: a dictionary opener `<<`, else a hex string. */
  private lessThan(): Token {
    if (this.buf[this.pos + 1] === 0x3c) {
      this.pos += 2;
      return DICT_OPEN;
    }
    return { kind: "value", value: this.hexString() };
  }

  /** At `>`: a dictionary closer `>>`, else a stray `>`, which is skipped. */
  private greaterThan(): Token {
    if (this.buf[this.pos + 1] === 0x3e) {
      this.pos += 2;
      return DICT_CLOSE;
    }
    this.pos++;
    return this.next();
  }

  /** A number. Malformed numbers (`--1`, `1.2.3`) read as best they can. */
  private number(): number {
    const buf = this.buf;
    let sign = 1;
    let sawSign = false;
    while (buf[this.pos] === 0x2b || buf[this.pos] === 0x2d) {
      if (!sawSign && buf[this.pos] === 0x2d) sign = -1;
      sawSign = true;
      this.pos++;
    }
    let value = 0;
    let scale = 0;
    let sawDot = false;
    while (this.pos < buf.length) {
      const bufEntry = buf[this.pos]!;
      if (isDigit(bufEntry)) {
        value = value * 10 + (bufEntry - 0x30);
        if (sawDot) scale++;
      } else if (bufEntry === 0x2e && !sawDot) sawDot = true;
      else if (bufEntry === 0x2e || bufEntry === 0x2d) {
        // junk such as `1.2.3` or `5-`: swallow it with the number
      } else break;
      this.pos++;
    }
    return sign * (scale === 0 ? value : value / 10 ** scale);
  }

  /** `/Name`, with `#xx` escapes decoded. */
  private name(): PdfObject {
    const buf = this.buf;
    this.pos++; // '/'
    let name = "";
    while (this.pos < buf.length && isRegular(buf[this.pos]!)) {
      const bufEntry = buf[this.pos]!;
      if (bufEntry === 0x23) {
        const hi = hexValue(buf[this.pos + 1] ?? 0);
        const lo = hexValue(buf[this.pos + 2] ?? 0);
        if (hi >= 0 && lo >= 0) {
          name += String.fromCharCode(hi * 16 + lo);
          this.pos += 3;
          continue;
        }
      }
      name += String.fromCharCode(bufEntry);
      this.pos++;
    }
    return pdfName(name);
  }

  /** `<48656C6C6F>`; whitespace is ignored and an odd final digit is padded with 0. */
  private hexString(): PdfObject {
    const buf = this.buf;
    this.pos++; // '<'
    const out: number[] = [];
    let hi = -1;
    while (this.pos < buf.length) {
      const bufEntry = buf[this.pos++]!;
      if (bufEntry === 0x3e) break;
      const hexValueValue = hexValue(bufEntry);
      if (hexValueValue < 0) continue;
      if (hi < 0) hi = hexValueValue;
      else {
        out.push(hi * 16 + hexValueValue);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi * 16);
    return pdfString(new Uint8Array(out), true);
  }

  /** `(text)`: balanced parentheses, backslash escapes, and EOLs normalized to LF. */
  /** After a `\` in a literal string: decode one escape sequence into `out`. */
  private escape(out: number[]): void {
    const buf = this.buf;
    const bufEntry = buf[this.pos++]!;
    const simple = simpleEscape(bufEntry);
    if (simple !== undefined) {
      out.push(simple);
      return;
    }
    if (bufEntry === 0x0d) {
      // line continuation
      if (buf[this.pos] === 0x0a) this.pos++;
      return;
    }
    if (bufEntry === 0x0a) return;
    if (bufEntry >= 0x30 && bufEntry <= 0x37) {
      // \ddd: up to three octal digits
      let difference = bufEntry - 0x30;
      for (let index = 0; index < 2; index++) {
        const delta = buf[this.pos];
        if (delta === undefined || delta < 0x30 || delta > 0x37) break;
        difference = difference * 8 + (delta - 0x30);
        this.pos++;
      }
      out.push(difference & 0xff);
      return;
    }
    out.push(bufEntry); // \( \) \\ and unknown escapes: the character itself
  }

  private literalString(): PdfObject {
    const buf = this.buf;
    this.pos++; // '('
    const out: number[] = [];
    let depth = 1;
    while (this.pos < buf.length) {
      let bufEntry = buf[this.pos++]!;
      if (bufEntry === 0x28) depth++;
      else if (bufEntry === 0x29) {
        if (--depth === 0) break;
      } else if (bufEntry === 0x0d) {
        if (buf[this.pos] === 0x0a) this.pos++;
        bufEntry = 0x0a;
      } else if (bufEntry === 0x5c) {
        if (this.pos >= buf.length) break;
        this.escape(out);
        continue;
      }
      out.push(bufEntry);
    }
    return pdfString(new Uint8Array(out), false);
  }
}

// ============================================================================
// Parser
// ============================================================================

/** Resolves an indirect `/Length` while reading a stream. */
export type LengthResolver = (length: PdfObject) => Option.Option<number>;

/** A parsed object, or a keyword where an object was expected. */
type Item = PdfObject | Keyword;

/** Whether a parsed item is a bare keyword (`obj`, `R`, an operator) rather than an object. */
export const isKeyword = (item?: PdfObject | Keyword): item is Keyword =>
  Predicate.isTagged(item, "Keyword");

const ENDSTREAM = [0x65, 0x6e, 0x64, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d]; // "endstream"

/** Find a byte sequence at or after `from`. */
export const indexOf = (buf: Uint8Array, needle: ReadonlyArray<number>, from = 0): number => {
  const first = needle[0]!;
  outer: for (
    let index = buf.indexOf(first, from);
    index >= 0 && index <= buf.length - needle.length;
    index = buf.indexOf(first, index + 1)
  ) {
    for (let innerIndex = 1; innerIndex < needle.length; innerIndex++)
      if (buf[index + innerIndex] !== needle[innerIndex]) continue outer;
    return index;
  }
  return -1;
};

/** Find a byte sequence at or before `from`, searching backwards. */
export const lastIndexOf = (
  buf: Uint8Array,
  needle: ReadonlyArray<number>,
  from = buf.length,
): number => {
  for (let index = Math.min(from, buf.length - needle.length); index >= 0; index--) {
    let match = true;
    for (let innerIndex = 0; innerIndex < needle.length; innerIndex++) {
      if (buf[index + innerIndex] !== needle[innerIndex]) {
        match = false;
        break;
      }
    }
    if (match) return index;
  }
  return -1;
};

/** A string's character codes as a byte array. */
export const ascii = (text: string): number[] =>
  Array.from(text, (character) => character.charCodeAt(0));

/** An indirect object (`num gen obj … endobj`): its number, generation and value. */
export interface IndirectObject {
  readonly num: number;
  readonly gen: number;
  readonly object: PdfObject;
}

/**
 * How deeply arrays and dictionaries may nest in one object. Real PDFs nest a
 * handful of levels; the parser descends recursively, so deeper input fails
 * with a `"LimitExceeded"` {@link PdfSyntaxError} instead of overflowing the
 * call stack.
 */
export const MAX_OBJECT_NESTING = 512;

/** Reads PDF objects from a lexer. */
export class Parser {
  private peeked: Token | undefined;
  /** How many arrays and dictionaries enclose the current position. */
  private depth = 0;

  readonly lexer: Lexer;
  private readonly resolveLength: LengthResolver | undefined;

  constructor(lexer: Lexer, resolveLength?: LengthResolver) {
    this.lexer = lexer;
    this.resolveLength = resolveLength;
  }

  get pos(): number {
    return this.peeked === undefined ? this.lexer.pos : this.peekStart;
  }

  private peekStart = 0;

  private token(): Token {
    if (this.peeked !== undefined) {
      const peeked = this.peeked;
      this.peeked = undefined;
      return peeked;
    }
    return this.lexer.next();
  }

  private peek(): Token {
    if (this.peeked === undefined) {
      this.lexer.skipWhitespace();
      this.peekStart = this.lexer.pos;
      this.peeked = this.lexer.next();
    }
    return this.peeked;
  }

  /** Read one object; a bare keyword comes back as a `Keyword`; `undefined` at end of input. */
  item(): Item | undefined {
    const token = this.token();
    if (token.kind === "eof") {
      return undefined;
    } else if (token.kind === "value") {
      if (Predicate.isNumber(token.value) && Number.isInteger(token.value) && token.value >= 0)
        return this.maybeRef(token.value);
      return token.value;
    } else if (token.kind === "keyword") {
      if (token.word === "true") {
        return true;
      } else if (token.word === "false") {
        return false;
      } else if (token.word === "null") {
        return null;
      }
      return { _tag: "Keyword", word: token.word };
    } else if (token.kind === "punct") {
      if (token.char === "[" || token.char === "<<") {
        return this.container(token.char);
      } else {
        return { _tag: "Keyword", word: token.char };
      }
    }
    return undefined;
  }

  /** An array or a dictionary (or stream), one level deeper, after its opening token. */
  private container(open: "[" | "<<"): PdfObject {
    if (this.depth >= MAX_OBJECT_NESTING)
      throw new PdfSyntaxError({
        reason: `arrays and dictionaries nest more than ${MAX_OBJECT_NESTING} levels deep`,
        offset: this.lexer.pos,
        code: Option.some("LimitExceeded"),
      });
    this.depth++;
    const object = open === "[" ? this.array() : this.dictOrStream();
    this.depth--;
    return object;
  }

  /** Read one object, treating a keyword where an object belongs as an error. */
  object(): PdfObject {
    const start = this.pos;
    const itemResult = this.item();
    if (itemResult === undefined)
      throw new PdfSyntaxError({ reason: "unexpected end of input", offset: start });
    if (isKeyword(itemResult))
      throw new PdfSyntaxError({
        reason: `unexpected keyword "${itemResult.word}"`,
        offset: start,
      });
    return itemResult;
  }

  /** `12 0 R` after reading `12`, or just the number. */
  private maybeRef(num: number): PdfObject {
    const saved = this.lexer.pos;
    const peeked = this.peeked;
    const gen = this.peek();
    if (
      gen.kind === "value" &&
      Predicate.isNumber(gen.value) &&
      Number.isInteger(gen.value) &&
      gen.value >= 0
    ) {
      this.peeked = undefined;
      const token = this.peek();
      if (token.kind === "keyword" && token.word === "R") {
        this.peeked = undefined;
        return pdfRef(num, gen.value);
      }
    }
    this.lexer.pos = saved;
    this.peeked = peeked;
    return num;
  }

  private array(): PdfObject {
    const items: PdfObject[] = [];
    for (;;) {
      const token = this.peek();
      if (token.kind === "eof") break;
      if (token.kind === "punct" && token.char === "]") {
        this.peeked = undefined;
        break;
      }
      if (token.kind === "punct" && token.char === ">>") break; // unterminated: let the dictionary close
      if (
        token.kind === "keyword" &&
        token.word !== "true" &&
        token.word !== "false" &&
        token.word !== "null" &&
        token.word !== "R"
      )
        break;
      const itemResult = this.item();
      if (itemResult === undefined || isKeyword(itemResult)) continue;
      items.push(itemResult);
    }
    return pdfArray(items);
  }

  private dictOrStream(): PdfObject {
    const entries = new Map<string, PdfObject>();
    for (;;) {
      const firstToken = this.peek();
      if (firstToken.kind === "eof") break;
      if (firstToken.kind === "punct" && firstToken.char === ">>") {
        this.peeked = undefined;
        break;
      }
      if (
        firstToken.kind === "keyword" &&
        (firstToken.word === "endobj" || firstToken.word === "stream" || firstToken.word === "obj")
      )
        break;
      this.peeked = undefined;
      if (firstToken.kind !== "value" || !Predicate.isTagged(firstToken.value, "Name")) continue;
      const key = firstToken.value.name;
      const secondToken = this.peek();
      if (secondToken.kind === "punct" && secondToken.char === ">>") {
        entries.set(key, null); // a key with no value
        continue;
      }
      if (
        secondToken.kind === "keyword" &&
        (secondToken.word === "endobj" || secondToken.word === "stream")
      )
        break;
      const value = this.item();
      if (value !== undefined && !isKeyword(value)) entries.set(key, value);
    }
    const dict = pdfDict(entries);
    const next = this.peek();
    if (next.kind === "keyword" && next.word === "stream") {
      this.peeked = undefined;
      return this.streamBody(dict);
    }
    return dict;
  }

  /** The data after a `stream` keyword, up to `endstream`. */
  private streamBody(dict: PdfDict): PdfStream {
    const buf = this.lexer.buf;
    let start = this.lexer.pos;
    // the keyword is followed by CRLF or LF (a lone CR is tolerated)
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;

    const declared = dict.entries.get("Length");
    const resolved = Predicate.isNumber(declared)
      ? Option.some(declared)
      : Option.flatMap(
          Option.fromUndefinedOr(declared),
          (value) => this.resolveLength?.(value) ?? Option.none(),
        );
    const length = Option.filter(
      resolved,
      (count) => count >= 0 && Number.isFinite(count) && this.endstreamAt(start + count),
    );

    let end: number;
    if (Option.isSome(length)) end = start + length.value;
    else {
      // scan for `endstream` and trim the EOL in front of it
      const at = indexOf(buf, ENDSTREAM, start);
      end = at < 0 ? buf.length : at;
      if (at >= 0) {
        if (buf[end - 1] === 0x0a) end--;
        if (buf[end - 1] === 0x0d) end--;
      }
      end = Math.max(start, end);
    }
    const data = buf.subarray(start, end);
    this.lexer.pos = end;
    const after = this.peek();
    if (after.kind === "keyword" && after.word === "endstream") this.peeked = undefined;
    return pdfStream(dict, data);
  }

  private endstreamAt(pos: number): boolean {
    const buf = this.lexer.buf;
    if (pos > buf.length) return false;
    let currentPos = pos;
    while (currentPos < buf.length && isWhitespace(buf[currentPos]!)) currentPos++;
    for (let innerIndex = 0; innerIndex < ENDSTREAM.length; innerIndex++)
      if (buf[currentPos + innerIndex] !== ENDSTREAM[innerIndex]) return false;
    return true;
  }

  /** `n g obj <object> endobj` at the current position. */
  indirect(): IndirectObject {
    const start = this.pos;
    const num = this.token();
    const gen = this.token();
    const kw = this.token();
    if (
      num.kind !== "value" ||
      !Predicate.isNumber(num.value) ||
      gen.kind !== "value" ||
      !Predicate.isNumber(gen.value) ||
      kw.kind !== "keyword" ||
      kw.word !== "obj"
    ) {
      throw new PdfSyntaxError({
        reason: "expected an indirect object header (n g obj)",
        offset: start,
      });
    }
    const item = this.item();
    const object = item === undefined || isKeyword(item) ? null : item;
    const end = this.peek();
    if (end.kind === "keyword" && end.word === "endobj") this.peeked = undefined;
    return { num: num.value, gen: gen.value, object };
  }
}

/** Parse a single object from bytes (e.g. `<< /Type /Page >>`). */
export const parseObject = (bytes: Uint8Array, offset = 0): PdfObject =>
  new Parser(new Lexer(bytes, offset)).object();

// ============================================================================
// Content streams
// ============================================================================

/** One content-stream operation: an operator and its operands. */
export interface Operation {
  readonly op: string;
  readonly operands: ReadonlyArray<PdfObject>;
}

const EI_END = (buf: Uint8Array, index: number): boolean =>
  index >= buf.length || isWhitespace(buf[index]!);

/**
 * Tokenize a content stream into operations (§7.8.2). Inline images
 * (`BI ... ID <data> EI`) come back as a single `BI` operation whose one
 * operand is a stream of the image dictionary and its raw data.
 */
export const parseContentStream = (bytes: Uint8Array): Operation[] => {
  const lexer = new Lexer(bytes);
  const parser = new Parser(lexer);
  const ops: Operation[] = [];
  let operands: PdfObject[] = [];
  for (;;) {
    const itemResult = parser.item();
    if (itemResult === undefined) break;
    if (!isKeyword(itemResult)) {
      operands.push(itemResult);
      continue;
    }
    if (itemResult.word === "BI") {
      ops.push({ op: "BI", operands: [inlineImage(parser, lexer)] });
      operands = [];
      continue;
    }
    if (
      itemResult.word === "]" ||
      itemResult.word === ">>" ||
      itemResult.word === "{" ||
      itemResult.word === "}"
    )
      continue;
    ops.push({ op: itemResult.word, operands });
    operands = [];
  }
  return ops;
};

const inlineImage = (parser: Parser, lexer: Lexer): PdfStream => {
  const entries = new Map<string, PdfObject>();
  for (;;) {
    const key = parser.item();
    if (key === undefined) return pdfStream(pdfDict(entries), new Uint8Array(0));
    if (isKeyword(key)) {
      if (key.word === "ID") break;
      continue;
    }
    if (!Predicate.isTagged(key, "Name")) continue;
    const value = parser.item();
    if (value !== undefined && !isKeyword(value)) entries.set(key.name, value);
  }
  const buf = lexer.buf;
  const start = lexer.pos + 1; // one whitespace byte after ID
  let currentStart = start;
  for (; currentStart < buf.length - 1; currentStart++) {
    if (
      buf[currentStart] === 0x45 &&
      buf[currentStart + 1] === 0x49 &&
      isWhitespace(buf[currentStart - 1] ?? 0x20) &&
      EI_END(buf, currentStart + 2)
    )
      break;
  }
  const end = currentStart >= buf.length - 1 ? buf.length : currentStart;
  lexer.pos = Math.min(buf.length, end + 2);
  return pdfStream(pdfDict(entries), buf.subarray(start, Math.max(start, end - 1)));
};
