import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import { assert, describe, expect, test } from "vite-plus/test";
import * as ByteSize from "effect/ByteSize";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import { unzipSync, zipSync } from "fflate";
import { bytes, type ParseError } from "@thomasfosterau/effect-document";
import { decodeArchiveStream, decodeIwa } from "../../src/iwork/archive.ts";
import {
  type BundleLimits,
  DEFAULT_BUNDLE_LIMITS,
  openBundle,
  openBundleDirectory,
} from "../../src/iwork/bundle.ts";
import { IworkError, isIworkError } from "../../src/iwork/errors.ts";
import { chunk, dechunk } from "../../src/iwork/iwa.ts";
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
const failure = (f: () => void): IworkError => {
  const r = Result.try({ try: f, catch: (e) => e });
  assert(Result.isFailure(r) && r.failure instanceof IworkError, "expected an IworkError");
  return r.failure;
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
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const randomBytes = (rand: () => number, max: number): Uint8Array =>
  new Uint8Array(Math.floor(rand() * max)).map(() => Math.floor(rand() * 256));

/** Flip, overwrite, truncate or splice a few bytes of a valid input. */
const mutate = (rand: () => number, input: Uint8Array): Uint8Array => {
  let out: Uint8Array = input.slice();
  const edits = 1 + Math.floor(rand() * 4);
  for (let i = 0; i < edits && out.byteLength > 0; i++) {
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

/** Run `f`, which may succeed or throw only an `IworkError`. */
const survives = (f: () => void, input: Uint8Array): void => {
  const r = Result.try({ try: f, catch: (e) => e });
  if (Result.isFailure(r) && !(r.failure instanceof IworkError))
    assert.fail(`defect on input [${Array.from(input).join(",")}]: ${String(r.failure)}`);
};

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
      const e = failure(() => dechunk(iwa));
      expect(e.offset).toEqual(Option.some(4 + 3));
      const big = chunk(new Uint8Array(1000));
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
      const e = failure(() => decodeArchiveStream(stream));
      expect(e.reason).toBe("Truncated");
      expect(e.objectId).toEqual(Option.some(7n));
      expect(e.message).toMatch(/object 7, offset \d+: payload needs 5 bytes, only 3 left/);
    });

    test("a truncated ArchiveInfo fails", () => {
      const stream = new Uint8Array(record(7, [{ type: 1, payload: [] }]));
      expect(failure(() => decodeArchiveStream(stream.subarray(0, 3))).reason).toBe("Truncated");
    });

    test("a missing identifier, type or length is an error, not 0", () => {
      expect(
        failure(() => decodeArchiveStream(new Uint8Array(record(undefined, [])))).message,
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
      const e = failure(() => parseMessage(new Uint8Array([0x08, 0x01, 0x12, 0x05, 0x68])));
      expect(e.reason).toBe("Truncated");
      expect(e.offset).toEqual(Option.some(4));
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
      const r = openBundle(new TextEncoder().encode("not a zip at all"));
      expect(Result.isFailure(r) && r.failure.reason).toBe("NotZip");
    });

    it.effect("only components are inflated; media is read on demand", () =>
      Effect.gen(function* () {
        const zip = zipSync({
          "Index/Document.iwa": chunk(new Uint8Array(record(1, []))),
          "Data/big.bin": new Uint8Array(100_000),
        });
        const r = openBundle(zip, { limits: Option.some({ maxEntrySize: Option.some(1000) }) });
        assert(Result.isSuccess(r), "expected the bundle to open");
        const bundle = r.success;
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
        const r = openBundle(zip, { limits: Option.some(limits) });
        return Result.isFailure(r) ? r.failure.reason : "ok";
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
      const r = openBundle(nested, { limits: Option.some({ maxTotalSize: Option.some(1000) }) });
      expect(Result.isFailure(r) && r.failure.reason).toBe("LimitExceeded");
    });

    test("limit names, defaults and messages match OOXML's OpcLimits", () => {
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
        const r = openBundle(zip, { limits: Option.some(limits) });
        return Result.isFailure(r) ? r.failure.detail : "ok";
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

    it.effect("a reader's limit failure is a ParseError with code LimitExceeded", () =>
      Effect.gen(function* () {
        const r = yield* Effect.result(
          Keynote.makeKeynoteReader({
            limits: Option.some({ maxEntrySize: Option.some(10) }),
          }).read(bytes(yield* fixture("simple-oneslide.key"))),
        );
        assert(Result.isFailure(r), "expected a failure");
        expect(r.failure).toMatchObject({
          _tag: "ParseError",
          format: "keynote",
          code: Option.some("LimitExceeded"),
        });
        expect(r.failure.reason).toContain("LimitExceeded");
        assert(r.failure.cause instanceof IworkError, "expected an IworkError cause");
        expect(r.failure.cause.reason).toBe("LimitExceeded");
      }),
    );

    it.effect("an unzipped package directory opens through FileSystem", () =>
      Effect.gen(function* () {
        const files: Record<string, Uint8Array> = unzipSync(yield* fixture("simple-oneslide.key"), {
          filter: (f) => f.name.startsWith("Index/"),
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
        expect(Arr.sort(Object.keys(bundle.components), Order.String)).toEqual(
          Arr.sort(Object.keys(files), Order.String),
        );
        expect(bundle.entries).toContain("Data/x.jpg");
      }),
    );
  });

  describe("readers: component failures", () => {
    it.effect("name the component and keep the IworkError as the cause", () =>
      Effect.gen(function* () {
        const deck = yield* corrupted("Index/Slide-8060.iwa", new Uint8Array([0x00, 5, 0, 0, 1]));
        const r = yield* Effect.result(Keynote.makeKeynoteReader().read(bytes(deck)));
        assert(Result.isFailure(r), "expected a failure");
        const e: ParseError = r.failure;
        expect(e.reason).toMatch(
          /^Failed to read keynote: Truncated: Index\/Slide-8060\.iwa, offset 4: /,
        );
        assert(isIworkError(e.cause));
        expect(e.cause.reason).toBe("Truncated");
      }),
    );

    it.effect("a bad payload names its object", () =>
      Effect.gen(function* () {
        // a TSWP.StorageArchive (type 2001) whose payload has an unsupported wire type
        const slide = chunk(new Uint8Array(record(42, [{ type: 2001, payload: [0x0b] }])));
        const r = yield* Effect.result(
          Keynote.makeKeynoteReader().read(bytes(yield* corrupted("Index/Slide-8060.iwa", slide))),
        );
        expect(Result.isFailure(r) && r.failure.reason).toMatch(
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
        for (let i = 0; i < 3000; i++) {
          const input = i % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, block);
          survives(() => decompressBlock(input), input);
        }
      }),
    );

    it.effect("dechunk", () =>
      Effect.gen(function* () {
        const { iwa } = yield* inputs();
        const rand = prng(2);
        for (let i = 0; i < 1000; i++) {
          const input = i % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, iwa);
          survives(() => dechunk(input), input);
        }
      }),
    );

    test("parseMessage and readVarint", () => {
      const rand = prng(3);
      for (let i = 0; i < 3000; i++) {
        const input = randomBytes(rand, 48);
        survives(() => parseMessage(input), input);
        survives(() => readVarint(input, 0), input);
      }
    });

    it.effect("decodeArchiveStream", () =>
      Effect.gen(function* () {
        const { stream } = yield* inputs();
        const rand = prng(4);
        for (let i = 0; i < 1000; i++) {
          const input = i % 2 === 0 ? randomBytes(rand, 64) : mutate(rand, stream);
          survives(() => decodeArchiveStream(input), input);
        }
      }),
    );
  });
});
