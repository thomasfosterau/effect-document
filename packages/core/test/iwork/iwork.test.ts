import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { zipSync } from "fflate";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { compressBlock, decompressBlock } from "../../src/iwork/snappy.ts";
import { chunk, dechunk } from "../../src/iwork/iwa.ts";
import { decompressContainer, decompressLzvn, isLzfseContainer } from "../../src/iwork/lzfse.ts";
import { decodeArchiveStream } from "../../src/iwork/archive.ts";
import { parseMessage, readVarint } from "../../src/iwork/protobuf.ts";
import { openBundle } from "../../src/iwork/bundle.ts";
import * as Keynote from "../../src/iwork/keynote.ts";
import { bvxContainer } from "./encode.ts";
import { fixture } from "./fixture.ts";

layer(NodeServices.layer)((it) => {
  describe("Snappy block codec", () => {
    test("literals-only compress then decompress is identity", () => {
      const data = new Uint8Array(5000).map((_, index) => (index * 7) % 256);
      const round = decompressBlock(compressBlock(data));
      expect(round).toEqual(data);
    });

    it.effect("decompresses a real Apple IWA's first block to 64 KiB (multi-chunk)", () =>
      Effect.gen(function* () {
        // the multi-chunk fixture's first block is a full 64 KiB uncompressed slice
        const stream = dechunk(yield* fixture("multi-chunk.iwa"));
        expect(stream.length).toBeGreaterThan(65536);
      }),
    );
  });

  describe("IWA framing", () => {
    it.effect("dechunks a real Apple .iwa file", () =>
      Effect.gen(function* () {
        const stream = dechunk(yield* fixture("simple-oneslide.iwa"));
        expect(stream.length).toBeGreaterThan(0);
      }),
    );

    it.effect("chunk(dechunk(x)) round-trips byte-for-byte", () =>
      Effect.gen(function* () {
        const stream = dechunk(yield* fixture("simple-oneslide.iwa"));
        expect(dechunk(chunk(stream))).toEqual(stream);
      }),
    );

    test("rejects a bad chunk type or a truncated chunk at its offset", () => {
      expect(() => dechunk(new Uint8Array([0x01, 0, 0, 0]))).toThrow(
        /offset 0[\s\S]*chunk type 0x00/,
      );
      expect(() => dechunk(new Uint8Array([0x00, 5, 0, 0, 1]))).toThrow(/offset 4[\s\S]*IWA chunk/);
    });
  });

  describe("LZFSE container (bvx*) framing", () => {
    it.effect("dechunks a real Apple bvxn component and parses its object stream", () =>
      Effect.gen(function* () {
        // Index/OperationStorage.iwa of issue-32.numbers: one 1843-byte LZVN
        // block plus the end-of-stream block
        const iwa = yield* fixture("bvxn-operationstorage.iwa");
        expect(isLzfseContainer(iwa)).toBe(true);
        const stream = dechunk(iwa);
        expect(stream.length).toBe(1843);
        const objects = decodeArchiveStream(stream);
        expect(objects.length).toBeGreaterThan(0);
        expect(
          objects.every(
            (iworkObject) =>
              iworkObject.identifier > 0n && Array.isReadonlyArrayNonEmpty(iworkObject.messages),
          ),
        ).toBe(true);
      }),
    );

    test("a hand-built bvxn or bvx- container round-trips through dechunk", () => {
      const stream = new Uint8Array(1000).map((_, index) => (index * 31) % 256);
      expect(dechunk(bvxContainer(stream, "lzvn"))).toEqual(stream);
      expect(dechunk(bvxContainer(stream, "raw"))).toEqual(stream);
      expect(decompressContainer(bvxContainer([...stream], "lzvn"))).toEqual(stream);
    });

    test("concatenates several blocks before the end-of-stream block", () => {
      const raw = bvxContainer([1, 2, 3], "raw").subarray(0, 8 + 3);
      const lzvn = bvxContainer([4, 5], "lzvn").subarray(0, 12 + 11);
      const end = new Uint8Array([0x62, 0x76, 0x78, 0x24]);
      expect(dechunk(new Uint8Array([...raw, ...lzvn, ...end]))).toEqual(
        new Uint8Array([1, 2, 3, 4, 5]),
      );
    });

    test("bvx1 / bvx2 (LZFSE proper) fail with a clear typed error", () => {
      for (const magic of [0x31, 0x32]) {
        const data = new Uint8Array([0x62, 0x76, 0x78, magic, 0, 0, 0, 0]);
        expect(() => dechunk(data)).toThrow(/LZFSE-compressed.*not supported/);
      }
    });

    test("an unknown bvx magic is rejected", () => {
      expect(() => dechunk(new Uint8Array([0x62, 0x76, 0x78, 0x30, 0, 0, 0, 0]))).toThrow(
        /unknown block magic bvx0/,
      );
    });

    test("decompressLzvn expands literals and overlapping matches", () => {
      // sml_d (L=1, M=3, D=1): literal "a" then a match splatting it; sml_m (M=5)
      // reuses the previous distance: run-length expansion
      const payload = new Uint8Array([0x40, 0x01, 0x61, 0xf5, 0x06, 0, 0, 0, 0, 0, 0, 0]);
      expect(new TextDecoder().decode(decompressLzvn(payload, 9))).toBe("aaaaaaaaa");
    });
  });

  describe("Protobuf wire reader", () => {
    test("parses varint and length-delimited fields", () => {
      // field 1 = varint 5 ; field 2 = "hi"
      const fields = parseMessage(new Uint8Array([0x08, 0x05, 0x12, 0x02, 0x68, 0x69]));
      expect(fields[0]).toMatchObject({ field: 1, wire: 0, value: 5 });
      expect(fields[1]).toMatchObject({ field: 2, wire: 2 });
      expect(new TextDecoder().decode(fields[1]!.bytes)).toBe("hi");
    });

    test("parses fixed 32- and 64-bit fields", () => {
      // field 1 = fixed64 2^32 + 1 ; field 2 = fixed32 258
      const fields = parseMessage(new Uint8Array([0x09, 1, 0, 0, 0, 1, 0, 0, 0, 0x15, 2, 1, 0, 0]));
      expect(fields).toEqual([
        { field: 1, wire: 1, value: 2 ** 32 + 1, raw: new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0]) },
        { field: 2, wire: 5, value: 258, raw: new Uint8Array([2, 1, 0, 0]) },
      ]);
    });

    test("reads multi-byte varints at an offset", () => {
      expect(readVarint(new Uint8Array([0xff, 0xac, 0x02]), 1)).toEqual({ value: 300, pos: 3 });
      expect(() => readVarint(new Uint8Array(11).fill(0xff), 0)).toThrow(
        /varint of at most 10 bytes/,
      );
    });

    test("truncated fields and unknown wire types fail with their offset", () => {
      expect(() => parseMessage(new Uint8Array([0x08, 0x01, 0x12, 0x05, 0x68]))).toThrow(
        /offset 4: protobuf: Expected a complete value/,
      );
      expect(() => parseMessage(new Uint8Array([0x09, 1, 2, 3]))).toThrow(
        /offset 1: protobuf: Expected a complete value/,
      );
      expect(() => parseMessage(new Uint8Array([0x08, 0x80]))).toThrow(
        /offset 2: protobuf: Expected a complete value/,
      );
      expect(() => parseMessage(new Uint8Array([0x08, 0x01, 0x0b]))).toThrow(
        /offset 2[\s\S]*unsupported wire type 3 \(field 1\)/,
      );
    });
  });

  describe("Keynote reader (real .key fixture)", () => {
    it.effect("extracts slide text into a conforming presentation document", () =>
      Effect.gen(function* () {
        const doc = yield* Keynote.makeKeynoteReader().read(
          bytes(yield* fixture("simple-oneslide.key")),
        );
        expect(Keynote.Keynote.is(doc)).toBe(true);
        const ss = doc.blocks.find((block) => Predicate.isTagged(block, "SlideShow"));
        assert(ss !== undefined && Predicate.isTagged(ss, "SlideShow"));
        expect(ss.slides).toHaveLength(1);
        const text = blocksToText(doc.blocks);
        expect(text).toContain("Example Presentation");
        expect(text).toContain("This is a subtitle.");
        // the inline-image placeholder (U+FFFC) is stripped
        expect(text).not.toContain("￼");
      }),
    );
  });

  describe("encrypted documents", () => {
    test("are refused with a clear error", () => {
      // a zip containing a top-level .iwph (password-hint) marker
      const zip = zipSync({ ".iwph": new Uint8Array([1]), "Index/Document.iwa": new Uint8Array() });
      const result = openBundle(zip);
      expect(Result.isFailure(result) && result.failure.reason).toBe("Encrypted");
      expect(Result.isFailure(result) && result.failure.message).toMatch(/encrypted/);
    });
  });
});
