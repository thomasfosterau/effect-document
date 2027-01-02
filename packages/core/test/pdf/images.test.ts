import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { assert, expect } from "vite-plus/test";
import {
  type Block,
  type Document,
  type Image,
  type Inline,
  resourceIdOf,
} from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import {
  type OcrEngineShape,
  makePdfReader,
  Pdf,
  type PdfReaderOptions,
} from "../../src/pdf/index.ts";
import { applyFilter } from "../../src/pdf/cos/filters.ts";
import {
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfName,
  type PdfObject,
  type PdfRef,
  pdfStream,
  pdfString,
} from "../../src/pdf/cos/index.ts";
import { buildPages } from "./onePage.ts";

const Font = pdfDict({
  F1: pdfDict({ Type: pdfName("Font"), Subtype: pdfName("Type1"), BaseFont: pdfName("Helvetica") }),
});

const show = (text: string, left: number, up: number): string =>
  `BT /F1 10 Tf ${left} ${up} Td (${text}) Tj ET\n`;

/** Paints the image `name` with its lower left corner at (`left`, `up`). */
const paint = (name: string, left: number, up: number, width: number, height: number): string =>
  `q ${width} 0 0 ${height} ${left} ${up} cm /${name} Do Q\n`;

const GRAY = { ColorSpace: pdfName("DeviceGray"), BitsPerComponent: 8 };

const image = (
  [width, height]: readonly [number, number],
  entries: Record<string, PdfObject>,
  data: ReadonlyArray<number>,
): PdfObject =>
  pdfStream(
    pdfDict({ Subtype: pdfName("Image"), Width: width, Height: height, ...entries }),
    Uint8Array.from(data),
  );

/** Images that are told apart by their one pixel. */
const dots = {
  A: image([1, 1], GRAY, [1]),
  B: image([1, 1], GRAY, [2]),
  C: image([1, 1], GRAY, [3]),
};

const read = (
  contents: ReadonlyArray<string>,
  images: Record<string, PdfObject>,
  options: PdfReaderOptions = {},
  page: Record<string, PdfObject> = {},
) =>
  collectDiagnostics(
    makePdfReader(options).read(
      bytes(
        buildPages(contents, (pdf) => ({
          resources: {
            Font,
            XObject: pdfDict(Record.map(images, (entry) => pdf.add(entry))),
          },
          page,
          catalog: {},
        })),
      ),
    ),
  ).pipe(Effect.tap(([document]) => Pdf.validate(document)));

const imagesIn = (inlines: ReadonlyArray<Inline>): ReadonlyArray<Image> =>
  inlines.flatMap((inline) =>
    Predicate.isTagged(inline, "Image")
      ? [inline]
      : Predicate.isTagged(inline, "Link")
        ? imagesIn(inline.content)
        : [],
  );

const fileOf = ({ resources }: Document, { target }: Image) => {
  const file = Option.flatMap(resourceIdOf(target.url), (id) =>
    Option.flatMapNullishOr(resources, (bag) => bag[id]),
  );
  assert(Option.isSome(file));
  return file.value;
};

/** What a PNG holds: its header's numbers, its rows after their filter bytes, and what its other chunks have. */
const pngParts = (file: Uint8Array) => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks = new Map<string, Uint8Array>();
  for (let at = 8; at < file.length; at += 12 + view.getUint32(at))
    chunks.set(
      new TextDecoder().decode(file.subarray(at + 4, at + 8)),
      file.subarray(at + 8, at + 8 + view.getUint32(at)),
    );
  const height = view.getUint32(20);
  const rows = applyFilter("FlateDecode", chunks.get("IDAT")!, Option.none(), 10_000);
  const size = rows.length / height;
  return {
    size: [view.getUint32(16), height],
    bits: file[24],
    type: file[25],
    pixels: [...rows].filter((_, index) => index % size !== 0),
    palette: [...(chunks.get("PLTE") ?? [])],
    clear: [...(chunks.get("tRNS") ?? [])],
  };
};

/** The file of the one image of a page that has `stream`. */
const only = (stream: PdfObject) =>
  Effect.gen(function* () {
    const [doc, diagnostics] = yield* read([paint("I", 100, 600, 50, 20)], { I: stream });

    const [found] = doc.blocks.flatMap((block) =>
      Predicate.isTagged(block, "Para") ? imagesIn(block.content) : [],
    );
    assert(found !== undefined);

    return { image: found, file: fileOf(doc, found), codes: diagnostics.map(({ code }) => code) };
  });

/** Blocks as their text, pictures as the number in their pixel. */
const outline = (doc: Document): ReadonlyArray<string> => {
  const inlineText = (inline: Inline): string =>
    Predicate.isTagged(inline, "Str")
      ? inline.text
      : Predicate.isTagged(inline, "Link")
        ? `<${inline.content.map(inlineText).join("")}>`
        : Predicate.isTagged(inline, "Image")
          ? `[${pngParts(fileOf(doc, inline).bytes).pixels.join()}${inline.alt.map(inlineText).join("")}]`
          : " ";
  const text = (block: Block): string =>
    Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Header")
      ? block.content.map(inlineText).join("")
      : block._tag;
  return doc.blocks.map(text);
};

describe("the files of a PDF's images", () => {
  const RGB = { ColorSpace: pdfName("DeviceRGB"), BitsPerComponent: 8 };
  const PLAIN = { palette: [], clear: [] };

  it.effect.each<readonly [string, PdfObject, ReturnType<typeof pngParts>]>([
    [
      "gray samples",
      image([2, 2], GRAY, [1, 2, 3, 4]),
      { ...PLAIN, size: [2, 2], bits: 8, type: 0, pixels: [1, 2, 3, 4] },
    ],
    [
      "CMYK becomes RGB",
      image([2, 1], { ...GRAY, ColorSpace: pdfName("DeviceCMYK") }, [255, 0, 0, 0, 0, 0, 0, 255]),
      { ...PLAIN, size: [2, 1], bits: 8, type: 2, pixels: [0, 255, 255, 0, 0, 0] },
    ],
    [
      "samples that are turned around by their /Decode",
      image([4, 1], { ...GRAY, BitsPerComponent: 1, Decode: pdfArray([1, 0]) }, [0b1010_0000]),
      { ...PLAIN, size: [4, 1], bits: 8, type: 0, pixels: [0, 255, 0, 255] },
    ],
    [
      "a palette, cut short",
      image(
        [3, 1],
        {
          BitsPerComponent: 2,
          ColorSpace: pdfArray([
            pdfName("Indexed"),
            pdfName("DeviceRGB"),
            2,
            pdfString(Uint8Array.of(9, 8, 7, 6, 5, 4)),
          ]),
        },
        [0b0001_1000],
      ),
      {
        size: [3, 1],
        bits: 2,
        type: 3,
        pixels: [0b0001_1000],
        palette: [9, 8, 7, 6, 5, 4, 0, 0, 0],
        clear: [],
      },
    ],
    [
      "a mask larger than the image",
      image([1, 1], { ...RGB, SMask: image([2, 1], GRAY, [0, 128]) }, [7, 8, 9]),
      { ...PLAIN, size: [2, 1], bits: 8, type: 6, pixels: [7, 8, 9, 0, 7, 8, 9, 128] },
    ],
    [
      "a stencil mask, whose ones are not painted",
      image([2, 1], { ...GRAY, Mask: image([2, 1], { ImageMask: true }, [0b0100_0000]) }, [7, 8]),
      { ...PLAIN, size: [2, 1], bits: 8, type: 4, pixels: [7, 255, 8, 0] },
    ],
    [
      "colours that are not painted",
      image([3, 1], { ...GRAY, Mask: pdfArray([7, 8]) }, [6, 7, 8]),
      { ...PLAIN, size: [3, 1], bits: 8, type: 4, pixels: [6, 255, 7, 0, 8, 0] },
    ],
    [
      "a stencil, black where it paints and clear elsewhere",
      image([8, 1], { ImageMask: true, Decode: pdfArray([1, 0]) }, [0b1111_0000]),
      { size: [8, 1], bits: 1, type: 0, pixels: [0b0000_1111], palette: [], clear: [0, 1] },
    ],
  ])("%s", ([, stream, parts]) =>
    Effect.gen(function* () {
      const { file, codes } = yield* only(stream);
      expect(file.mediaType).toBe("image/png");
      expect(pngParts(file.bytes)).toEqual(parts);
      expect(codes).toEqual([]);
    }),
  );

  it.effect("a JPEG is its own file, without a mask it can't have", () =>
    Effect.gen(function* () {
      const jpeg = { Filter: pdfName("DCTDecode"), SMask: image([1, 1], GRAY, [0]) };
      const { image: read_, file, codes } = yield* only(image([9, 9], jpeg, [0xff, 0xd8, 0xff]));
      expect([file.mediaType, ...file.bytes]).toEqual(["image/jpeg", 0xff, 0xd8, 0xff]);
      expect(codes).toEqual(["pdf.imagesWithoutMask"]);
      expect(Option.flatMap(read_.attr, ({ data }) => data)).toEqual(
        Option.some({ width: "0.6944in", height: "0.2778in" }),
      );
    }),
  );

  it.effect("fax data is put in a TIFF, as wide as the data says", () =>
    Effect.gen(function* () {
      const fax = {
        Filter: pdfName("CCITTFaxDecode"),
        DecodeParms: pdfDict({ K: -1, Columns: 16, BlackIs1: true }),
      };
      const { file } = yield* only(image([9, 5], fax, [1, 2, 3]));
      const view = new DataView(file.bytes.slice().buffer);
      const tags = new Map(
        globalThis.Array.from({ length: view.getUint16(8, true) }, (_, index) => [
          view.getUint16(10 + index * 12, true),
          view.getUint32(18 + index * 12, true),
        ]),
      );
      expect(file.mediaType).toBe("image/tiff");
      // width, height, Group 4, black is zero
      expect([256, 257, 259, 262].map((tag) => tags.get(tag))).toEqual([16, 5, 4, 1]);
      expect([...file.bytes.subarray(tags.get(273))]).toEqual([1, 2, 3]);
    }),
  );

  it.effect("what can't be read is reported, and fails nothing", () =>
    Effect.gen(function* () {
      const images = {
        // less than half of its data
        Short: image([10, 10], GRAY, [1, 2, 3]),
        Spot: image([1, 1], { ...GRAY, ColorSpace: pdfArray([pdfName("Separation")]) }, [1]),
        Fax: image([1, 1], { Filter: pdfName("JBIG2Decode") }, [1]),
        Large: image(
          [30, 30],
          GRAY,
          globalThis.Array.from({ length: 900 }, () => 0),
        ),
      };
      const content = Object.keys(images).map((name) => paint(name, 100, 600, 50, 20));
      const [doc, diagnostics] = yield* read([show("text", 72, 700) + content.join("")], images, {
        limits: Option.some({ maxStreamSize: Option.some(800) }),
      });
      expect(outline(doc)).toEqual(["text"]);
      expect(diagnostics).toMatchObject([
        { code: "pdf.unreadableImages", severity: "dropped-content" },
      ]);
      expect(diagnostics[0]?.detail).toMatch(/: 4 \(pages 1\)$/);
    }),
  );
});

describe("the places of a PDF's images", () => {
  const BODY = [
    show("The first line of a paragraph that goes", 72, 700),
    show("on over two lines.", 72, 688),
    show("Another paragraph.", 72, 560),
  ].join("");

  it.effect("each is at its height among the text, whenever it is painted", () =>
    Effect.gen(function* () {
      const images = [
        paint("C", 72, 400, 50, 50),
        paint("B", 200, 590, 50, 50),
        // a little lower than the one it is beside
        paint("A", 72, 585, 50, 50),
      ].join("");
      const docs = yield* Effect.forEach(
        [images + BODY, BODY + images],
        (content) => Effect.map(read([content], dots), ([doc]) => outline(doc)),
        { concurrency: 1 },
      );
      const expected = [
        "The first line of a paragraph that goes on over two lines.",
        "[1][2]",
        "Another paragraph.",
        "[3]",
      ];
      expect(docs).toEqual([expected, expected]);
    }),
  );

  it.effect("none parts a paragraph", () =>
    Effect.gen(function* () {
      const [doc] = yield* read([BODY + paint("A", 80, 698, 8, 8)], dots);
      expect(outline(doc)).toEqual([
        "The first line of a paragraph that goes on over two lines.",
        "[1]",
        "Another paragraph.",
      ]);
    }),
  );

  it.effect("a page without text has its images in their turn", () =>
    Effect.gen(function* () {
      const [doc] = yield* read(
        [show("one", 72, 700), paint("A", 0, 0, 612, 792), show("three", 72, 700)],
        dots,
      );
      expect(outline(doc)).toEqual(["one", "[1]", "three"]);
      expect(doc.meta.pagesWithoutText).toEqual([2]);
    }),
  );

  it.effect("a link over one is kept", () =>
    Effect.gen(function* () {
      const link = pdfDict({
        Subtype: pdfName("Link"),
        Rect: pdfArray([70, 590, 130, 650]),
        A: pdfDict({ S: pdfName("URI"), URI: pdfString(latin1ToBytes("https://a.example")) }),
      });
      const [doc] = yield* read(
        [paint("A", 72, 600, 50, 50)],
        dots,
        {},
        {
          Annots: pdfArray([link]),
        },
      );
      expect(outline(doc)).toEqual(["<[1]>"]);
    }),
  );

  it.effect("what belongs to the page is left out, unless it is asked for", () =>
    Effect.gen(function* () {
      const pages = ["one", "two", "three"].map(
        (word, index) =>
          // a logo on each page
          paint("A", 72, 740, 50, 20) +
          // the background of a page of text, and a line
          (index === 0 ? paint("B", 0, 0, 612, 792) + paint("C", 72, 650, 300, 1) : "") +
          show(`${word} ${"and more words ".repeat(10)}`, 72, 600),
      );
      const [doc, diagnostics] = yield* read(pages, dots);
      expect(outline(doc).join()).not.toContain("[");
      expect(diagnostics.map(({ code }) => code)).toEqual(["pdf.pageDecoration"]);
      expect(diagnostics[0]?.detail).toContain(": 5 (pages 1, 2, 3)");

      const [all] = yield* read(pages, dots, { pageFurniture: Option.some("read") });
      expect(
        outline(all)
          .join("")
          .match(/\[\d\]/g),
      ).toHaveLength(5);

      const [none, silent] = yield* read(pages, dots, { images: Option.some("skip") });
      expect([none.resources, silent]).toEqual([Option.none(), []]);
    }),
  );

  it.effect("the words an OCR engine finds in one are read instead of it", () =>
    Effect.gen(function* () {
      const engine: OcrEngineShape = {
        recognize: ({ width }) =>
          Effect.succeed(
            width === 1 ? [] : [{ text: "Hello", left: 0, top: 0, right: 1, bottom: 1 }],
          ),
      };
      const [doc] = yield* read(
        [paint("Scan", 72, 400, 200, 200) + paint("A", 72, 300, 50, 50)],
        { ...dots, Scan: image([2, 2], GRAY, [0, 0, 0, 0]) },
        { ocr: Option.some(engine) },
      );
      expect(outline(doc)).toEqual(["Hello", "[1]"]);
    }),
  );
});

// some files end it with a NUL
const ALT = pdfString(latin1ToBytes("alt\0"));

/** A page whose structure tree has the paragraphs and figures `kids` makes. */
const readTagged = (content: string, kids: (page: PdfRef) => ReadonlyArray<PdfObject>) =>
  makePdfReader().read(
    bytes(
      buildPages([content], (pdf, [page]) => ({
        resources: { Font, XObject: pdfDict(dots) },
        page: {},
        catalog: { StructTreeRoot: pdfDict({ K: pdfArray([...kids(page!)]) }) },
      })),
    ),
  );

const element = (page: PdfRef, type: string, kids: ReadonlyArray<PdfObject>, more = {}) =>
  pdfDict({ S: pdfName(type), Pg: page, K: pdfArray([...kids]), ...more });

const marked = (tag: string, mcid: number, content: string): string =>
  `/${tag} <</MCID ${mcid}>> BDC ${content} EMC\n`;

describe("the images of a tagged PDF", () => {
  it.effect("go where the tags have them, with their alternate text", () =>
    Effect.gen(function* () {
      const doc = yield* readTagged(
        [
          marked("P", 0, show("Before", 72, 700)),
          marked("Figure", 1, paint("A", 110, 700, 10, 10)),
          marked("P", 2, show("after.", 130, 700)),
          marked("Figure", 3, paint("B", 72, 300, 50, 50)),
          `/Artifact BMC ${paint("C", 72, 200, 50, 50)} EMC`,
          marked("P", 4, show("Last.", 72, 650)),
        ].join(""),
        (page) => [
          element(page, "P", [0, element(page, "Figure", [1], { Alt: ALT }), 2]),
          element(page, "Figure", [3]),
          element(page, "P", [4]),
        ],
      );
      expect(outline(doc)).toEqual(["Before [1alt] after.", "[2]", "Last."]);
    }),
  );

  it.effect("one that the tags lack is kept, after the rest of its page", () =>
    Effect.gen(function* () {
      const doc = yield* readTagged(
        marked("P", 0, show("Text.", 72, 700)) +
          paint("A", 72, 710, 50, 50) +
          marked("Span", 7, paint("B", 72, 300, 50, 50)),
        (page) => [element(page, "P", [0])],
      );
      expect(outline(doc)).toEqual(["Text.", "[1]", "[2]"]);
    }),
  );
});
