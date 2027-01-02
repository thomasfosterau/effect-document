import * as Record from "effect/Record";
import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import * as Result from "effect/Result";
import * as Effect from "effect/Effect";
import { strToU8, zipSync } from "fflate";
import { bytes, SourcePosition } from "@thomasfosterau/effect-document/Io";
import {
  DEFAULT_OPC_LIMITS,
  decodePart,
  OpcError,
  OpcReader,
  resolveTarget,
  XmlPartError,
  zipMtime,
  zipParts,
} from "../../../src/ooxml/shared/index.ts";
import { makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";
import { makePptxReader } from "../../../src/ooxml/pptx/index.ts";
import { makeXlsxReader, makeXlsxWriter } from "../../../src/ooxml/xlsx/index.ts";
import { cell, document, para, str, worksheet } from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Record.map(files, (value) => (Predicate.isString(value) ? strToU8(value) : value)));

/** `text` as UTF-16LE bytes (ASCII and Latin-1 only), with a BOM if `bom`. */
const utf16le = (text: string, bom: boolean) => {
  const out = new Uint8Array((bom ? 2 : 0) + text.length * 2);
  if (bom) out.set([0xff, 0xfe]);
  for (let index = 0; index < text.length; index++)
    out[(bom ? 2 : 0) + 2 * index] = text.charCodeAt(index);
  return out;
};

/** A one-paragraph DOCX, written by our writer. */
const docx = () =>
  Effect.gen(function* () {
    const out = yield* makeDocxWriter().write(trustAs(document([para([str("hi")])])));

    assert(Predicate.isTagged(out, "Bytes"), "expected bytes");
    return out;
  });

describe("OpcReader", () => {
  test("inflates parts lazily and matches part names case-insensitively", () => {
    const pkg = new OpcReader(
      zip({ "Word/Document.xml": "<a/>", "media/big.bin": new Uint8Array(1000) }),
    );
    expect(pkg.partNames).toContain("media/big.bin");
    expect(pkg.text("word/document.xml")).toEqual(Option.some("<a/>"));
    expect(Option.isSome(pkg.bytes("/WORD/document.XML"))).toBe(true);
    expect(pkg.bytes("missing.xml")).toEqual(Option.none());
  });

  test("enforces entry-count, per-part and total limits", () => {
    const data = zip({ "a.xml": "x".repeat(100), "b.xml": "y".repeat(100), "c.xml": "z" });
    expect(() => new OpcReader(data, { maxEntries: Option.some(2) })).toThrow(
      /more than 2 zip entries/,
    );
    expect(() => new OpcReader(data, { maxEntrySize: Option.some(50) }).bytes("a.xml")).toThrow(
      /a\.xml is 100 bytes uncompressed, over the 50-byte limit/,
    );
    const pkg = new OpcReader(data, { maxTotalSize: Option.some(150) });
    pkg.bytes("a.xml");
    expect(() => pkg.bytes("b.xml")).toThrow(/exceed the 150-byte total limit/);
    expect(Option.isSome(pkg.bytes("c.xml"))).toBe(true);
  });

  test("a zip bomb part is refused before inflating", () => {
    const bomb = zipSync({ "x.xml": new Uint8Array(20 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(100 * 1024);
    expect(() =>
      new OpcReader(bomb, { maxEntrySize: Option.some(1024 * 1024) }).bytes("x.xml"),
    ).toThrow(OpcError);
  });

  test("percent-decodes relationship targets and keeps external ones as-is", () => {
    expect(resolveTarget("word", "media/my%20image.png")).toBe("word/media/my image.png");
    const pkg = new OpcReader(
      zip({
        "word/_rels/document.xml.rels":
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="r1" Type="t/image" Target="media/a%20b.png"/>` +
          `<Relationship Id="r2" Type="t/hyperlink" Target="https://x.example/a%20b" TargetMode="External"/>` +
          `</Relationships>`,
      }),
    );
    expect(pkg.rels("word/document.xml").map((rel) => [rel.target, rel.external])).toEqual([
      ["word/media/a b.png", false],
      ["https://x.example/a%20b", true],
    ]);
  });

  test("decodes UTF-16 parts by BOM or by their first bytes", () => {
    expect(decodePart(utf16le("<a>é</a>", true))).toBe("<a>é</a>");
    expect(decodePart(utf16le(`<?xml version="1.0" encoding="UTF-16"?><a/>`, false))).toContain(
      "<a/>",
    );
    expect(decodePart(new Uint8Array([0xfe, 0xff, 0, 0x3c, 0, 0x61, 0, 0x2f, 0, 0x3e]))).toBe(
      "<a/>",
    );
    expect(decodePart(new Uint8Array([0xef, 0xbb, 0xbf, 0x3c, 0x62, 0x2f, 0x3e]))).toBe("<b/>");
  });

  test("malformed XML reports the part, line and column", () => {
    const pkg = new OpcReader(zip({ "p.xml": "<a>\n  <b></a>" }));
    const result = Result.flip(Result.try(() => pkg.xml("p.xml")));
    assert(
      Result.isSuccess(result) && result.success instanceof XmlPartError,
      "expected an XmlPartError",
    );
    expect(result.success.part).toBe("p.xml");
    expect(result.success.failure.position).toEqual({ line: 2, column: 4 });
    expect(result.success.cause).toBeUndefined();
  });

  test("a fault in the markup itself keeps effect-xml's tagged error as its cause", () => {
    const pkg = new OpcReader(zip({ "p.xml": "<a>&e;</a>" }));
    const result = Result.flip(Result.try(() => pkg.xml("p.xml")));
    expect(Result.getOrUndefined(result)).toMatchObject({ cause: { _tag: "InvalidEntity" } });
  });

  test("the zip timestamp is the DOS epoch in local fields, whatever the zone", () => {
    // fflate reads these local fields; CI runs this west of UTC (TZ in ci.yml)
    const date = zipMtime();
    expect([
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
    ]).toEqual([1980, 0, 1, 0, 0]);
  });

  it.effect("zip output is byte-deterministic", () =>
    Effect.gen(function* () {
      expect(zipParts({ "a.xml": "<a/>" })).toEqual(zipParts({ "a.xml": "<a/>" }));
      // Every entry's DOS timestamp is the DOS epoch: time 0, date 1980-01-01.
      const out = zipParts({ "a.xml": "<a/>", "b.xml": "<b/>" });
      const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
      const stamps = Array.from({ length: out.length - 3 }, (_, at) => at)
        .filter((at) => view.getUint32(at, true) === 0x04_03_4b_50) // a local file header
        .map((at) => [view.getUint16(at + 10, true), view.getUint16(at + 12, true)]);
      const epoch = [0, (0 << 9) | (1 << 5) | 1];
      expect(stamps).toEqual([epoch, epoch]);
      const doc = document([worksheet("S", [[cell.number(1)]])]);
      const write = () => makeXlsxWriter().write(trustAs(doc));
      expect(yield* write()).toEqual(yield* write());
    }),
  );
});

describe("readers", () => {
  it.effect(
    "a package of the wrong type fails with WrongPackageType instead of reading empty",
    () =>
      Effect.gen(function* () {
        const pptx = yield* Effect.flip(makePptxReader().read(yield* docx()));
        expect(pptx.reason).toContain("WrongPackageType");
        const xlsx = yield* Effect.flip(makeXlsxReader().read(yield* docx()));
        expect(xlsx.reason).toContain("WrongPackageType");
        expect((yield* makeDocxReader().read(yield* docx())).blocks).toHaveLength(1);
      }),
  );

  it.effect("reader limits apply and fail with a DocumentParseError", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        makeDocxReader({ limits: Option.some({ maxEntrySize: Option.some(10) }) }).read(
          yield* docx(),
        ),
      );
      expect(error).toMatchObject({
        _tag: "DocumentParseError",
        format: "docx",
        code: Option.some("LimitExceeded"),
      });
      expect(error.reason).toContain("LimitExceeded");
    }),
  );

  test("a limit given as none keeps its default", () => {
    const data = zip({ "a.xml": "x".repeat(100) });
    expect(DEFAULT_OPC_LIMITS).toEqual({
      maxEntries: 10_000,
      maxEntrySize: 256 * 1024 * 1024,
      maxTotalSize: 512 * 1024 * 1024,
    });
    expect(new OpcReader(data, { maxEntrySize: Option.none() }).text("a.xml")).toEqual(
      Option.some("x".repeat(100)),
    );
  });

  it.effect("malformed XML in a part carries its position", () =>
    Effect.gen(function* () {
      const pkg = zip({
        "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="x/officeDocument" Target="word/document.xml"/></Relationships>`,
        "word/document.xml": "<w:document>\n<w:body></w:document>",
      });
      const error = yield* Effect.flip(makeDocxReader().read(bytes(pkg)));
      expect(error.reason).toContain("/word/document.xml");
      expect(error.code).toEqual(Option.some("MalformedXml"));
      expect(error.position).toEqual(
        Option.some(
          SourcePosition.make({
            row: Option.some(2),
            column: Option.some(2),
            part: Option.some("word/document.xml"),
          }),
        ),
      );
    }),
  );
});
