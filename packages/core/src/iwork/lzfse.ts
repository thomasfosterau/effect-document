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

const truncated = (what: string, at: number): IworkError =>
  codecError("Truncated", `lzfse: ${what} runs past the end of the component`, at);

/** A 4-byte little-endian unsigned int. */
const leU32 = (data: Uint8Array, at: number): number =>
  data[at]! + data[at + 1]! * 0x100 + data[at + 2]! * 0x10000 + data[at + 3]! * 0x1000000;

/** The 4 magic bytes at `at`, as text (for diagnostics). */
const magicAt = (data: Uint8Array, at: number): string =>
  String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);

const concat = (parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/**
 * Decompress one LZVN payload (a `bvxn` block's body) into exactly
 * `rawLength` bytes. Throws an `IworkError` (and nothing else) on malformed
 * or truncated input: every instruction is bounds-checked, a match distance of
 * 0 or one past the output written so far is rejected, and the stream must
 * end with an end-of-stream opcode after producing exactly `rawLength` bytes.
 * Offsets are relative to `payload`.
 */
export const decompressLzvn = (payload: Uint8Array, rawLength: number): Uint8Array => {
  const out = new Uint8Array(rawLength);
  const lzvnTruncated = (what: string, at: number): IworkError =>
    codecError("Truncated", `lzvn: ${what} runs past the end of the block payload`, at);

  let pos = 0;
  let o = 0;
  let dPrev = 0;
  let ended = false;

  while (pos < payload.length) {
    const at = pos;
    const opc = payload[pos]!;
    let L = 0;
    let M = 0;
    let D = dPrev;
    let opcLen = 1;

    if (opc >= 0xe0) {
      // literal-only (lrg_l 11100000 LLLLLLLL / sml_l 1110LLLL) or match-only
      // (lrg_m 11110000 MMMMMMMM / sml_m 1111MMMM) opcodes; matches reuse dPrev
      if (opc === 0xe0 || opc === 0xf0) {
        opcLen = 2;
        if (pos + opcLen > payload.length) throw lzvnTruncated("opcode", at);
        if (opc === 0xe0) L = payload[pos + 1]! + 16;
        else M = payload[pos + 1]! + 16;
      } else if (opc < 0xf0) L = opc & 0x0f;
      else M = opc & 0x0f;
    } else if (opc >= 0xa0 && opc < 0xc0) {
      // med_d: 101LLMMM DDDDDDMM DDDDDDDD, a 14-bit distance
      opcLen = 3;
      if (pos + opcLen > payload.length) throw lzvnTruncated("opcode", at);
      const opc23 = payload[pos + 1]! | (payload[pos + 2]! << 8);
      L = (opc >> 3) & 0x03;
      M = (((opc & 0x07) << 2) | (opc23 & 0x03)) + 3;
      D = dPrev = opc23 >> 2;
    } else if (opc < 0xd0) {
      // distance-carrying opcodes (0x00-0x9f, 0xc0-0xcf) plus eos / nop
      const low3 = opc & 0x07;
      if (opc === 0x06) {
        // eos: 8 bytes, the last instruction of the stream
        if (pos + 8 > payload.length) throw lzvnTruncated("end-of-stream opcode", at);
        pos += 8;
        ended = true;
        break;
      } else if (opc === 0x0e || opc === 0x16) {
        // nop: a single byte, skipped
      } else if (low3 === 0x07) {
        // lrg_d: LLMMM111 DDDDDDDD DDDDDDDD, a 16-bit distance
        opcLen = 3;
        if (pos + opcLen > payload.length) throw lzvnTruncated("opcode", at);
        L = (opc >> 6) & 0x03;
        M = ((opc >> 3) & 0x07) + 3;
        D = dPrev = payload[pos + 1]! | (payload[pos + 2]! << 8);
      } else if (low3 === 0x06 && opc >= 0x40) {
        // pre_d: LLMMM110, reusing the previous distance
        L = (opc >> 6) & 0x03;
        M = ((opc >> 3) & 0x07) + 3;
      } else if (low3 === 0x06) {
        throw codecError("Malformed", `lzvn: undefined opcode 0x${opc.toString(16)}`, at);
      } else {
        // sml_d: LLMMMDDD DDDDDDDD, an 11-bit distance
        opcLen = 2;
        if (pos + opcLen > payload.length) throw lzvnTruncated("opcode", at);
        L = (opc >> 6) & 0x03;
        M = ((opc >> 3) & 0x07) + 3;
        D = dPrev = ((opc & 0x07) << 8) | payload[pos + 1]!;
      }
    } else {
      throw codecError("Malformed", `lzvn: undefined opcode 0x${opc.toString(16)}`, at);
    }

    pos += opcLen;
    if (L > 0) {
      if (pos + L > payload.length) throw lzvnTruncated(`literal of ${L} bytes`, at);
      if (L > out.length - o) {
        throw codecError(
          "Malformed",
          `lzvn: literal of ${L} bytes overruns the declared ${out.length}-byte output`,
          at,
        );
      }
      out.set(payload.subarray(pos, pos + L), o);
      pos += L;
      o += L;
    }
    if (M > 0) {
      if (D === 0 || D > o) {
        throw codecError(
          "Malformed",
          `lzvn: match distance ${D} is outside the ${o} bytes written`,
          at,
        );
      }
      if (M > out.length - o) {
        throw codecError(
          "Malformed",
          `lzvn: match of ${M} bytes overruns the declared ${out.length}-byte output`,
          at,
        );
      }
      // overlapping matches are run-length expansion: copy byte by byte
      let s = o - D;
      for (let i = 0; i < M; i++) out[o++] = out[s++]!;
    }
  }

  if (!ended) {
    throw codecError(
      "Truncated",
      "lzvn: stream ends without an end-of-stream opcode",
      payload.length,
    );
  }
  if (pos !== payload.length) {
    throw codecError(
      "Malformed",
      `lzvn: ${payload.length - pos} bytes after the end-of-stream opcode`,
      pos,
    );
  }
  if (o !== rawLength) {
    throw codecError(
      "Malformed",
      `lzvn: block produced ${o} bytes, the header declared ${rawLength}`,
      payload.length,
    );
  }
  return out;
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
    const at = pos;
    if (data.length - pos < 4) throw truncated("block magic", at);
    const b3 = data[pos + 3]!;
    if (data[pos] === 0x62 && data[pos + 1] === 0x76 && data[pos + 2] === 0x78 && b3 === 0x24) {
      // bvx$: end of stream, and the last block
      if (pos + 4 !== data.length) {
        throw codecError("Malformed", "lzfse: bytes after the end-of-stream block", at);
      }
      ended = true;
      pos += 4;
      break;
    }
    if (data.length - pos < 8) throw truncated("block header", at);
    const nRaw = leU32(data, pos + 4);
    // the block limit shrinks as the stream fills, capping the whole stream
    const budget = Math.min(DEFAULT_MAX_BLOCK_LENGTH, maxLength - total);
    if (nRaw > budget) {
      throw codecError(
        "LimitExceeded",
        `lzfse: block declares ${nRaw} bytes, over the ${budget}-byte limit`,
        at,
      );
    }
    if (data[pos] === 0x62 && data[pos + 1] === 0x76 && data[pos + 2] === 0x78 && b3 === 0x2d) {
      // bvx-: n_raw_bytes of raw data
      if (nRaw > data.length - (pos + 8)) throw truncated(`raw block of ${nRaw} bytes`, at);
      blocks.push(data.subarray(pos + 8, pos + 8 + nRaw));
      total += nRaw;
      pos += 8 + nRaw;
    } else if (
      data[pos] === 0x62 &&
      data[pos + 1] === 0x76 &&
      data[pos + 2] === 0x78 &&
      b3 === 0x6e
    ) {
      // bvxn: an LZVN payload of n_payload_bytes
      if (data.length - pos < 12) throw truncated("block header", at);
      const nPayload = leU32(data, pos + 8);
      if (nPayload > data.length - (pos + 12)) {
        throw truncated(`compressed payload of ${nPayload} bytes`, at);
      }
      const payloadAt = pos + 12;
      const out = rethrowing(
        () => decompressLzvn(data.subarray(payloadAt, payloadAt + nPayload), nRaw),
        (e) => shiftOffset(toIworkError(e), payloadAt),
      );
      total += out.length;
      blocks.push(out);
      pos = payloadAt + nPayload;
    } else if (
      data[pos] === 0x62 &&
      data[pos + 1] === 0x76 &&
      data[pos + 2] === 0x78 &&
      (b3 === 0x31 || b3 === 0x32)
    ) {
      // bvx1 / bvx2: LZFSE proper (finite-state entropy), never seen in .iwa files
      throw codecError(
        "Malformed",
        `lzfse: ${magicAt(data, at)} block (LZFSE-compressed) is not supported; ` +
          "only LZVN (bvxn), raw (bvx-) and end-of-stream (bvx$) blocks are decoded",
        at,
      );
    } else {
      throw codecError("Malformed", `lzfse: unknown block magic ${magicAt(data, at)}`, at);
    }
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
