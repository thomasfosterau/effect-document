/** Pictures written to PDF, checked by the pixels, sizes and places the reader finds. */

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { assert, expect } from "vite-plus/test";
import {
  addResource,
  Attributes,
  type Block,
  blocksToText,
  type Document,
  document,
  Image,
  type Inline,
  Link,
  para,
  Resource,
  resourceIdOf,
  type Resources,
  resourceUrl,
  str,
  table,
} from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { PdfWrite, type PdfWriteFeature } from "@thomasfosterau/effect-document/Pdf";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePdfReader, makePdfWriter } from "../../src/pdf/index.ts";
import { concatBytes } from "../../src/pdf/cos/bytes.ts";
import { applyFilter, flateEncode } from "../../src/pdf/cos/filters.ts";
import { PdfFile, type PdfStream } from "../../src/pdf/cos/index.ts";
import { imageData } from "../../src/pdf/imageObjects.ts";
import { readPages } from "../../src/pdf/reader.ts";

// ---- PNG files --------------------------------------------------------------

/** Each interlacing pass: its first column and row, and how far apart they are. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

const SIZE = 9;

/** The palette of every test image that has one: red counts up. */
const PALETTE = Uint8Array.from({ length: 12 }, (_, index) =>
  index % 3 === 0 ? 10 * (index + 1) : index,
);

interface Kind {
  readonly type: number;
  readonly bits: number;
  readonly channels: number;
}

/** The sample of a channel of the test image, which differs from its neighbours'. */
const sampleAt = ({ type, bits }: Kind, column: number, row: number, channel: number): number =>
  (column * 31 + row * 57 + channel * 101) % (type === 3 ? Math.min(4, 2 ** bits) : 2 ** bits);

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, data.length);
  // nothing here checks the checksum
  return concatBytes([length, new TextEncoder().encode(type), data, new Uint8Array(4)]);
};

const png = (kind: Kind, interlaced: boolean, transparency: ReadonlyArray<number>): Uint8Array => {
  const { type, bits, channels } = kind;
  const rows: Array<number> = [];
  for (const [left, top, across, down] of interlaced ? PASSES : [[0, 0, 1, 1] as const])
    for (let row = top; row < SIZE; row += down) {
      let digits = "";
      for (let column = left; column < SIZE; column += across)
        for (let channel = 0; channel < channels; channel++)
          digits += sampleAt(kind, column, row, channel).toString(2).padStart(bits, "0");
      rows.push(0);
      for (let at = 0; at < digits.length; at += 8)
        rows.push(Number.parseInt(digits.slice(at, at + 8).padEnd(8, "0"), 2));
    }
  return concatBytes([
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk(
      "IHDR",
      Uint8Array.of(0, 0, 0, SIZE, 0, 0, 0, SIZE, bits, type, 0, 0, interlaced ? 1 : 0),
    ),
    ...(type === 3 ? [chunk("PLTE", PALETTE)] : []),
    ...(transparency[0] === undefined ? [] : [chunk("tRNS", Uint8Array.from(transparency))]),
    chunk("IDAT", flateEncode(Uint8Array.from(rows))),
    chunk("IEND", new Uint8Array()),
  ]);
};

/** The chunks of a PNG, by type. */
const chunksOf = (file: Uint8Array): ReadonlyMap<string, Uint8Array> => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks = new Map<string, Uint8Array>();
  for (let at = 8; at < file.length; at += 12 + view.getUint32(at))
    chunks.set(
      new TextDecoder().decode(file.subarray(at + 4, at + 8)),
      file.subarray(at + 8, at + 8 + view.getUint32(at)),
    );
  return chunks;
};

/** A sample out of 255: by its upper byte if it has two. */
const eightBits = (value: number, bits: number): number =>
  bits === 16 ? value >> 8 : (value * 255) / (2 ** bits - 1);

/** The red, or gray, and the opacity of each pixel of a PNG without filters or interlacing, out of 255. */
const pixelsOf = (file: Uint8Array): ReadonlyArray<readonly [number, number]> => {
  const chunks = chunksOf(file);
  const header = chunks.get("IHDR")!;
  const [width, bits, type] = [header[3]!, header[8]!, header[9]!];
  const channels = new Map([
    [2, 3],
    [4, 2],
    [6, 4],
  ]).get(type);
  const pixel = bits * (channels ?? 1);
  const size = Math.ceil((width * pixel) / 8);
  const rows = applyFilter("FlateDecode", chunks.get("IDAT")!, Option.none(), 10_000);
  const clear = chunks.get("tRNS");
  return Array.from({ length: width * header[7]! }, (_, index) => {
    const from = Math.floor(index / width) * (size + 1) + 1;
    const digits = [...rows.subarray(from, from + size)]
      .map((byte) => byte.toString(2).padStart(8, "0"))
      .join("")
      .slice((index % width) * pixel);
    const sample = (channel: number) =>
      Number.parseInt(digits.slice(channel * bits, (channel + 1) * bits), 2);
    if (type === 3) return [chunks.get("PLTE")![sample(0) * 3]!, clear?.[sample(0)] ?? 255];
    return [
      eightBits(sample(0), bits),
      type === 4 || type === 6 ? eightBits(sample((channels ?? 1) - 1), bits) : 255,
    ];
  });
};

/** What {@link pixelsOf} gives for a test image. */
const expectedPixels = (
  kind: Kind,
  opacityOf: (sample: number) => number,
): ReadonlyArray<readonly [number, number]> =>
  Array.from({ length: SIZE * SIZE }, (_, index) => {
    const sample = (channel: number) =>
      sampleAt(kind, index % SIZE, Math.floor(index / SIZE), channel);
    return [
      kind.type === 3 ? PALETTE[sample(0) * 3]! : eightBits(sample(0), kind.bits),
      kind.type === 4 || kind.type === 6
        ? eightBits(sample(kind.channels - 1), kind.bits)
        : opacityOf(sample(0)),
    ];
  });

const opaque = () => 255;

// ---- documents --------------------------------------------------------------

const GRAY = { type: 0, bits: 8, channels: 1 };

const picture = (file: Uint8Array, size: Record<string, string> = {}, alt = "") => {
  const added = addResource(
    {},
    new Resource({ mediaType: "application/octet-stream", bytes: file }),
  );
  const image = new Image({
    alt: alt === "" ? [] : [str(alt)],
    target: { url: resourceUrl(added.id) },
    attr: Option.some(Attributes.make({ data: Option.some(size) })),
  });
  return { image, resources: added.resources };
};

const write = (blocks: ReadonlyArray<Block>, resources: Resources) =>
  Effect.gen(function* () {
    const doc = document(blocks, {}, resources);
    yield* PdfWrite.validate(doc);
    const [content, diagnostics] = yield* collectDiagnostics(
      makePdfWriter().write(trustAs<PdfWriteFeature>(doc)),
    );
    assert(Predicate.isTagged(content, "Bytes"));

    return { file: content.bytes, codes: diagnostics.map(({ code }) => code) };
  });

const read = (file: Uint8Array) => makePdfReader().read(bytes(file));

const imagesIn = (inlines: ReadonlyArray<Inline>): ReadonlyArray<Image> =>
  inlines.flatMap((inline) =>
    Predicate.isTagged(inline, "Image")
      ? [inline]
      : Predicate.isTagged(inline, "Link")
        ? imagesIn(inline.content)
        : [],
  );

const imagesOf = ({ blocks }: Document): ReadonlyArray<Image> =>
  blocks.flatMap((block) => (Predicate.isTagged(block, "Para") ? imagesIn(block.content) : []));

const fileOf = ({ resources }: Document, { target }: Image): Resource => {
  const file = Option.flatMap(resourceIdOf(target.url), (id) =>
    Option.flatMapNullishOr(resources, (bag) => bag[id]),
  );
  assert(Option.isSome(file));
  return file.value;
};

/** An image's width and height, in inches. */
const sizeOf = ({ attr }: Image): ReadonlyArray<number> =>
  ["width", "height"].map((name) =>
    Option.flatMap(attr, ({ data }) => data).pipe(
      Option.flatMap((data) => Option.liftPredicate(data[name], Predicate.isString)),
      Option.match({ onNone: () => Number.NaN, onSome: Number.parseFloat }),
    ),
  );

/** A JPEG as far as its frame header, which is all that the writer and the reader look at. */
const jpeg = (channels: number, isAdobe = false): Uint8Array =>
  Uint8Array.of(
    0xff,
    0xd8,
    // a fill byte before the marker
    ...(isAdobe ? [0xff, 0xff, 0xee, 0, 7, 0x41, 0x64, 0x6f, 0x62, 0x65] : []),
    0xff,
    0xc0,
    0,
    8 + channels * 3,
    8,
    0,
    96,
    0,
    192,
    channels,
    ...new Uint8Array(channels * 3),
    0xff,
    0xd9,
  );

describe("the pixels of a PNG", () => {
  it.effect.each<readonly [string, Kind, ReadonlyArray<number>, (sample: number) => number]>([
    ["gray, one bit", { type: 0, bits: 1, channels: 1 }, [], opaque],
    ["gray, four bits", { type: 0, bits: 4, channels: 1 }, [], opaque],
    ["gray", GRAY, [], opaque],
    ["gray with a clear shade", GRAY, [0, 31], (sample) => (sample === 31 ? 0 : 255)],
    ["colours", { type: 2, bits: 8, channels: 3 }, [], opaque],
    ["a palette", { type: 3, bits: 2, channels: 1 }, [], opaque],
    [
      "a palette with clear and half clear colours",
      { type: 3, bits: 4, channels: 1 },
      [0, 128],
      (sample) => [0, 128][sample] ?? 255,
    ],
    ["gray with an opacity", { type: 4, bits: 8, channels: 2 }, [], opaque],
    ["colours with an opacity", { type: 6, bits: 8, channels: 4 }, [], opaque],
    ["16 bits with an opacity", { type: 6, bits: 16, channels: 4 }, [], opaque],
  ])("%s, interlaced or not", ([, kind, transparency, opacityOf]) =>
    Effect.gen(function* () {
      const both = yield* Effect.forEach(
        [false, true],
        (interlaced) =>
          Effect.gen(function* () {
            const { image, resources } = picture(png(kind, interlaced, transparency));
            const { file, codes } = yield* write([para([image])], resources);
            const doc = yield* read(file);

            expect(codes).toEqual([]);
            return imagesOf(doc).map((found) => pixelsOf(fileOf(doc, found).bytes));
          }),
        { concurrency: 1 },
      );
      const expected = [expectedPixels(kind, opacityOf)];
      expect(both).toEqual([expected, expected]);
    }),
  );
});

describe("other picture files", () => {
  it.effect("a JPEG is written as it is, at its size", () =>
    Effect.gen(function* () {
      const { image, resources } = picture(jpeg(3));
      const { file } = yield* write([para([image])], resources);
      const doc = yield* read(file);

      const [found] = imagesOf(doc);
      assert(found !== undefined);
      expect(fileOf(doc, found)).toEqual(new Resource({ mediaType: "image/jpeg", bytes: jpeg(3) }));
      expect(sizeOf(found)).toEqual([2, 1]);
    }),
  );

  it("the inks of a JPEG from an Adobe program are turned around", () => {
    const decodes = [jpeg(4), jpeg(4, true), jpeg(3, true)].map((file) =>
      Option.map(imageData(file), ({ entries }) => entries["Decode"] !== undefined),
    );
    expect(decodes).toEqual([Option.some(false), Option.some(true), Option.some(false)]);
  });

  it.effect("an image without a file PDF can hold is its alternate text, which is reported", () =>
    Effect.gen(function* () {
      const gif = picture(new TextEncoder().encode("GIF89a\u0001\u0000\u0001\u0000"), {}, "A cat");
      const missing = new Image({
        alt: [str("a dog")],
        target: { url: "https://a.example/b.png" },
      });
      const { file, codes } = yield* write(
        [para([gif.image, str(" and "), missing])],
        gif.resources,
      );
      const doc = yield* read(file);

      expect(blocksToText(doc.blocks)).toBe("A cat and a dog");
      expect(codes).toEqual(["pdf.imagesAsText"]);
    }),
  );

  it.effect("a PNG that claims more pixels than the limits allow is not unpacked", () =>
    Effect.gen(function* () {
      const huge = png({ type: 6, bits: 8, channels: 4 }, false, []);
      new DataView(huge.buffer, huge.byteOffset).setUint32(16, 0x7fff_ffff);
      const { image, resources } = picture(huge, {}, "Huge");

      expect((yield* write([para([image])], resources)).codes).toEqual(["pdf.imagesAsText"]);
    }),
  );
});

describe("pictures on the page", () => {
  const { image, resources } = picture(png(GRAY, false, []), { width: "2in" }, "A chart");

  it.effect("a picture keeps its alternate text, its link and its place in the text", () =>
    Effect.gen(function* () {
      const link = new Link({ content: [image], target: { url: "https://a.example/" } });
      const { file } = yield* write(
        [para([str("Before "), link, str(" after")]), para([str("Next")])],
        resources,
      );
      const { blocks } = yield* read(file);

      const [first] = blocks;
      assert(first !== undefined && Predicate.isTagged(first, "Para"));
      expect(first.content.map(({ _tag }) => _tag)).toEqual([
        "Str",
        "SoftBreak",
        "Link",
        "SoftBreak",
        "Str",
      ]);
      expect(imagesIn(first.content).map(({ alt }) => alt)).toEqual([[str("A chart")]]);
      expect(first.content[2]).toMatchObject({ target: { url: "https://a.example/" } });
      expect(blocks.length).toBe(2);
    }),
  );

  it.effect("words that touch a picture still do, and a document may be a picture alone", () =>
    Effect.gen(function* () {
      const lines = [[image], [str("so"), image, image, str("me")]].map((content) => [
        para(content),
      ]);
      const back = yield* Effect.forEach(
        lines,
        (blocks) => Effect.flatMap(write(blocks, resources), ({ file }) => read(file)),
        { concurrency: 1 },
      );
      const tags = back.map(({ blocks }) =>
        blocks.flatMap((block) =>
          Predicate.isTagged(block, "Para") ? block.content.map(({ _tag }) => _tag) : [block._tag],
        ),
      );
      expect(tags).toEqual([["Image"], ["Str", "Image", "Image", "Str"]]);
      expect(back.flatMap(imagesOf).map(({ alt }) => alt)).toEqual(
        Array.from({ length: 3 }, () => [str("A chart")]),
      );
    }),
  );

  it.effect("a line is as high as its picture, which stands on the baseline", () =>
    Effect.gen(function* () {
      const { file } = yield* write(
        [para([str("Above")]), para([str("Beside "), image]), para([str("Below")])],
        resources,
      );
      const [page] = readPages(PdfFile.open(file));

      assert(page !== undefined);
      const up = (letter: string) => page.glyphs.find(({ text }) => text === letter)!.y;
      const [, , , height, , bottom] = page.images[0]!.matrix;
      expect([height, bottom]).toEqual([144, up("s")]);
      // below the line above, and above the line below
      expect(up("A")).toBeGreaterThan(bottom + height);
      expect(up("w")).toBeLessThan(bottom);
    }),
  );

  it.effect("a picture is made to fit the page, and keeps its shape", () =>
    Effect.gen(function* () {
      const wide = picture(jpeg(3), { width: "20in" });
      const high = picture(jpeg(3), { width: "3in", height: "30in" });
      const { file } = yield* write([para([wide.image]), para([high.image])], wide.resources);
      const sizes = imagesOf(yield* read(file)).map(sizeOf);

      // A4, with margins of an inch
      expect(sizes[0]).toEqual([6.2678, 3.1339]);
      const [width = 0, height = 0] = sizes[1] ?? [];
      // as high as the page, but for what a line of text has below its baseline
      expect(height).toBeCloseTo(9.54, 2);
      expect(height / width).toBeCloseTo(10, 1);
    }),
  );

  it.effect("a picture is made to fit its column of a table", () =>
    Effect.gen(function* () {
      const words = "Words that need most of the width of the page to be set in one line. ".repeat(
        4,
      );
      const wide = picture(jpeg(3), { width: "6in" });
      const { file } = yield* write(
        [table({ rows: [[[para([str(words)])], [para([wide.image])]]] })],
        wide.resources,
      );
      const [page] = readPages(PdfFile.open(file));

      assert(page !== undefined);
      const [width, , , height, left] = page.images[0]!.matrix;
      expect(left).toBeGreaterThan(Math.max(...page.glyphs.map((glyph) => glyph.x)));
      expect(left + width).toBeLessThan(595 - 72);
      expect(width / height).toBeCloseTo(2);
    }),
  );

  it.effect("a picture on every page is written once, and read on each", () =>
    Effect.gen(function* () {
      const tall = picture(jpeg(3), { width: "5in", height: "7in" });
      const { file } = yield* write(
        Array.from({ length: 4 }, () => para([tall.image])),
        tall.resources,
      );
      const pages = readPages(PdfFile.open(file));
      const streams = new Set<PdfStream>(
        pages.flatMap(({ images }) => images.map(({ stream }) => stream)),
      );

      expect(pages.length).toBe(4);
      expect(streams.size).toBe(1);
      expect(imagesOf(yield* read(file)).length).toBe(4);
    }),
  );
});
