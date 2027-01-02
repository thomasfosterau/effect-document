import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import { assert, describe, expect, test } from "vite-plus/test";
import * as ByteSize from "effect/ByteSize";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import { unzipSync, zipSync } from "fflate";
import { bytes, type DocumentParseError } from "@thomasfosterau/effect-document/Io";
import { decodeArchiveStream, decodeIwa } from "../../src/iwork/archive.ts";
import {
  type BundleLimits,
  DEFAULT_BUNDLE_LIMITS,
  openBundle,
  openBundleDirectory,
} from "../../src/iwork/bundle.ts";
import { IworkError, isIworkError } from "../../src/iwork/errors.ts";
import { chunk, dechunk } from "../../src/iwork/iwa.ts";
import { decompressLzvn } from "../../src/iwork/lzfse.ts";
import {
  getBigInt,
  getDouble,
  getFloat,
  getPacked,
  getSint,
  getVarint,
  parseMessage,
  readVarint,
} from "../../src/iwork/protobuf.ts";
import { compressBlock, decompressBlock } from "../../src/iwork/snappy.ts";
import * as Keynote from "../../src/iwork/keynote.ts";
import {
  bvxContainer,
  f32,
  f64,
  fixedField,
  i64,
  lenField,
  record,
  encodeVarint,
  varintField,
} from "./encode.ts";
import { fixture, statFixture } from "./fixture.ts";

/** The `IworkError` a codec call throws (anything else, or no failure, fails the test). */
const failure = (transform: () => void): IworkError => {
  const result = Result.try({ try: transform, catch: (entry) => entry });
  assert(
    Result.isFailure(result) && result.failure instanceof IworkError,
    "expected an IworkError",
  );
  return result.failure;
};

// ----------------------------------------------------------------------------

/** The Keynote fixture with component `name` replaced by `data`. */
const corrupted = (name: string, data: Uint8Array) =>
  Effect.gen(function* () {
    const files: Record<string, Uint8Array> = unzipSync(yield* fixture("simple-oneslide.key"));

    files[name] = data;
    return zipSync(files);
  });

/** mulberry32: a small, seedable PRNG. */
const prng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let currentSeed = seed;
  currentSeed = Math.imul(currentSeed ^ (currentSeed >>> 15), currentSeed | 1);
  currentSeed ^= currentSeed + Math.imul(currentSeed ^ (currentSeed >>> 7), currentSeed | 61);
  return ((currentSeed ^ (currentSeed >>> 14)) >>> 0) / 4294967296;
};

const randomBytes = (rand: () => number, max: number): Uint8Array =>
  new Uint8Array(Math.floor(rand() * max)).map(() => Math.floor(rand() * 256));

/** Flip, overwrite, truncate or splice a few bytes of a valid input. */
const mutate = (rand: () => number, input: Uint8Array): Uint8Array => {
  let out: Uint8Array = input.slice();
  const edits = 1 + Math.floor(rand() * 4);
  for (let index = 0; index < edits && out.byteLength > 0; index++) {
    const at = Math.floor(rand() * out.length);
    const edit = Math.floor(rand() * 4);
    if (edit === 0) out[at] = out[at]! ^ (1 << Math.floor(rand() * 8));
    else if (edit === 1) out[at] = Math.floor(rand() * 256);
    else if (edit === 2) out = out.slice(0, at);
    else
      out = new Uint8Array([...out.subarray(0, at), ...randomBytes(rand, 8), ...out.subarray(at)]);
  }
  return out;
};

/** Run `transform`, which may succeed or throw only an `IworkError`. */
const survives = (transform: () => void, input: Uint8Array): void => {
  const result = Result.try({ try: transform, catch: (entry) => entry });
  if (Result.isFailure(result) && !(result.failure instanceof IworkError))
    assert.fail(
      `defect on input [${globalThis.Array.from(input).join(",")}]: ${String(result.failure)}`,
    );
};

const le32 = (value: number): number[] => [
  value & 0xff,
  (value >> 8) & 0xff,
  (value >> 16) & 0xff,
  (value >> 24) & 0xff,
];

/** A container of one `bvxn` block holding `payload` and declaring `nRaw` raw bytes. */
const bvxn = (payload: ReadonlyArray<number>, nRaw: number, end = true): Uint8Array =>
  new Uint8Array([
    0x62,
    0x76,
    0x78,
    0x6e,
    ...le32(nRaw),
    ...le32(payload.length),
    ...payload,
    ...(end ? [0x62, 0x76, 0x78, 0x24] : []),
  ]);

layer(NodeServices.layer)((it) => {
  describe("Snappy: malformed blocks fail with a typed error", () => {
    test("a huge preamble is refused before allocating", () => {
      // ff ff ff ff 0f declares 4 GiB
      const huge = failure(() => decompressBlock(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f])));
      expect(huge.reason).toBe("LimitExceeded");
      // under a raised limit it is still more than the input can expand to
      const lying = failure(() =>
        decompressBlock(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f, 0x00, 0x61]), {
          maxLength: Option.some(2 ** 32),
        }),
      );
      expect(lying.reason).toBe("Malformed");
      expect(lying.message).toMatch(/more than 2 bytes of input can produce/);
      expect(
        failure(() => decompressBlock(new Uint8Array([0x80, 0x80, 0x80, 0x80, 0x80, 0x01])))
          .message,
      ).toMatch(/preamble longer than 5 bytes/);
      expect(failure(() => decompressBlock(new Uint8Array([]))).reason).toBe("Truncated");
    });

    test("copy offsets of 0 or past the output written are rejected", () => {
      // preamble 5; literal "a"; copy (len 4) at offset 0 / 2
      const zero = failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61, 0x01, 0])));
      expect(zero.reason).toBe("Malformed");
      expect(zero.offset).toEqual(Option.some(3));
      expect(zero.message).toMatch(/copy offset 0/);
      expect(
        failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61, 0x01, 2]))).message,
      ).toMatch(/copy offset 2 is outside the 1 bytes written/);
      // 2- and 4-byte offset forms too
      expect(
        failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61, 0x0e, 9, 0]))).reason,
      ).toBe("Malformed");
      expect(
        failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61, 0x0f, 9, 0, 0, 0]))).reason,
      ).toBe("Malformed");
    });

    test("overruns of the declared length or the input are rejected", () => {
      // copy of 4 into a 3-byte output
      expect(
        failure(() => decompressBlock(new Uint8Array([3, 0x00, 0x61, 0x01, 1]))).message,
      ).toMatch(/overruns/);
      // literal of 2 into a 1-byte output
      expect(failure(() => decompressBlock(new Uint8Array([1, 0x04, 0x61, 0x62]))).message).toMatch(
        /overruns/,
      );
      // literal of 5 with only 2 bytes left
      expect(failure(() => decompressBlock(new Uint8Array([5, 0x10, 0x61, 0x62]))).reason).toBe(
        "Truncated",
      );
      // a copy tag with its offset byte missing
      expect(failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61, 0x01]))).reason).toBe(
        "Truncated",
      );
      // output shorter than the preamble declares
      const short = failure(() => decompressBlock(new Uint8Array([5, 0x00, 0x61])));
      expect(short.reason).toBe("Truncated");
      expect(short.message).toMatch(/produced 1 bytes, the preamble declared 5/);
    });

    test("valid overlapping copies still expand (run-length)", () => {
      // literal "a", then copy len 8 at offset 1
      expect(
        new TextDecoder().decode(decompressBlock(new Uint8Array([9, 0x00, 0x61, 0x11, 1]))),
      ).toBe("aaaaaaaaa");
    });

    test("dechunk positions a block's error in the .iwa file and caps the stream", () => {
      const iwa = new Uint8Array([0x00, 5, 0, 0, 5, 0x00, 0x61, 0x01, 0]);
      const error = failure(() => dechunk(iwa));
      expect(error.offset).toEqual(Option.some(4 + 3));
      const big = chunk(new Uint8Array(1000));
      expect(failure(() => dechunk(big, { maxLength: Option.some(999) })).reason).toBe(
        "LimitExceeded",
      );
      expect(dechunk(big, { maxLength: Option.some(1000) }).length).toBe(1000);
    });
  });

  describe("LZFSE container (bvx*): malformed blocks fail with a typed error", () => {
    const eos = [0x06, 0, 0, 0, 0, 0, 0, 0];

    test("a truncated magic, header, raw block or payload fails at its offset", () => {
      expect(failure(() => dechunk(new Uint8Array([0x62, 0x76, 0x78]))).reason).toBe("Truncated");
      expect(
        failure(() => dechunk(new Uint8Array([0x62, 0x76, 0x78, 0x6e, 1, 0, 0]))).message,
      ).toMatch(/block header/);
      // raw block declaring 5 bytes with only 2 present
      expect(
        failure(() => dechunk(new Uint8Array([0x62, 0x76, 0x78, 0x2d, 5, 0, 0, 0, 1, 2]))).message,
      ).toMatch(/raw block of 5 bytes/);
      // bvxn header declaring a 10-byte payload with only 3 present
      const cut = new Uint8Array([0x62, 0x76, 0x78, 0x6e, 0, 0, 0, 0, 10, 0, 0, 0, 1, 2, 3]);
      expect(failure(() => dechunk(cut)).message).toMatch(/compressed payload of 10 bytes/);
      expect(failure(() => dechunk(cut)).reason).toBe("Truncated");
    });

    test("lzvn: a missing or truncated end-of-stream opcode is truncated", () => {
      expect(failure(() => decompressLzvn(new Uint8Array([0xe1, 0x61]), 1)).message).toMatch(
        /without an end-of-stream opcode/,
      );
      expect(failure(() => decompressLzvn(new Uint8Array([0x06, 0]), 0)).message).toMatch(
        /end-of-stream opcode/,
      );
      expect(failure(() => decompressLzvn(new Uint8Array([0xe1, 0x61]), 1)).reason).toBe(
        "Truncated",
      );
    });

    test("lzvn: a literal past the end of the payload is truncated", () => {
      const error = failure(() => decompressLzvn(new Uint8Array([0xe5, 0x61]), 5));
      expect(error.reason).toBe("Truncated");
      expect(error.message).toMatch(/literal of 5 bytes/);
    });

    test("lzvn: match distances of 0 or past the output written are rejected", () => {
      // pre_d (L=1, M=3) with no previous distance: D = 0
      expect(
        failure(() => decompressLzvn(new Uint8Array([0x46, 0x61, ...eos]), 4)).message,
      ).toMatch(/match distance 0/);
      // sml_d (L=1, M=3, D=2) after writing 1 byte
      const error = failure(() => decompressLzvn(new Uint8Array([0x40, 0x02, 0x61, ...eos]), 4));
      expect(error.reason).toBe("Malformed");
      expect(error.message).toMatch(/match distance 2 is outside the 1 bytes written/);
    });

    test("lzvn: overruns of the declared output are rejected", () => {
      // literal of 2 into a 1-byte output
      expect(
        failure(() => decompressLzvn(new Uint8Array([0xe2, 0x61, 0x62, ...eos]), 1)).message,
      ).toMatch(/literal of 2 bytes overruns the declared 1-byte output/);
      // match of 3 after 1 literal byte into a 3-byte output
      expect(
        failure(() => decompressLzvn(new Uint8Array([0x40, 0x01, 0x61, ...eos]), 3)).message,
      ).toMatch(/match of 3 bytes overruns the declared 3-byte output/);
    });

    test("lzvn: short output, trailing bytes and undefined opcodes are malformed", () => {
      expect(
        failure(() => decompressLzvn(new Uint8Array([0xe1, 0x61, ...eos]), 5)).message,
      ).toMatch(/produced 1 bytes, the header declared 5/);
      expect(
        failure(() => decompressLzvn(new Uint8Array([0xe1, 0x61, ...eos, 0x00]), 1)).message,
      ).toMatch(/bytes after the end-of-stream opcode/);
      expect(failure(() => decompressLzvn(new Uint8Array([0xd0]), 0)).message).toMatch(
        /undefined opcode 0xd0/,
      );
      expect(failure(() => decompressLzvn(new Uint8Array([0x1e]), 0)).message).toMatch(
        /undefined opcode 0x1e/,
      );
    });

    test("the container must end with an end-of-stream block, and nothing after it", () => {
      const whole = bvxContainer([1, 2], "raw");
      expect(failure(() => dechunk(whole.subarray(0, whole.length - 4))).reason).toBe("Truncated");
      expect(failure(() => dechunk(new Uint8Array([...whole, 0]))).message).toMatch(
        /bytes after the end-of-stream block/,
      );
    });

    test("a block declaring more than the limit is refused before allocating", () => {
      expect(failure(() => dechunk(bvxn([], 2 ** 31))).reason).toBe("LimitExceeded");
      const big = bvxContainer(new Uint8Array(1000), "raw");
      expect(failure(() => dechunk(big, { maxLength: Option.some(999) })).reason).toBe(
        "LimitExceeded",
      );
      expect(dechunk(big, { maxLength: Option.some(1000) }).length).toBe(1000);
    });
  });

  describe("archive stream: declared lengths are checked", () => {
    test("a truncated payload fails, naming the object", () => {
      const stream = new Uint8Array(record(7, [{ type: 1, payload: [1, 2, 3, 4, 5] }])).subarray(
        0,
        -2,
      );
      const error = failure(() => decodeArchiveStream(stream));
      expect(error.reason).toBe("Truncated");
      expect(error.objectId).toEqual(Option.some(7n));
      expect(error.message).toMatch(/object 7, offset \d+: payload needs 5 bytes, only 3 left/);
    });

    test("a truncated ArchiveInfo fails", () => {
      const stream = new Uint8Array(record(7, [{ type: 1, payload: [] }]));
      expect(failure(() => decodeArchiveStream(stream.subarray(0, 3))).reason).toBe("Truncated");
    });

    test("a missing identifier, type or length is an error, not 0", () => {
      expect(
        failure(() => decodeArchiveStream(new Uint8Array(record("none", [])))).message,
      ).toMatch(/no identifier/);
      const noLength = [...varintField(1, 7), ...lenField(2, varintField(1, 1))];
      expect(
        failure(() =>
          decodeArchiveStream(new Uint8Array([...encodeVarint(noLength.length), ...noLength])),
        ).message,
      ).toMatch(/MessageInfo has no length/);
    });

    test("identifiers above 2^53 are exact", () => {
      const id = 2n ** 60n + 1n;
      const [obj] = decodeArchiveStream(new Uint8Array(record(id, [{ type: 1, payload: [8, 1] }])));
      expect(obj!.identifier).toBe(id);
    });

    test("decodeIwa returns a Result", () => {
      const ok = decodeIwa(chunk(new Uint8Array(record(3, [{ type: 2, payload: [8, 1] }]))));
      expect(Result.isSuccess(ok) && ok.success[0]!.identifier).toBe(3n);
      const bad = decodeIwa(new Uint8Array([0x01]));
      expect(Result.isFailure(bad) && bad.failure._tag).toBe("IworkError");
    });
  });

  describe("Protobuf: typed scalar accessors", () => {
    test("doubles and floats keep their bits", () => {
      const fields = parseMessage(
        new Uint8Array([...fixedField(1, 1, f64(-1234.5678)), ...fixedField(2, 5, f32(0.25))]),
      );
      expect(getDouble(fields, 1)).toEqual(Option.some(-1234.5678));
      expect(getFloat(fields, 2)).toEqual(Option.some(0.25));
      expect(getDouble(fields, 2)).toEqual(Option.none());
    });

    test("64-bit integers are exact as bigints", () => {
      const max = 2n ** 64n - 1n;
      const fields = parseMessage(
        new Uint8Array([
          ...varintField(1, max),
          ...varintField(2, BigInt.asUintN(64, -5n)), // int64 -5: a 10-byte varint
          ...varintField(3, 9), // sint64 -5 (zigzag)
          ...fixedField(4, 1, i64(-(2n ** 62n))),
          ...varintField(5, 2n ** 53n + 1n),
        ]),
      );
      expect(getBigInt(fields, 1)).toEqual(Option.some(max));
      expect(getBigInt(fields, 2, "int64")).toEqual(Option.some(-5n));
      expect(getBigInt(fields, 3, "sint64")).toEqual(Option.some(-5n));
      expect(getSint(fields, 3)).toEqual(Option.some(-5));
      expect(getBigInt(fields, 4, "int64")).toEqual(Option.some(-(2n ** 62n)));
      expect(getBigInt(fields, 5)).toEqual(Option.some(2n ** 53n + 1n));
      // the number view is still there (inexact above 2^53)
      expect(getVarint(fields, 3)).toEqual(Option.some(9));
    });

    test("packed and unpacked repeated fields", () => {
      const doubles = [...new Uint8Array(f64(1.5)), ...new Uint8Array(f64(-2))];
      const fields = parseMessage(
        new Uint8Array([
          ...lenField(1, [...encodeVarint(1), ...encodeVarint(300), ...encodeVarint(5)]),
          ...varintField(1, 7),
          ...lenField(2, doubles),
          ...fixedField(2, 1, f64(3)),
          ...lenField(3, [...encodeVarint(3), ...encodeVarint(4)]),
        ]),
      );
      expect(getPacked(fields, 1, "varint")).toEqual([1, 300, 5, 7]);
      expect(getPacked(fields, 2, "double")).toEqual([1.5, -2, 3]);
      expect(getPacked(fields, 3, "sint")).toEqual([-2, 2]);
      const bad = parseMessage(new Uint8Array(lenField(1, [1, 2, 3])));
      expect(failure(() => getPacked(bad, 1, "double")).reason).toBe("Malformed");
      expect(
        failure(() => getPacked(parseMessage(new Uint8Array(lenField(1, [0x80]))), 1, "varint"))
          .reason,
      ).toBe("Truncated");
    });

    test("wire errors are IworkErrors with an offset", () => {
      const error = failure(() => parseMessage(new Uint8Array([0x08, 0x01, 0x12, 0x05, 0x68])));
      expect(error.reason).toBe("Truncated");
      expect(error.offset).toEqual(Option.some(4));
      expect(failure(() => readVarint(new Uint8Array([0x80]), 0)).reason).toBe("Truncated");
      expect(failure(() => readVarint(new Uint8Array([1, 2, 0x80]), 2)).offset).toEqual(
        Option.some(3),
      );
    });

    test("field number 0 and group wire types are malformed", () => {
      expect(failure(() => parseMessage(new Uint8Array([0x00, 0x01]))).reason).toBe("Malformed");
      const group = failure(() => parseMessage(new Uint8Array([0x08, 0x01, 0x0b])));
      expect(group.reason).toBe("Malformed");
      expect(group.offset).toEqual(Option.some(2));
      expect(group.message).toMatch(/unsupported wire type 3 \(field 1\)/);
    });
  });

  describe("bundle: typed failures and inflation limits", () => {
    test("non-zip input is NotZip", () => {
      const bundle = openBundle(new TextEncoder().encode("not a zip at all"));
      expect(Result.isFailure(bundle) && bundle.failure.reason).toBe("NotZip");
    });

    it.effect("only components are inflated; media is read on demand", () =>
      Effect.gen(function* () {
        const zip = zipSync({
          "Index/Document.iwa": chunk(new Uint8Array(record(1, []))),
          "Data/big.bin": new Uint8Array(100_000),
        });
        const result = openBundle(zip, {
          limits: Option.some({ maxEntrySize: Option.some(1000) }),
        });
        assert(Result.isSuccess(result), "expected the bundle to open");
        const bundle = result.success;
        expect(Object.keys(bundle.components)).toEqual(["Index/Document.iwa"]);
        expect(bundle.entries).toContain("Data/big.bin");
        // the media entry is over the limit, so reading it fails instead of inflating
        const media = yield* Effect.result(bundle.readEntry("Data/big.bin"));
        expect(Result.isFailure(media) && media.failure.reason).toBe("LimitExceeded");
        const doc = yield* bundle.readEntry("Index/Document.iwa");
        expect(doc.length).toBeGreaterThan(0);
      }),
    );

    test("entry count, entry size and total size limits", () => {
      const zip = zipSync({
        "Index/A.iwa": new Uint8Array(600),
        "Index/B.iwa": new Uint8Array(600),
      });
      const reason = (limits: BundleLimits) => {
        const result = openBundle(zip, { limits: Option.some(limits) });
        return Result.isFailure(result) ? result.failure.reason : "ok";
      };
      expect(reason({})).toBe("ok");
      expect(reason({ maxEntries: Option.some(1) })).toBe("LimitExceeded");
      expect(reason({ maxEntrySize: Option.some(500) })).toBe("LimitExceeded");
      expect(reason({ maxTotalSize: Option.some(1000) })).toBe("LimitExceeded");
      // the inner Index.zip of older documents shares the budget
      const nested = zipSync({
        "Index.zip": zipSync({
          "Index/A.iwa": new Uint8Array(600),
          "Index/B.iwa": new Uint8Array(600),
        }),
      });
      const bundle = openBundle(nested, {
        limits: Option.some({ maxTotalSize: Option.some(1000) }),
      });
      expect(Result.isFailure(bundle) && bundle.failure.reason).toBe("LimitExceeded");
    });

    test("limit names, defaults and messages match the other formats' ZipLimits", () => {
      expect(DEFAULT_BUNDLE_LIMITS).toEqual({
        maxEntries: 10_000,
        maxEntrySize: 256 * 1024 * 1024,
        maxTotalSize: 512 * 1024 * 1024,
      });
      const zip = zipSync({
        "Index/A.iwa": new Uint8Array(600),
        "Index/B.iwa": new Uint8Array(600),
      });
      const detail = (limits: BundleLimits) => {
        const bundle = openBundle(zip, { limits: Option.some(limits) });
        return Result.isFailure(bundle) ? bundle.failure.detail : "ok";
      };
      expect(detail({ maxEntries: Option.some(1) })).toBe("more than 1 zip entries");
      expect(detail({ maxEntrySize: Option.some(500) })).toBe(
        "Index/A.iwa is 600 bytes uncompressed, over the 500-byte limit",
      );
      expect(detail({ maxTotalSize: Option.some(1000) })).toBe(
        "the parts read exceed the 1000-byte total limit",
      );
      // a limit given as none keeps its default
      expect(detail({ maxEntrySize: Option.none() })).toBe("ok");
    });

    it.effect("a reader's limit failure is a DocumentParseError with code LimitExceeded", () =>
      Effect.gen(function* () {
        const result = yield* Effect.result(
          Keynote.makeKeynoteReader({
            limits: Option.some({ maxEntrySize: Option.some(10) }),
          }).read(bytes(yield* fixture("simple-oneslide.key"))),
        );
        assert(Result.isFailure(result), "expected a failure");
        expect(result.failure).toMatchObject({
          _tag: "DocumentParseError",
          format: "keynote",
          code: Option.some("LimitExceeded"),
        });
        expect(result.failure.reason).toContain("LimitExceeded");
        assert(result.failure.cause instanceof IworkError, "expected an IworkError cause");
        expect(result.failure.cause.reason).toBe("LimitExceeded");
      }),
    );

    it.effect("an unzipped package directory opens through FileSystem", () =>
      Effect.gen(function* () {
        const files: Record<string, Uint8Array> = unzipSync(yield* fixture("simple-oneslide.key"), {
          filter: (unzipFileInfo) => unzipFileInfo.name.startsWith("Index/"),
        });
        const fixtureInfo = yield* statFixture("simple-oneslide.key");
        const fs = FileSystem.makeNoop({
          readDirectory: () => Effect.succeed(["Index", ...Object.keys(files), "Data/x.jpg"]),
          stat: (path) =>
            Effect.succeed({
              ...fixtureInfo,
              type: "File",
              size: ByteSize.bytes(files[path.slice("/deck.key/".length)]?.length ?? 0),
            }),
          readFile: (path) => Effect.succeed(files[path.slice("/deck.key/".length)]!),
        });
        const bundle = yield* openBundleDirectory("/deck.key/").pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
        );
        expect(Array.sort(Object.keys(bundle.components), Order.String)).toEqual(
          Array.sort(Object.keys(files), Order.String),
        );
        expect(bundle.entries).toContain("Data/x.jpg");
      }),
    );
  });

  describe("readers: component failures", () => {
    it.effect("name the component and keep the IworkError as the cause", () =>
      Effect.gen(function* () {
        const deck = yield* corrupted("Index/Slide-8060.iwa", new Uint8Array([0x00, 5, 0, 0, 1]));
        const result = yield* Effect.result(Keynote.makeKeynoteReader().read(bytes(deck)));
        assert(Result.isFailure(result), "expected a failure");
        const error: DocumentParseError = result.failure;
        expect(error.reason).toMatch(
          /^Failed to read keynote: Truncated: Index\/Slide-8060\.iwa, offset 4: /,
        );
        assert(isIworkError(error.cause));
        expect(error.cause.reason).toBe("Truncated");
      }),
    );

    it.effect("a bad payload names its object", () =>
      Effect.gen(function* () {
        // a TSWP.StorageArchive (type 2001) whose payload has an unsupported wire type
        const slide = chunk(new Uint8Array(record(42, [{ type: 2001, payload: [0x0b] }])));
        const result = yield* Effect.result(
          Keynote.makeKeynoteReader().read(bytes(yield* corrupted("Index/Slide-8060.iwa", slide))),
        );
        expect(Result.isFailure(result) && result.failure.reason).toMatch(
          /Index\/Slide-8060\.iwa, object 42, offset 0/,
        );
      }),
    );

    it.effect("lenient mode skips the component with a warning", () =>
      Effect.gen(function* () {
        const deck = yield* corrupted("Index/Slide-8060.iwa", new Uint8Array([0x00, 5, 0, 0, 1]));
        const doc = yield* Keynote.makeKeynoteReader({ lenient: Option.some(true) }).read(
          bytes(deck),
        );
        expect(Keynote.Keynote.is(doc)).toBe(true);
      }),
    );
  });

  // ----------------------------------------------------------------------------
  // Fuzzing: random and mutated input must fail with an IworkError, never a
  // defect (RangeError, TypeError, ...) or a hang. Seeded, so failures replay.
  // ----------------------------------------------------------------------------

  describe("fuzz", () => {
    /** The fixture's chunked bytes, its stream, and a compressed block of it. */
    const inputs = Effect.fn("inputs")(function* () {
      const iwa = yield* fixture("simple-oneslide.iwa");

      const stream = dechunk(iwa);
      return { iwa, stream, block: compressBlock(stream.subarray(0, 512)) };
    });

    it.effect("decompressBlock", () =>
      Effect.gen(function* () {
        const { block } = yield* inputs();
        const rand = prng(1);
        for (let index = 0; index < 3000; index++) {
          const input = index % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, block);
          survives(() => decompressBlock(input), input);
        }
      }),
    );

    it.effect("dechunk", () =>
      Effect.gen(function* () {
        const { iwa } = yield* inputs();
        const rand = prng(2);
        for (let index = 0; index < 1000; index++) {
          const input = index % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, iwa);
          survives(() => dechunk(input), input);
        }
      }),
    );

    it.effect("dechunk over the bvxn (LZFSE container) fixture", () =>
      Effect.gen(function* () {
        const iwa = yield* fixture("bvxn-operationstorage.iwa");
        const rand = prng(5);
        for (let index = 0; index < 1000; index++) {
          const input = index % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, iwa);
          survives(() => dechunk(input), input);
        }
      }),
    );

    test("parseMessage and readVarint", () => {
      const rand = prng(3);
      for (let index = 0; index < 3000; index++) {
        const input = randomBytes(rand, 48);
        survives(() => parseMessage(input), input);
        survives(() => readVarint(input, 0), input);
      }
    });

    it.effect("decodeArchiveStream", () =>
      Effect.gen(function* () {
        const { stream } = yield* inputs();
        const rand = prng(4);
        for (let index = 0; index < 1000; index++) {
          const input = index % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, stream);
          survives(() => decodeArchiveStream(input), input);
        }
      }),
    );
  });
});
