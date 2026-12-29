/**
 * IWA component framing.
 *
 * An `.iwa` file is normally a sequence of contiguous chunks; each chunk is a
 * 4-byte header `[0x00][3-byte little-endian length]` followed by `length`
 * bytes of a raw Snappy block. Recent iWork versions instead write some
 * components as an LZFSE container (a `bvx*` block sequence, see `lzfse.ts`).
 * Decompressing every chunk or block and concatenating the results yields the
 * Protobuf object stream (objects may span chunk boundaries).
 */

import * as Option from "effect/Option";
import { Binary, Compiler, Parser, Token } from "@thomasfosterau/effect-parse";
import * as Result from "effect/Result";
import { fromParseError, rethrowing, shiftOffset, toIworkError } from "./errors.ts";
import { decompressContainer, isLzfseContainer } from "./lzfse.ts";
import { compressBlock, DEFAULT_MAX_BLOCK_LENGTH, decompressBlock } from "./snappy.ts";
import { settingOr } from "../io/settings.ts";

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

/** One chunk: a 0x00 type byte, a 3-byte little-endian length, then that many bytes. */
const chunkBody = Parser.preceded(
  Token.literal(new Uint8Array([0x00])).pipe(Parser.expected("chunk type 0x00")),
  Parser.cut(Binary.lengthTake(Binary.leU24)),
).pipe(Parser.context("IWA chunk"));

const chunks = Compiler.jit(Parser.repeat(chunkBody));

/** Options for {@link dechunk}: the limit on one `.iwa`'s decompressed size. */
export interface DechunkOptions {
  /**
   * The most decompressed bytes one `.iwa` may produce, across all its chunks.
   * Defaults to {@link DEFAULT_MAX_STREAM_LENGTH}.
   */
  readonly maxLength?: Option.Option<number>;
}

/** The default {@link DechunkOptions.maxLength}: 256 MiB. */
export const DEFAULT_MAX_STREAM_LENGTH = 256 * 1024 * 1024;

/**
 * Decode an `.iwa` file into its concatenated, decompressed Protobuf stream.
 * Snappy-chunked components (first byte `0x00`) and LZFSE-container components
 * (`bvx*` magic) are both accepted. Throws an `IworkError` on a bad chunk or
 * block header, a truncated chunk or block, or a bad Snappy / LZVN block, with
 * the offset in the `.iwa` file.
 */
export const dechunk = (data: Uint8Array, options: DechunkOptions = {}): Uint8Array => {
  const maxLength = settingOr(options.maxLength, DEFAULT_MAX_STREAM_LENGTH);
  if (isLzfseContainer(data)) {
    return decompressContainer(data, { maxLength: Option.some(maxLength) });
  }
  const parsed = Parser.parse(chunks, data);
  if (Result.isFailure(parsed)) throw fromParseError(parsed.failure);
  const blocks: Uint8Array[] = [];
  let total = 0;
  for (const block of parsed.success) {
    // each block is a view into `data`, so its offset is recoverable for errors;
    // the block limit shrinks as the stream fills, capping the whole stream
    const at = block.byteOffset - data.byteOffset;
    const out = rethrowing(
      () =>
        decompressBlock(block, {
          maxLength: Option.some(Math.min(DEFAULT_MAX_BLOCK_LENGTH, maxLength - total)),
        }),
      (e) => shiftOffset(toIworkError(e), at),
    );
    total += out.length;
    blocks.push(out);
  }
  return concat(blocks);
};

/** Encode a Protobuf stream into IWA chunks (64 KiB uncompressed blocks). */
export const chunk = (stream: Uint8Array): Uint8Array => {
  const out: Uint8Array[] = [];
  let pos = 0;
  while (pos < stream.length) {
    const comp = compressBlock(stream.subarray(pos, pos + 65536));
    const header = new Uint8Array(4);
    header[0] = 0x00;
    header[1] = comp.length & 0xff;
    header[2] = (comp.length >> 8) & 0xff;
    header[3] = (comp.length >> 16) & 0xff;
    out.push(header, comp);
    pos += 65536;
  }
  return concat(out);
};
