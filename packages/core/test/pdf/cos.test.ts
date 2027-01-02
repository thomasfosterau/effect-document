import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { blocksToText, document, para, str } from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes } from "@thomasfosterau/effect-document/Io";
import {
  type PdfFeature,
  extractPageText,
  makePdfReader,
  makePdfWriter,
} from "../../src/pdf/index.ts";
import {
  PdfBuilder,
  PdfFile,
  type PdfLimits,
  type PdfObject,
  applyFilter,
  bytesToLatin1,
  decodeFilters,
  flateEncode,
  isDict,
  isRef,
  isStream,
  latin1ToBytes,
  parseContentStream,
  MAX_OBJECT_NESTING,
  PdfSyntaxError,
  parseObject,
  pdfArray,
  pdfDict,
  pdfName,
  pdfRef,
  pdfStream,
  pdfString,
  pdfTextString,
  rewritePdf,
  serializeObject,
} from "../../src/pdf/cos/index.ts";

const enc = latin1ToBytes;
const parse = (state: string): PdfObject => parseObject(enc(state));
const text = (options: PdfObject): string =>
  Predicate.isTagged(options, "String") ? bytesToLatin1(options.bytes) : "?";

/** Where the file says object `num` is. */
const tagOf = (file: PdfFile, num: number) =>
  Option.map(file.entry(num), (xrefEntry) => xrefEntry._tag);

const concat = (parts: ReadonlyArray<Uint8Array | string>): Uint8Array => {
  const bufs = parts.map((part) => (Predicate.isString(part) ? enc(part) : part));
  const out = new Uint8Array(bufs.reduce((total, buf) => total + buf.length, 0));
  let pos = 0;
  for (const buf of bufs) {
    out.set(buf, pos);
    pos += buf.length;
  }
  return out;
};

const pdfBytes = (body: string, title?: string) =>
  Effect.gen(function* () {
    const content = yield* makePdfWriter().write(
      trustAs<PdfFeature>(document([para([str(body)])], title === undefined ? {} : { title })),
    );

    assert(Predicate.isTagged(content, "Bytes"), "expected bytes");
    return content.bytes;
  });

describe("object parser", () => {
  test("scalars, names and references", () => {
    expect(parse("42")).toBe(42);
    expect(parse("-3.5")).toBe(-3.5);
    expect(parse(".25")).toBe(0.25);
    expect(parse("true")).toBe(true);
    expect(parse("null")).toBe(null);
    expect(parse("/A#20B")).toEqual(pdfName("A B"));
    expect(parse("12 0 R")).toEqual(pdfRef(12, 0));
    const value = parse("[1 0 R 2 /X 3 4]");
    expect(value).toEqual(pdfArray([pdfRef(1, 0), 2, pdfName("X"), 3, 4]));
  });

  test("literal strings: escapes, balanced parentheses, octal, line continuations", () => {
    expect(text(parse("(a(b)c)"))).toBe("a(b)c");
    expect(text(parse("(\\(\\)\\\\\\n\\t)"))).toBe("()\\\n\t");
    expect(text(parse("(\\101\\7a)"))).toBe("A\x07a");
    expect(text(parse("(one\\\ntwo)"))).toBe("onetwo");
    expect(text(parse("(cr\r\nlf)"))).toBe("cr\nlf");
  });

  test("hex strings ignore whitespace and pad an odd final digit", () => {
    expect(text(parse("<48 65 6C6C 6F>"))).toBe("Hello");
    expect(text(parse("<414>"))).toBe("A@");
  });

  test("dictionaries, comments and nesting", () => {
    const data = parse("<< /Type /Page % a comment\n /Kids [ << /A 1 >> ] /Empty >>");
    expect(isDict(data)).toBe(true);
    if (!isDict(data)) return;
    expect(data.entries.get("Type")).toEqual(pdfName("Page"));
    expect(data.entries.get("Empty")).toBe(null);
  });

  test("streams honour a correct /Length and recover from a wrong one", () => {
    const good = parse("<< /Length 5 >>\nstream\nhello\nendstream");
    expect(isStream(good) && bytesToLatin1(good.data)).toBe("hello");
    const bad = parse("<< /Length 99 >>\nstream\r\nhello world\r\nendstream");
    expect(isStream(bad) && bytesToLatin1(bad.data)).toBe("hello world");
  });

  test("serializing and re-parsing is the identity", () => {
    const pdfDictResult = pdfDict({
      Name: pdfName("A B/C"),
      Str: pdfString(enc("p(a)r\\e\n\xff")),
      Hex: pdfString(Uint8Array.of(0, 1, 254), true),
      Arr: pdfArray([1, -2.5, 0.000001, true, null, pdfRef(3, 1)]),
      Text: pdfTextString("Ünïcode ✓"),
    });
    expect(parseObject(serializeObject(pdfDictResult))).toEqual(pdfDictResult);
    const pdfStreamResult = pdfStream(
      pdfDict({ Type: pdfName("X") }),
      Uint8Array.of(0, 255, 10, 13),
    );
    const back = parseObject(serializeObject(pdfStreamResult));
    assert(isStream(back));
    expect(Array.from(back.data)).toEqual([0, 255, 10, 13]);
  });
});

describe("content streams", () => {
  test("operators collect their operands", () => {
    const ops = parseContentStream(enc("BT /F1 12 Tf 72 700 Td [(He) -120 (llo)] TJ ET"));
    expect(ops.map((operation) => operation.op)).toEqual(["BT", "Tf", "Td", "TJ", "ET"]);
    expect(ops[1]!.operands).toEqual([pdfName("F1"), 12]);
  });

  test("inline images are skipped as one operation", () => {
    const ops = parseContentStream(
      enc("q BI /W 2 /H 1 /BPC 8 /CS /G ID \x00EI\xff EI Q (after) Tj"),
    );
    expect(ops.map((operation) => operation.op)).toEqual(["q", "BI", "Q", "Tj"]);
    const img = ops[1]!.operands[0];
    assert(isStream(img));
    expect(img.dict.entries.get("W")).toBe(2);
    expect(Array.from(img.data)).toEqual([0x00, 0x45, 0x49, 0xff]);
  });
});

describe("filters", () => {
  test("ASCIIHex, ASCII85 and RunLength", () => {
    expect(bytesToLatin1(applyFilter("ASCIIHexDecode", enc("48 69>")))).toBe("Hi");
    expect(bytesToLatin1(applyFilter("ASCII85Decode", enc("<~9jqo^~>")))).toBe("Man ");
    expect(bytesToLatin1(applyFilter("ASCII85Decode", enc("z9jqo~>")))).toBe("\0\0\0\0Man");
    expect(
      bytesToLatin1(applyFilter("RunLengthDecode", Uint8Array.of(2, 65, 66, 67, 254, 68, 128))),
    ).toBe("ABCDDD");
  });

  test("LZW (the example from the specification)", () => {
    const out = applyFilter(
      "LZWDecode",
      Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01),
      undefined,
    );
    expect(Array.from(out)).toEqual([45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
  });

  test("Flate with a PNG Up predictor, through a filter chain", () => {
    const rows = [
      [1, 2, 3],
      [4, 6, 8],
    ];
    // PNG "Up" (2): each byte stored as the difference from the byte above
    const predicted = Uint8Array.of(2, 1, 2, 3, 2, 3, 4, 5);
    const flated = flateEncode(predicted);
    const hex = enc(
      Array.from(flated, (index) => index.toString(16).padStart(2, "0")).join("") + ">",
    );
    const dict = pdfDict({
      Filter: pdfArray([pdfName("ASCIIHexDecode"), pdfName("FlateDecode")]),
      DecodeParms: pdfArray([null, pdfDict({ Predictor: 12, Columns: 3 })]),
    });
    expect(Array.from(decodeFilters(dict, hex).data)).toEqual(rows.flat());
  });

  test("every PNG predictor type, chosen per row", () => {
    // filtered rows (type byte first) and the raw rows they decode to, worked by hand
    const filtered = [
      [0, 10, 20, 30], // None
      [1, 5, 5, 5], // Sub: + left
      [2, 1, 1, 1], // Up: + above
      [3, 0, 0, 0], // Average: + floor((left + above) / 2)
      [4, 0, 1, 0], // Paeth: + the neighbour nearest left + above - upper-left
      [9, 7, 8, 9], // unknown type: no prediction
    ];
    const raw = [
      [10, 20, 30],
      [5, 10, 15],
      [6, 11, 16],
      [3, 7, 11],
      [3, 8, 11],
      [7, 8, 9],
    ];
    const out = applyFilter(
      "FlateDecode",
      flateEncode(Uint8Array.from(filtered.flat())),
      Option.some(pdfDict({ Predictor: 15, Columns: 3 })),
    );
    expect(Array.from(out)).toEqual(raw.flat());
  });

  test("image filters are reported, not decoded", () => {
    const filters = decodeFilters(
      pdfDict({ Filter: pdfName("DCTDecode") }),
      Uint8Array.of(0xff, 0xd8),
    );
    expect(filters.imageFilter).toEqual(Option.some("DCTDecode"));
    expect(Array.from(filters.data)).toEqual([0xff, 0xd8]);
  });
});

// A file with a cross-reference stream (PNG-predicted) and an object stream.
const xrefStreamPdf = (): Uint8Array => {
  const content = "BT /F1 12 Tf 72 720 Td (Packed objects) Tj ET";
  const members: Array<[number, PdfObject]> = [
    [1, pdfDict({ Type: pdfName("Catalog"), Pages: pdfRef(2) })],
    [2, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray([pdfRef(3)]), Count: 1 })],
    [
      3,
      pdfDict({
        Type: pdfName("Page"),
        Parent: pdfRef(2),
        MediaBox: pdfArray([0, 0, 612, 792]),
        Contents: pdfRef(4),
        Resources: pdfDict({ Font: pdfDict({ F1: pdfRef(5) }) }),
      }),
    ],
    [
      5,
      pdfDict({ Type: pdfName("Font"), Subtype: pdfName("Type1"), BaseFont: pdfName("Helvetica") }),
    ],
  ];
  let header = "";
  let body = "";
  for (const [num, obj] of members) {
    header += `${num} ${body.length} `;
    body += bytesToLatin1(serializeObject(obj)) + " ";
  }
  const objstm = header + body;

  const parts: Array<Uint8Array | string> = ["%PDF-1.5\n"];
  let pos = parts[0]!.length;
  const offsets: Record<number, number> = {};
  const add = (num: number, source: Uint8Array): void => {
    offsets[num] = pos;
    const chunk = concat([`${num} 0 obj\n`, source, "\nendobj\n"]);
    parts.push(chunk);
    pos += chunk.length;
  };
  add(4, serializeObject(pdfStream(pdfDict(), enc(content))));
  add(
    6,
    serializeObject(
      pdfStream(pdfDict({ Type: pdfName("ObjStm"), N: 4, First: header.length }), enc(objstm)),
    ),
  );
  offsets[7] = pos;

  // rows of [type(1) field2(4) field3(2)], PNG Up-predicted
  const rows: number[][] = [];
  const row = (type: number, f2: number, f3: number) =>
    rows.push([
      type,
      (f2 >>> 24) & 255,
      (f2 >>> 16) & 255,
      (f2 >>> 8) & 255,
      f2 & 255,
      f3 >> 8,
      f3 & 255,
    ]);
  row(0, 0, 65535);
  row(2, 6, 0);
  row(2, 6, 1);
  row(2, 6, 2);
  row(1, offsets[4]!, 0);
  row(2, 6, 3);
  row(1, offsets[6]!, 0);
  row(1, offsets[7], 0);
  const predicted: number[] = [];
  rows.forEach((result, index) =>
    predicted.push(
      2,
      ...result.map((bound, innerIndex) => (bound - (rows[index - 1]?.[innerIndex] ?? 0)) & 255),
    ),
  );
  const xref = pdfStream(
    pdfDict({
      Type: pdfName("XRef"),
      Size: 8,
      W: pdfArray([1, 4, 2]),
      Root: pdfRef(1),
      Filter: pdfName("FlateDecode"),
      DecodeParms: pdfDict({ Predictor: 12, Columns: 7 }),
    }),
    flateEncode(Uint8Array.from(predicted)),
  );
  add(7, serializeObject(xref));
  parts.push(`startxref\n${offsets[7]}\n%%EOF\n`);
  return concat(parts);
};

describe("PdfFile", () => {
  it.effect("reads a classic xref table", () =>
    Effect.gen(function* () {
      const file = PdfFile.open(yield* pdfBytes("Hello", "T"));
      expect(file.repaired).toBe(false);
      expect(file.version).toBe("1.7");
      expect(file.pages().length).toBe(1);
      expect(file.encrypted).toBe(false);
    }),
  );

  it.effect("reads cross-reference streams and object streams", () =>
    Effect.gen(function* () {
      const data = xrefStreamPdf();
      const file = PdfFile.open(data);
      expect(file.repaired).toBe(false);
      expect(tagOf(file, 3)).toEqual(Option.some("Compressed"));
      expect(file.pages().length).toBe(1);
      const doc = yield* makePdfReader().read(bytes(data));
      expect(blocksToText(doc.blocks)).toBe("Packed objects");
    }),
  );

  it.effect("repairs a file whose startxref points nowhere", () =>
    Effect.gen(function* () {
      const data = yield* pdfBytes("Survives damage");
      const replaceText = bytesToLatin1(data).replace(/startxref\n\d+/, "startxref\n999999");
      const file = PdfFile.open(enc(replaceText));
      expect(file.repaired).toBe(true);
      expect(blocksToText((yield* makePdfReader().read(bytes(enc(replaceText)))).blocks)).toBe(
        "Survives damage",
      );
    }),
  );

  it.effect("repairs a file with object streams by rescanning their members", () =>
    Effect.gen(function* () {
      const replaceText = bytesToLatin1(xrefStreamPdf()).replace(
        /startxref\n\d+/,
        "startxref\n999999",
      );
      const file = PdfFile.open(enc(replaceText));
      expect(file.repaired).toBe(true);
      expect(tagOf(file, 3)).toEqual(Option.some("Compressed"));
      expect(blocksToText((yield* makePdfReader().read(bytes(enc(replaceText)))).blocks)).toBe(
        "Packed objects",
      );
    }),
  );

  it.effect("repairs a file with no xref table or trailer at all", () =>
    Effect.gen(function* () {
      const bytesToLatin1Text = bytesToLatin1(yield* pdfBytes("No table"));
      const truncated = bytesToLatin1Text.slice(0, bytesToLatin1Text.indexOf("xref\n"));
      expect(blocksToText((yield* makePdfReader().read(bytes(enc(truncated)))).blocks)).toBe(
        "No table",
      );
    }),
  );

  it.effect("repairs shifted object offsets", () =>
    Effect.gen(function* () {
      // junk inserted after the header moves every object
      const bytesToLatin1Text = bytesToLatin1(yield* pdfBytes("Shifted"));
      const shifted = bytesToLatin1Text.replace(
        "%PDF-1.7\n",
        "%PDF-1.7\n% padding padding padding\n",
      );
      expect(blocksToText((yield* makePdfReader().read(bytes(enc(shifted)))).blocks)).toBe(
        "Shifted",
      );
    }),
  );

  it.effect("follows incremental updates (/Prev): the newest object wins", () =>
    Effect.gen(function* () {
      const base = yield* pdfBytes("Body", "Old title");
      const file = PdfFile.open(base);
      const infoRef = file.trailer.entries.get("Info");
      const rootRef = file.trailer.entries.get("Root");
      const prevXref = Number(/startxref\n(\d+)/.exec(bytesToLatin1(base))![1]);
      assert(isRef(infoRef) && isRef(rootRef));
      const infoNum = infoRef.num;
      const objAt = base.length;
      const update = `${infoNum} 0 obj\n<< /Title (New title) >>\nendobj\n`;
      const xrefAt = objAt + update.length;
      const tail =
        `xref\n${infoNum} 1\n${String(objAt).padStart(10, "0")} 00000 n\r\n` +
        `trailer\n<< /Size ${infoNum + 1} /Root ${rootRef.num} 0 R /Info ${infoNum} 0 R /Prev ${prevXref} >>\nstartxref\n${xrefAt}\n%%EOF\n`;
      const updated = concat([base, update, tail]);
      const doc = yield* makePdfReader().read(bytes(updated));
      expect(doc.meta.title).toBe("New title");
      expect(blocksToText(doc.blocks)).toBe("Body");
    }),
  );

  it.effect("rejects non-PDF input and refuses encrypted files", () =>
    Effect.gen(function* () {
      const notPdf = yield* Effect.result(makePdfReader().read(bytes(enc("hello"))));
      expect(notPdf._tag).toBe("Failure");
      const bytesToLatin1Text = bytesToLatin1(yield* pdfBytes("Secret"));
      const encrypted = bytesToLatin1Text.replace(
        "trailer\n<<",
        "trailer\n<</Encrypt << /Filter /Standard /V 1 /R 2 >> ",
      );
      const result = yield* Effect.result(makePdfReader().read(bytes(enc(encrypted))));
      expect(result._tag).toBe("Failure");
      assert(Predicate.isTagged(result, "Failure"));
      expect(result.failure.reason).toContain("encrypted");
    }),
  );

  it.effect("rewritePdf expands object streams and keeps the content", () =>
    Effect.gen(function* () {
      const file = PdfFile.open(xrefStreamPdf());
      const out = rewritePdf(file);
      const again = PdfFile.open(out);
      expect(again.repaired).toBe(false);
      expect(tagOf(again, 3)).toEqual(Option.some("Offset"));
      expect(["Free", undefined]).toContain(Option.getOrUndefined(tagOf(again, 6))); // the object stream itself is gone
      expect(blocksToText((yield* makePdfReader().read(bytes(out))).blocks)).toBe("Packed objects");
    }),
  );

  test("rewritePdf takes more objects than a spread's argument limit", () => {
    const file = PdfFile.open(xrefStreamPdf());
    const count = 300_000;
    // oxlint-disable-next-line effect/avoid-native-object-helpers -- rewritePdf's `overrides` is a ReadonlyMap (its public API)
    const overrides = new Map<number, PdfObject>(
      Array.from({ length: count }, (_, index) => [100 + index, index]),
    );
    const again = PdfFile.open(rewritePdf(file, overrides));
    expect(again.get(100 + count - 1)).toBe(count - 1);
  });

  test("PdfBuilder writes a file PdfFile can read back", () => {
    const pdf = new PdfBuilder();
    const pages = pdf.alloc();
    const page = pdf.add(pdfDict({ Type: pdfName("Page"), Parent: pages }));
    pdf.set(pages, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray([page]), Count: 1 }));
    const root = pdf.add(pdfDict({ Type: pdfName("Catalog"), Pages: pages }));
    const file = PdfFile.open(pdf.build({ root }));
    expect(file.repaired).toBe(false);
    expect(file.pages()[0]!.mediaBox).toEqual([0, 0, 612, 792]); // the default
  });
});

/** `count` levels of `open` … `close` around a `1`. */
const nested = (open: string, close: string, count: number) =>
  enc(open.repeat(count) + "1" + close.repeat(count));

describe("nesting limit", () => {
  const limitExceeded = { _tag: "PdfSyntaxError", code: Option.some("LimitExceeded") };

  test("arrays and dictionaries up to MAX_OBJECT_NESTING parse", () => {
    expect(() => parseObject(nested("[", "]", MAX_OBJECT_NESTING))).not.toThrow();
    expect(() => parseObject(nested("<</A ", ">>", MAX_OBJECT_NESTING))).not.toThrow();
  });

  test.each([
    ["arrays", nested("[", "]", 20_000)],
    ["dictionaries", nested("<</A ", ">>", 20_000)],
    ["arrays and dictionaries", nested("[<</A ", ">>]", 10_000)],
    ["one level too many", nested("[", "]", MAX_OBJECT_NESTING + 1)],
  ])("deeper %s fail with a LimitExceeded PdfSyntaxError", (_, input) => {
    const result = Result.try(() => parseObject(input));
    assert(Result.isFailure(result));
    expect(result.failure).toBeInstanceOf(PdfSyntaxError);
    expect(result.failure).toMatchObject(limitExceeded);
  });

  test("a content stream nested too deeply fails the same way", () => {
    const result = Result.try(() => parseContentStream(enc("[".repeat(20_000) + " TJ")));
    assert(Result.isFailure(result));
    expect(result.failure).toMatchObject(limitExceeded);
  });
});

/** A one-page file: its content stream, and the page's resources and other objects by number. */
const onePage = (
  content: PdfObject,
  resources: PdfObject = pdfDict(),
  others: ReadonlyArray<readonly [number, PdfObject]> = [],
) =>
  concat([
    "%PDF-1.7\n",
    ...[
      [1, pdfDict({ Type: pdfName("Catalog"), Pages: pdfRef(2) })] as const,
      [2, pdfDict({ Type: pdfName("Pages"), Kids: pdfArray([pdfRef(3)]), Count: 1 })] as const,
      [
        3,
        pdfDict({
          Type: pdfName("Page"),
          Parent: pdfRef(2),
          Contents: pdfRef(4),
          Resources: resources,
        }),
      ] as const,
      [4, content] as const,
      ...others,
    ].flatMap(([num, object]) => [`${num} 0 obj\n`, serializeObject(object), "\nendobj\n"]),
    "trailer\n<< /Root 1 0 R >>\n%%EOF\n",
  ]);

const refused = (data: Uint8Array, given: PdfLimits) =>
  Effect.map(
    Effect.flip(makePdfReader({ limits: Option.some(given) }).read(bytes(data))),
    (error) => Option.getOrUndefined(error.code),
  );

const repeats = (most: number): PdfLimits => ({ maxRepeatedWork: Option.some(most) });

const inflated = (data: Uint8Array, max: number) =>
  applyFilter("FlateDecode", data, undefined, max);

describe("decompression limits", () => {
  const MiB = 1024 * 1024;
  const zeros = new Uint8Array(2 * MiB);
  const flate = pdfName("FlateDecode");
  const bomb = (dict: Record<string, PdfObject> = {}) =>
    pdfStream(
      pdfDict({ ...dict, Filter: pdfArray([flate, flate]) }),
      flateEncode(flateEncode(zeros)),
    );
  const limits = { maxStreamSize: Option.some(MiB) };

  it.effect("a stream past the limit fails the read, wherever the file needs it", () =>
    Effect.gen(function* () {
      const type0 = pdfDict({
        Type: pdfName("Font"),
        Subtype: pdfName("Type0"),
        ToUnicode: pdfRef(5),
      });
      const paints = pdfStream(pdfDict(), enc("BT /F 12 Tf (a) Tj ET /X Do"));
      const xrefStream = bytesToLatin1(xrefStreamPdf()).replace(
        /7 0 obj[^]*endobj\n/,
        `7 0 obj\n${bytesToLatin1(serializeObject(bomb({ Type: pdfName("XRef"), W: pdfArray([1, 4, 2]), Size: 8 })))}\nendobj\n`,
      );
      const files = {
        content: onePage(bomb()),
        toUnicode: onePage(paints, pdfDict({ Font: pdfDict({ F: type0 }) }), [[5, bomb()]]),
        form: onePage(paints, pdfDict({ XObject: pdfDict({ X: pdfRef(5) }) }), [
          [5, bomb({ Subtype: pdfName("Form") })],
        ]),
        objectStream: onePage(paints, pdfDict(), [
          [5, bomb({ Type: pdfName("ObjStm"), N: 1, First: 4 })],
        ]),
        xrefStream: enc(xrefStream),
      };
      const codes = yield* Effect.all(
        Record.map(files, (data) => refused(data, limits)),
        {
          concurrency: 1,
        },
      );
      expect(codes).toEqual(Record.map(files, () => "LimitExceeded"));
    }),
  );

  it.effect("counts every stream towards the total, and the filters of each", () =>
    Effect.gen(function* () {
      const half = pdfStream(pdfDict({ Filter: flate }), flateEncode(zeros.subarray(0, MiB / 2)));
      const twice = onePage(pdfArray([pdfRef(5), pdfRef(6)]), pdfDict(), [
        [5, half],
        [6, half],
      ]);
      expect(yield* refused(twice, { maxTotalSize: Option.some(MiB - 1) })).toBe("LimitExceeded");
      yield* makePdfReader({ limits: Option.some({ maxTotalSize: Option.some(MiB) }) }).read(
        bytes(twice),
      );
      expect(yield* refused(onePage(bomb()), { maxFilters: Option.some(1) })).toBe("LimitExceeded");
    }),
  );

  // incompressible, compressible and mixed data, across the inflater's steps
  test("data inflated a step at a time is the data inflated whole", () => {
    let seed = 7;
    const noise = Uint8Array.from({ length: 100_000 }, () => (seed = (seed * 48271) % 2147483647));
    [noise, zeros, concat([noise, zeros, noise])].forEach((data) => {
      const packed = flateEncode(data);
      expect(Equal.equals(inflated(packed, data.length), data)).toBe(true);
      // a damaged zlib header falls back to the raw data, as it does unlimited
      const headless = packed.slice();
      headless[0] = 0;
      expect(Equal.equals(inflated(headless, data.length), data)).toBe(true);
      expect(() => inflated(packed, data.length - 1)).toThrow(/bytes allowed/);
    });
  });

  test.each([
    ["LZWDecode", Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01), 10],
    ["RunLengthDecode", Uint8Array.of(129, 65, 2, 1, 2, 3, 128), 131],
    ["ASCII85Decode", enc("zz~>"), 8],
    ["ASCIIHexDecode", enc("0102>"), 2],
  ])("%s stops at the limit too", (name, data, size) => {
    expect(applyFilter(name, data, undefined, size)).toHaveLength(size);
    expect(() => applyFilter(name, data, undefined, size - 1)).toThrow(/bytes allowed/);
  });

  test.each([{ Columns: 0 }, { Columns: -1 }, { Colors: 0 }])(
    "a predictor whose rows have no width is refused, not undone forever: %o",
    (parms) => {
      const data = flateEncode(enc("text"));
      const undo = (Predictor: number) =>
        applyFilter("FlateDecode", data, Option.some(pdfDict({ Predictor, ...parms })));
      expect(() => undo(2)).toThrow(/no width/);
      expect(() => undo(12)).toThrow(/no width/);
    },
  );

  it.effect("repeated forms and nested replacement text stop at the limit", () =>
    Effect.gen(function* () {
      const paints = "/X Do ".repeat(20);
      const font = pdfDict({ Type: pdfName("Font"), Subtype: pdfName("Type1") });
      const resources = (form: number) =>
        pdfDict({ Font: pdfDict({ F: font }), XObject: pdfDict({ X: pdfRef(form) }) });
      const form = (content: string, inner: number) =>
        pdfStream(pdfDict({ Subtype: pdfName("Form"), Resources: resources(inner) }), enc(content));
      const shown = "BT /F 12 Tf (abcd) Tj ET ";
      // 20 x 20 paints, all but one of the inner form a repeat
      const forms = onePage(pdfStream(pdfDict(), enc(paints)), resources(5), [
        [5, form(paints, 6)],
        [6, form(shown, 6)],
      ]);
      const spans = onePage(
        pdfStream(
          pdfDict(),
          enc("/Span << /ActualText (x) >> BDC ".repeat(100) + shown + "EMC ".repeat(100)),
        ),
        resources(5),
      );
      expect(yield* refused(forms, repeats(5000))).toBe("LimitExceeded");
      expect(yield* refused(spans, repeats(300))).toBe("LimitExceeded");
      yield* makePdfReader({ limits: Option.some(repeats(50_000)) }).read(bytes(forms));
      yield* makePdfReader({ limits: Option.some(repeats(500)) }).read(bytes(spans));
      // painting each form once repeats nothing
      const once = onePage(pdfStream(pdfDict(), enc("/X Do")), resources(5), [[5, form(shown, 5)]]);
      yield* makePdfReader({ limits: Option.some(repeats(0)) }).read(bytes(once));
    }),
  );

  test("an xref stream whose rows have no width is refused, not read forever", () => {
    const dict = { Type: pdfName("XRef"), W: pdfArray([0, 0, 0]), Index: pdfArray([0, 1e15]) };
    const xref = serializeObject(pdfStream(pdfDict(dict), enc("x")));
    const base = onePage(pdfStream(pdfDict(), enc("")));
    const data = concat([base, "9 0 obj\n", xref, `\nendobj\nstartxref\n${base.length}\n%%EOF\n`]);
    expect(PdfFile.open(data).repaired).toBe(true);
  });
});

test("a font and a form shared by the pages are decoded once", () => {
  const shared = pdfDict({
    Font: pdfDict({ F: pdfRef(5) }),
    XObject: pdfDict({ X: pdfRef(6) }),
    ExtGState: pdfDict({ G: pdfDict({ Font: pdfArray([pdfRef(5), 12]) }) }),
  });
  const content = pdfStream(pdfDict(), enc("BT /F 12 Tf (a) Tj /G gs (a) Tj ET /X Do /X Do"));
  const cmap = enc(
    "1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <61> <0062> endbfchar",
  );
  const file = PdfFile.open(
    onePage(content, shared, [
      [5, pdfDict({ Type: pdfName("Font"), Subtype: pdfName("Type1"), ToUnicode: pdfRef(7) })],
      [6, pdfStream(pdfDict({ Subtype: pdfName("Form") }), enc("BT /F 12 Tf (a) Tj ET"))],
      [7, pdfStream(pdfDict(), cmap)],
    ]),
  );
  const decode = vi.spyOn(file, "decode");
  const [page] = file.pages();
  const texts = [page!, page!].map((pdfPage) =>
    extractPageText(file, pdfPage)
      .glyphs.map((glyph) => glyph.text)
      .join(""),
  );
  expect(texts).toEqual(["bbbb", "bbbb"]);
  // the page's content twice, then the form and the CMap once each
  expect(decode).toHaveBeenCalledTimes(4);
});

const plain = (num: number, body: string) => `${num} 0 obj\n${body}\nendobj\n`;

describe("repair after incremental updates", () => {
  const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
  const packed = (num: number, member: number, body: string) =>
    plain(
      num,
      `<< /Type /ObjStm /N 1 /First ${`${member} 0 `.length} /Length ${`${member} 0 ${body}`.length} >>\nstream\n${member} 0 ${body}\nendstream`,
    );
  const base = `%PDF-1.7\n${plain(1, catalog)}${plain(2, "<< /Type /Pages /Kids [] /Count 0 >>")}`;
  const title = (updates: string) => {
    const file = PdfFile.open(
      enc(`${base}${updates}trailer\n<< /Root 1 0 R /Info 3 0 R >>\n%%EOF\n`),
    );
    expect(file.repaired).toBe(true);
    return Option.map(file.info, (info) => text(file.lookup(info, "Title")));
  };

  test.each([
    [
      "moved into an object stream",
      plain(3, "<</Title (old)>>") + packed(4, 3, "<</Title (new)>>"),
    ],
    ["moved out of one", packed(4, 3, "<</Title (old)>>") + plain(3, "<</Title (new)>>")],
    [
      "rewritten in a later one",
      packed(5, 3, "<</Title (old)>>") + packed(4, 3, "<</Title (new)>>"),
    ],
  ])("the last definition of an object wins: %s", (_, updates) => {
    expect(title(updates)).toEqual(Option.some("new"));
  });
});

describe("a file without its %PDF- header", () => {
  it.effect("is read when it starts with object definitions, repaired by the object scan", () =>
    Effect.gen(function* () {
      const whole = yield* pdfBytes("Headless", "T");
      // drop the header line (and the binary comment after it), as pdf.js's bug1606566.pdf has none
      const start = bytesToLatin1(whole).search(/\d+ \d+ obj/);
      const file = PdfFile.open(whole.subarray(start));
      expect(file.repaired).toBe(true);
      expect(file.version).toBe("1.4");
    }),
  );

  test("anything else without one is still refused", () => {
    const failed = Result.try(() => PdfFile.open(enc("hello, not a PDF")));
    assert(Result.isFailure(failed));
    expect(String(failed.failure)).toMatch(/missing %PDF- header/);
  });
});
