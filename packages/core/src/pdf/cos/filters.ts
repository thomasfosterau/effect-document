/**
 * Stream filters (ISO 32000-2 §7.4): FlateDecode (with PNG and TIFF
 * predictors), LZWDecode, ASCIIHexDecode, ASCII85Decode and RunLengthDecode.
 *
 * Image-only codecs (DCTDecode, JPXDecode, CCITTFaxDecode, JBIG2Decode) are not
 * decoded: `decodeStream` stops at the first one and returns the data still in
 * that encoding, reporting the filter it stopped at.
 */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import * as Match from "effect/Match";
import * as Array from "effect/Array";
import { Inflate, inflateSync, unzlibSync, zlibSync } from "fflate";
import {
  attemptRepairable,
  DEFAULT_PDF_LIMITS,
  PdfFilterError,
  type ResolvedPdfLimits,
  tooLarge,
} from "./limits.ts";
import { type PdfDict, type PdfName, type PdfObject, isArray, isDict, isName } from "./objects.ts";

/** Decoded bytes gathered in a growing buffer, up to `limit`. */
class ByteSink {
  private buffer = new Uint8Array(1024);
  private length = 0;
  private readonly filter: string;
  private readonly limit: number;

  constructor(filter: string, limit: number) {
    this.filter = filter;
    this.limit = limit;
  }

  /** Make room for `count` more bytes, returning where they start. */
  private reserve(count: number): number {
    const at = this.length;
    const size = at + count;
    if (size > this.limit) throw tooLarge(this.filter, this.limit);
    if (size > this.buffer.length) {
      const grown = new Uint8Array(Math.max(size, this.buffer.length * 2));
      grown.set(this.buffer);
      this.buffer = grown;
    }
    this.length = size;
    return at;
  }

  push(byte: number): void {
    const at = this.reserve(1);
    this.buffer[at] = byte;
  }

  append(bytes: ArrayLike<number>): void {
    const at = this.reserve(bytes.length);
    this.buffer.set(bytes, at);
  }

  repeat(byte: number, count: number): void {
    const at = this.reserve(count);
    this.buffer.fill(byte, at, at + count);
  }

  bytes(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/** Filters whose output is an encoded image, left for the caller. */
export const IMAGE_FILTERS = new Set([
  "DCTDecode",
  "DCT",
  "JPXDecode",
  "CCITTFaxDecode",
  "CCF",
  "JBIG2Decode",
]);

const num = (dict: Option.Option<PdfDict>, key: string, fallback: number): number => {
  const currentUndefined = Option.isNone(dict) ? undefined : dict.value.entries.get(key);
  return Predicate.isNumber(currentUndefined) ? currentUndefined : fallback;
};

// ============================================================================
// Flate
// ============================================================================

/** The most bytes one byte of deflate data can stand for. */
const MAX_DEFLATE_RATIO = 1032;

/** How much deflate data is inflated between checks of the limit. */
const INFLATE_STEP = 16 * 1024;

/** Inflate raw deflate data a step at a time, stopping once it passes `limit`. */
const inflateWithin = (data: Uint8Array, limit: number): Uint8Array => {
  const sink = new ByteSink("FlateDecode", limit);
  const inflate = new Inflate((chunk) => sink.append(chunk));
  for (let at = 0; at < data.length; at += INFLATE_STEP) {
    inflate.push(data.subarray(at, at + INFLATE_STEP), at + INFLATE_STEP >= data.length);
  }
  return sink.bytes();
};

/** How much damaged deflate data is inflated at a time, as the last step it fails in is lost. */
const SALVAGE_STEP = 256;

/** What can be inflated of raw deflate data that is cut short or damaged; fails when that is nothing. */
const salvage = (data: Uint8Array, limit: number): Result.Result<Uint8Array, unknown> => {
  const sink = new ByteSink("FlateDecode", limit);
  const inflate = new Inflate((chunk) => sink.append(chunk));
  const result = attemptRepairable(() => {
    for (let at = 0; at < data.length; at += SALVAGE_STEP)
      inflate.push(data.subarray(at, at + SALVAGE_STEP));
  });
  const bytes = sink.bytes();
  if (bytes[0] !== undefined) return Result.succeed(bytes);
  return Result.fail(Result.isFailure(result) ? result.failure : "no data");
};

const flateDecode = (data: Uint8Array, limit: number): Uint8Array => {
  // data too short to pass the limit, whatever it holds, is inflated in one go
  const short = data.length * MAX_DEFLATE_RATIO <= limit;
  const inflate = (raw: Uint8Array): Uint8Array =>
    short ? inflateSync(raw) : inflateWithin(raw, limit);
  // a bad zlib header or checksum is common; fall back to the raw deflate data
  return attemptRepairable(() => (short ? unzlibSync(data) : inflate(data.subarray(2)))).pipe(
    Result.orElse(() => attemptRepairable(() => inflate(data.subarray(2)))),
    Result.orElse(() => attemptRepairable(() => inflate(data))),
    Result.orElse(() => salvage(data.subarray(2), limit)),
    Result.getOrThrowWith(
      (cause) =>
        new PdfFilterError({ filter: "FlateDecode", reason: `corrupt data (${String(cause)})` }),
    ),
  );
};

/** Deflate data for a FlateDecode stream. */
export const flateEncode = (data: Uint8Array): Uint8Array => zlibSync(data);

/** The PNG predictor's addend for one byte (types 1–4; 0 for None and unknown types). */
const pngDelta = (type: number, left: number, up: number, upLeft: number): number => {
  if (type === 1) return left;
  if (type === 2) return up;
  if (type === 3) return (left + up) >> 1;
  if (type !== 4) return 0;
  // Paeth
  const difference = left + up - upLeft;
  const pa = Math.abs(difference - left);
  const pb = Math.abs(difference - up);
  const pc = Math.abs(difference - upLeft);
  return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
};

/** TIFF predictor 2 on 8-bit components: each byte adds the one `bpp` before it. */
const tiffUnpredict = (data: Uint8Array, bpp: number, rowLength: number): Uint8Array => {
  const out = data.slice();
  for (let row = 0; row + rowLength <= out.length; row += rowLength) {
    for (let index = bpp; index < rowLength; index++)
      out[row + index] = (out[row + index]! + out[row + index - bpp]!) & 0xff;
  }
  return out;
};

/** PNG predictors (10–15): each row starts with its own predictor type byte. */
const pngUnpredict = (data: Uint8Array, bpp: number, rowLength: number): Uint8Array => {
  const rows = Math.floor(data.length / (rowLength + 1));
  // a row length past the data's own is not worth a buffer of that size
  if (rows === 0) return new Uint8Array(0);
  const out = new Uint8Array(rows * rowLength);
  let prev = new Uint8Array(rowLength);
  for (let row = 0; row < rows; row++) {
    const type = data[row * (rowLength + 1)]!;
    const src = data.subarray(row * (rowLength + 1) + 1, (row + 1) * (rowLength + 1));
    const cur = out.subarray(row * rowLength, (row + 1) * rowLength);
    for (let index = 0; index < rowLength; index++) {
      const left = index >= bpp ? cur[index - bpp]! : 0;
      const upLeft = index >= bpp ? prev[index - bpp]! : 0;
      cur[index] = (src[index]! + pngDelta(type, left, prev[index]!, upLeft)) & 0xff;
    }
    prev = cur;
  }
  return out;
};

/** Undo a PNG (10-15) or TIFF (2) predictor. */
const unpredict = (data: Uint8Array, parms: Option.Option<PdfDict>): Uint8Array => {
  const predictor = num(parms, "Predictor", 1);
  if (predictor <= 1) return data;
  const colors = num(parms, "Colors", 1);
  const bpc = num(parms, "BitsPerComponent", 8);
  const columns = num(parms, "Columns", 1);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLength = Math.ceil((colors * bpc * columns) / 8);
  // the file gives all three, and rows of no width never reach the data's end
  if (!(rowLength >= 1)) {
    throw new PdfFilterError({ filter: "Predictor", reason: "its rows have no width" });
  }
  if (predictor !== 2) return pngUnpredict(data, bpp, rowLength);
  // sub-byte TIFF prediction is vanishingly rare
  return bpc === 8 ? tiffUnpredict(data, bpp, rowLength) : data;
};

// ============================================================================
// LZW
// ============================================================================

/** The most codes a table holds: codes are at most 12 bits. */
const MAX_LZW_CODES = 4096;

const lzwDecode = (data: Uint8Array, earlyChange: number, limit: number): Uint8Array => {
  const out = new ByteSink("LZWDecode", limit);
  let dict: number[][] = [];
  const reset = (): void => {
    dict = [];
    for (let index = 0; index < 256; index++) dict.push([index]);
    dict.push([], []); // 256 clear, 257 end of data
  };
  reset();
  let codeLength = 9;
  let bitBuf = 0;
  let bitCount = 0;
  let prev: number[] | undefined;
  for (let index = 0; index < data.length; index++) {
    bitBuf = ((bitBuf << 8) | data[index]!) >>> 0;
    bitCount += 8;
    while (bitCount >= codeLength) {
      const code = (bitBuf >>> (bitCount - codeLength)) & ((1 << codeLength) - 1);
      bitCount -= codeLength;
      bitBuf &= (1 << bitCount) - 1;
      if (code === 256) {
        reset();
        codeLength = 9;
        prev = undefined;
        continue;
      }
      if (code === 257) return out.bytes();
      let entry: number[];
      if (code < dict.length) entry = dict[code]!;
      else if (prev !== undefined) entry = [...prev, prev[0]!];
      else throw new PdfFilterError({ filter: "LZWDecode", reason: `invalid code ${code}` });
      out.append(entry);
      if (prev !== undefined && dict.length < MAX_LZW_CODES) dict.push([...prev, entry[0]!]);
      prev = entry;
      const next = dict.length + earlyChange;
      if (next >= 1 << codeLength && codeLength < 12) codeLength++;
    }
  }
  return out.bytes();
};

// ============================================================================
// ASCII filters and RunLength
// ============================================================================

const asciiHexDecode = (data: Uint8Array, limit: number): Uint8Array => {
  const out = new ByteSink("ASCIIHexDecode", limit);
  let hi = -1;
  for (const datum of data) {
    if (datum === 0x3e) break;
    const difference =
      datum >= 0x30 && datum <= 0x39
        ? datum - 0x30
        : datum >= 0x41 && datum <= 0x46
          ? datum - 0x37
          : datum >= 0x61 && datum <= 0x66
            ? datum - 0x57
            : -1;
    if (difference < 0) continue;
    if (hi < 0) hi = difference;
    else {
      out.push(hi * 16 + difference);
      hi = -1;
    }
  }
  if (hi >= 0) out.push(hi * 16);
  return out.bytes();
};

const ascii85Decode = (data: Uint8Array, limit: number): Uint8Array => {
  const out = new ByteSink("ASCII85Decode", limit);
  const group: number[] = [];
  let index = 0;
  if (data[0] === 0x3c && data[1] === 0x7e) index = 2; // optional <~
  for (; index < data.length; index++) {
    const datum = data[index]!;
    if (datum === 0x7e) break; // ~>
    if (datum === 0x7a && Array.isReadonlyArrayEmpty(group)) {
      out.repeat(0, 4);
      continue;
    }
    if (datum < 0x21 || datum > 0x75) continue;
    group.push(datum - 0x21);
    if (group.length === 5) {
      let value = 0;
      for (const delta of group) value = value * 85 + delta;
      out.append([
        (value >>> 24) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 8) & 0xff,
        value & 0xff,
      ]);
      group.length = 0;
    }
  }
  if (group.length > 1) {
    const count = group.length;
    while (group.length < 5) group.push(84);
    let value = 0;
    for (const delta of group) value = value * 85 + delta;
    const bytes = [
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    ];
    out.append(bytes.slice(0, count - 1));
  }
  return out.bytes();
};

const runLengthDecode = (data: Uint8Array, limit: number): Uint8Array => {
  const out = new ByteSink("RunLengthDecode", limit);
  let index = 0;
  while (index < data.length) {
    const len = data[index++]!;
    if (len === 128) break;
    if (len < 128) {
      out.append(data.subarray(index, index + len + 1));
      index += len + 1;
    } else {
      const datum = data[index++];
      if (datum === undefined) break;
      out.repeat(datum, 257 - len);
    }
  }
  return out.bytes();
};

// ============================================================================
// Pipeline
// ============================================================================

/** Apply one named filter, failing once its output passes `maxSize` bytes. */
export const applyFilter = (
  name: string,
  data: Uint8Array,
  parms: Option.Option<PdfDict> = Option.none(),
  maxSize: number = DEFAULT_PDF_LIMITS.maxStreamSize,
): Uint8Array => {
  return Match.value(name).pipe(
    Match.when(Match.is("FlateDecode", "Fl"), () => unpredict(flateDecode(data, maxSize), parms)),
    Match.when(Match.is("LZWDecode", "LZW"), () =>
      unpredict(lzwDecode(data, num(parms, "EarlyChange", 1), maxSize), parms),
    ),
    Match.when(Match.is("ASCIIHexDecode", "AHx"), () => asciiHexDecode(data, maxSize)),
    Match.when(Match.is("ASCII85Decode", "A85"), () => ascii85Decode(data, maxSize)),
    Match.when(Match.is("RunLengthDecode", "RL"), () => runLengthDecode(data, maxSize)),
    // only the Identity crypt filter is meaningful without decryption
    Match.when("Crypt", () => data),
    Match.orElse(() => {
      throw new PdfFilterError({ filter: name, reason: "unsupported filter" });
    }),
  );
};

/** The result of decoding a stream. */
export interface Decoded {
  readonly data: Uint8Array;
  /** The image filter decoding stopped at, if any (the data is still in that encoding). */
  readonly imageFilter: Option.Option<string>;
  /** The `/DecodeParms` of {@link imageFilter}, if it has any (CCITT and JBIG2 settings). */
  readonly imageParms: Option.Option<PdfDict>;
}

/**
 * Decode a stream's data through its `/Filter` chain. `resolve` dereferences
 * indirect `/Filter` and `/DecodeParms` values. Data that decodes past
 * `limits` (its total aside, which is a whole file's) fails.
 */
export const decodeFilters = (
  dict: PdfDict,
  data: Uint8Array,
  resolve: (o?: PdfObject) => PdfObject = (options) => options ?? null,
  limits: ResolvedPdfLimits = DEFAULT_PDF_LIMITS,
): Decoded => {
  const filter = resolve(dict.entries.get("Filter") ?? dict.entries.get("F"));
  const parmsObj = resolve(dict.entries.get("DecodeParms") ?? dict.entries.get("DP"));
  const names = isName(filter)
    ? [filter.name]
    : isArray(filter)
      ? filter.items
          .map((item) => resolve(item))
          .filter((node): node is PdfName => isName(node))
          .map((pdfName) => pdfName.name)
      : [];
  const maxFilters = limits.maxFilters;
  if (names.length > maxFilters)
    throw new PdfFilterError({
      filter: names[maxFilters]!,
      reason: `the stream has ${names.length} filters, more than the ${maxFilters} allowed`,
      code: Option.some("LimitExceeded"),
    });
  const parms = isArray(parmsObj) ? parmsObj.items.map((item) => resolve(item)) : [parmsObj];
  let out = data;
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    const part = parms[index];
    const parm = Option.liftPredicate(isDict)(part);
    if (IMAGE_FILTERS.has(name))
      return {
        data: out,
        imageFilter: Option.some(name),
        imageParms: parm,
      };
    out = applyFilter(name, out, parm, limits.maxStreamSize);
  }
  return { data: out, imageFilter: Option.none(), imageParms: Option.none() };
};
