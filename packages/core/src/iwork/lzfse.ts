/**
 * Apple's LZFSE container format (`bvx*` blocks), which recent iWork versions
 * use for some `.iwa` components in place of the Snappy-chunk framing.
 *
 * A container is a sequence of blocks, each starting with a 4-byte magic:
 * `bvx-` (raw), `bvxn` (LZVN-compressed), `bvx1` / `bvx2` (LZFSE-compressed,
 * finite-state entropy — never seen in `.iwa` files, so refused with a clear
 * error) and `bvx$` (end of stream, the whole block). Raw and compressed
 * blocks carry a little-endian uint32 `n_raw_bytes` (the bytes they produce);
 * compressed blocks add a uint32 `n_payload_bytes`. Decompressing every block
 * and concatenating the results yields the same Protobuf object stream the
 * Snappy chunks do.
 *
 * The LZVN decoder follows Apple's reference decoder (BSD-3-Clause, (c) Apple
 * Inc.): an instruction stream of literal, match and end-of-stream opcodes
 * whose match distances may overlap the output (run-length expansion, copied
 * byte by byte).
 */

import * as Option from "effect/Option";
import { codecError, type IworkError, rethrowing, shiftOffset, toIworkError } from "./errors.ts";
import { DEFAULT_MAX_BLOCK_LENGTH } from "./snappy.ts";
import { settingOr } from "../io/settings.ts";

/** Options for {@link decompressContainer}: the limit on the decompressed size. */
export interface DecompressContainerOptions {
  /**
   * The most decompressed bytes the container may produce, across all its
   * blocks. Defaults to {@link DEFAULT_MAX_CONTAINER_LENGTH}.
   */
  readonly maxLength?: Option.Option<number>;
}

/** The default {@link DecompressContainerOptions.maxLength}: 256 MiB. */
export const DEFAULT_MAX_CONTAINER_LENGTH = 256 * 1024 * 1024;

/** Whether `data` starts with a `bvx` magic, i.e. is an LZFSE container, not Snappy chunks. */
export const isLzfseContainer = (data: Uint8Array): boolean =>
  data.length >= 3 && data[0] === 0x62 && data[1] === 0x76 && data[2] === 0x78;

/** Concatenate byte arrays into one. */
export const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

const truncated = (what: string, at: number): IworkError =>
  codecError("Truncated", `lzfse: ${what} runs past the end of the component`, at);

const lzvnTruncated = (what: string, at: number): IworkError =>
  codecError("Truncated", `lzvn: ${what} runs past the end of the block payload`, at);

/** A 4-byte little-endian unsigned int. */
const leU32 = (data: Uint8Array, at: number): number =>
  data[at]! + data[at + 1]! * 0x100 + data[at + 2]! * 0x10000 + data[at + 3]! * 0x1000000;

/** The 4 magic bytes at `at`, as text (for diagnostics). */
const magicAt = (data: Uint8Array, at: number): string =>
  String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);

/** Whether the block magic at `at` is `bvx` + `fourth`. */
const isMagic = (data: Uint8Array, at: number, fourth: number): boolean =>
  data[at] === 0x62 && data[at + 1] === 0x76 && data[at + 2] === 0x78 && data[at + 3] === fourth;

/** One decoded LZVN instruction. */
interface Instruction {
  readonly kind: "op" | "eos" | "nop";
  /** Literal bytes to copy (`op` only). */
  readonly L: number;
  /** Match bytes to copy (`op` only). */
  readonly M: number;
  /** Match distance (`op` only; already resolved for the previous-distance ops). */
  readonly D: number;
  /** The opcode's length in bytes. */
  readonly opcLen: number;
}

const op = (limit: number, rows: number, denominator: number, opcLen: number): Instruction => ({
  kind: "op",
  L: limit,
  M: rows,
  D: denominator,
  opcLen,
});

/** Read a literal-only or match-only opcode (`0xe0`-`0xff`); matches reuse `dPrev`. */
const readLiteralOrMatchOnly = (
  opc: number,
  payload: Uint8Array,
  pos: number,
  dPrev: number,
): Instruction => {
  // lrg_l 11100000 LLLLLLLL / sml_l 1110LLLL / lrg_m 11110000 MMMMMMMM / sml_m 1111MMMM
  if (opc === 0xe0 || opc === 0xf0) {
    if (pos + 2 > payload.length) throw lzvnTruncated("opcode", pos);
    const payloadEntry = payload[pos + 1]!;
    return opc === 0xe0 ? op(payloadEntry + 16, 0, dPrev, 2) : op(0, payloadEntry + 16, dPrev, 2);
  }
  return opc < 0xf0 ? op(opc & 0x0f, 0, dPrev, 1) : op(0, opc & 0x0f, dPrev, 1);
};

/** Read a medium-distance opcode (`0xa0`-`0xbf`): 101LLMMM DDDDDDMM DDDDDDDD. */
const readMedD = (opc: number, payload: Uint8Array, pos: number): Instruction => {
  if (pos + 3 > payload.length) throw lzvnTruncated("opcode", pos);
  const opc23 = payload[pos + 1]! | (payload[pos + 2]! << 8);
  return op((opc >> 3) & 0x03, (((opc & 0x07) << 2) | (opc23 & 0x03)) + 3, opc23 >> 2, 3);
};

/**
 * Read the instruction at `pos`. Every opcode is bounds-checked before its
 * extra bytes are read.
 */
const readInstruction = (payload: Uint8Array, pos: number, dPrev: number): Instruction => {
  const opc = payload[pos]!;
  if (opc >= 0xe0) return readLiteralOrMatchOnly(opc, payload, pos, dPrev);
  if (opc >= 0xa0 && opc < 0xc0) return readMedD(opc, payload, pos);
  if (opc >= 0xd0) {
    throw codecError("Malformed", `lzvn: undefined opcode 0x${opc.toString(16)}`, pos);
  }
  return readDistanceOp(opc, payload, pos, dPrev);
};

/** Read a distance-carrying opcode (`0x00`-`0x9f`, `0xc0`-`0xcf`), plus eos and nop. */
const readDistanceOp = (
  opc: number,
  payload: Uint8Array,
  pos: number,
  dPrev: number,
): Instruction => {
  if (opc === 0x06) {
    // eos: 8 bytes, the last instruction of the stream
    if (pos + 8 > payload.length) throw lzvnTruncated("end-of-stream opcode", pos);
    return { kind: "eos", L: 0, M: 0, D: 0, opcLen: 8 };
  }
  if (opc === 0x0e || opc === 0x16) return { kind: "nop", L: 0, M: 0, D: 0, opcLen: 1 };
  const masked = (opc >> 6) & 0x03;
  const sum = ((opc >> 3) & 0x07) + 3;
  const low3 = opc & 0x07;
  if (low3 === 0x07) {
    // lrg_d: LLMMM111 DDDDDDDD DDDDDDDD, a 16-bit distance
    if (pos + 3 > payload.length) throw lzvnTruncated("opcode", pos);
    return op(masked, sum, payload[pos + 1]! | (payload[pos + 2]! << 8), 3);
  }
  if (low3 === 0x06) {
    if (opc < 0x40) {
      throw codecError("Malformed", `lzvn: undefined opcode 0x${opc.toString(16)}`, pos);
    }
    // pre_d: LLMMM110, reusing the previous distance
    return op(masked, sum, dPrev, 1);
  }
  // sml_d: LLMMMDDD DDDDDDDD, an 11-bit distance
  if (pos + 2 > payload.length) throw lzvnTruncated("opcode", pos);
  return op(masked, sum, ((opc & 0x07) << 8) | payload[pos + 1]!, 2);
};

/**
 * Decompress one LZVN payload (a `bvxn` block's body) into exactly
 * `rawLength` bytes. Throws an `IworkError` (and nothing else) on malformed
 * or truncated input: every instruction is bounds-checked, a match distance of
 * 0 or one past the output written so far is rejected, and the stream must
 * end with an end-of-stream opcode after producing exactly `rawLength` bytes.
 * Offsets are relative to `payload`.
 */
/** Copy `len` literal bytes from `pos` into `out` at `offset`; returns the new position. */
const copyLiteral = (
  payload: Uint8Array,
  out: Uint8Array,
  pos: number,
  offset: number,
  len: number,
  at: number,
): number => {
  if (pos + len > payload.length) throw lzvnTruncated(`literal of ${len} bytes`, at);
  if (len > out.length - offset) {
    throw codecError(
      "Malformed",
      `lzvn: literal of ${len} bytes overruns the declared ${out.length}-byte output`,
      at,
    );
  }
  out.set(payload.subarray(pos, pos + len), offset);
  return pos + len;
};

/**
 * Copy a match of `len` bytes from `dist` back in the output; returns the new
 * output offset. Overlapping matches are run-length expansion, copied byte
 * by byte.
 */
const copyMatch = (
  out: Uint8Array,
  offset: number,
  len: number,
  dist: number,
  at: number,
): number => {
  if (dist === 0 || dist > offset) {
    throw codecError(
      "Malformed",
      `lzvn: match distance ${dist} is outside the ${offset} bytes written`,
      at,
    );
  }
  if (len > out.length - offset) {
    throw codecError(
      "Malformed",
      `lzvn: match of ${len} bytes overruns the declared ${out.length}-byte output`,
      at,
    );
  }
  let difference = offset - dist;
  for (let index = 0; index < len; index++) out[offset++] = out[difference++]!;
  return offset;
};

/** Check the stream ended cleanly: eos seen, payload consumed, output complete. */
const checkLzvnEnd = (
  payload: Uint8Array,
  pos: number,
  offset: number,
  rawLength: number,
): void => {
  if (pos !== payload.length) {
    throw codecError(
      "Malformed",
      `lzvn: ${payload.length - pos} bytes after the end-of-stream opcode`,
      pos,
    );
  }
  if (offset !== rawLength) {
    throw codecError(
      "Malformed",
      `lzvn: block produced ${offset} bytes, the header declared ${rawLength}`,
      payload.length,
    );
  }
};

export const decompressLzvn = (payload: Uint8Array, rawLength: number): Uint8Array => {
  const out = new Uint8Array(rawLength);
  let pos = 0;
  let offset = 0;
  let dPrev = 0;
  let ended = false;

  while (pos < payload.length) {
    const at = pos;
    const ins = readInstruction(payload, pos, dPrev);
    if (ins.kind === "eos") {
      pos += ins.opcLen;
      ended = true;
      break;
    }
    if (ins.kind === "nop") {
      pos += ins.opcLen;
      continue;
    }
    dPrev = ins.D;
    pos += ins.opcLen;
    if (ins.L > 0) {
      pos = copyLiteral(payload, out, pos, offset, ins.L, at);
      offset += ins.L;
    }
    if (ins.M > 0) offset = copyMatch(out, offset, ins.M, ins.D, at);
  }

  if (!ended) {
    throw codecError(
      "Truncated",
      "lzvn: stream ends without an end-of-stream opcode",
      payload.length,
    );
  }
  checkLzvnEnd(payload, pos, offset, rawLength);
  return out;
};

/** One decoded block: its decompressed bytes and the offset of the next block. */
interface Block {
  readonly out: Uint8Array;
  readonly next: number;
}

/**
 * Read and decode the block at `pos` (its magic already peeked), within
 * `budget` decompressed bytes. `bvx1` / `bvx2` (LZFSE proper) and unknown
 * magics fail with a typed `Malformed` error.
 */
const readBlock = (data: Uint8Array, pos: number, budget: number): Block => {
  if (data.length - pos < 8) throw truncated("block header", pos);
  const nRaw = leU32(data, pos + 4);
  if (nRaw > budget) {
    throw codecError(
      "LimitExceeded",
      `lzfse: block declares ${nRaw} bytes, over the ${budget}-byte limit`,
      pos,
    );
  }
  if (isMagic(data, pos, 0x2d)) {
    // bvx-: n_raw_bytes of raw data
    if (nRaw > data.length - (pos + 8)) throw truncated(`raw block of ${nRaw} bytes`, pos);
    return { out: data.subarray(pos + 8, pos + 8 + nRaw), next: pos + 8 + nRaw };
  }
  if (isMagic(data, pos, 0x6e)) {
    // bvxn: an LZVN payload of n_payload_bytes
    if (data.length - pos < 12) throw truncated("block header", pos);
    const nPayload = leU32(data, pos + 8);
    if (nPayload > data.length - (pos + 12)) {
      throw truncated(`compressed payload of ${nPayload} bytes`, pos);
    }
    const payloadAt = pos + 12;
    const out = rethrowing(
      () => decompressLzvn(data.subarray(payloadAt, payloadAt + nPayload), nRaw),
      (entry) => shiftOffset(toIworkError(entry), payloadAt),
    );
    return { out, next: payloadAt + nPayload };
  }
  if (isMagic(data, pos, 0x31) || isMagic(data, pos, 0x32)) {
    // bvx1 / bvx2: LZFSE proper (finite-state entropy), never seen in .iwa files
    throw codecError(
      "Malformed",
      `lzfse: ${magicAt(data, pos)} block (LZFSE-compressed) is not supported; ` +
        "only LZVN (bvxn), raw (bvx-) and end-of-stream (bvx$) blocks are decoded",
      pos,
    );
  }
  throw codecError("Malformed", `lzfse: unknown block magic ${magicAt(data, pos)}`, pos);
};

/**
 * Decompress an LZFSE container (a `bvx*` block sequence) into its concatenated
 * Protobuf stream. Throws an `IworkError` on a bad or truncated block header,
 * a malformed LZVN payload, a `bvx1`/`bvx2` (LZFSE-proper) block, or a missing
 * end-of-stream block, with the offset in `data`.
 */
export const decompressContainer = (
  data: Uint8Array,
  options: DecompressContainerOptions = {},
): Uint8Array => {
  const maxLength = settingOr(options.maxLength, DEFAULT_MAX_CONTAINER_LENGTH);
  const blocks: Uint8Array[] = [];
  let total = 0;
  let pos = 0;
  let ended = false;

  while (pos < data.length) {
    if (data.length - pos < 4) throw truncated("block magic", pos);
    if (isMagic(data, pos, 0x24)) {
      // bvx$: end of stream, and the last block
      if (pos + 4 !== data.length) {
        throw codecError("Malformed", "lzfse: bytes after the end-of-stream block", pos);
      }
      ended = true;
      pos += 4;
      break;
    }
    // the block limit shrinks as the stream fills, capping the whole stream
    const block = readBlock(data, pos, Math.min(DEFAULT_MAX_BLOCK_LENGTH, maxLength - total));
    total += block.out.length;
    blocks.push(block.out);
    pos = block.next;
  }

  if (!ended) {
    throw codecError(
      "Truncated",
      "lzfse: component ends without an end-of-stream (bvx$) block",
      data.length,
    );
  }
  return concat(blocks);
};
