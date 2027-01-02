import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  Attributes,
  document,
  Image,
  Link,
  Para,
  Resource,
  str,
} from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type Rtf } from "../../src/rtf/index.ts";

/** A PNG's signature and header, for an image of 2 by 1 pixels. */
const PNG_HEX = "89504e470d0a1a0a0000000d494844520000000200000001";
const fromHex = Schema.decodeSync(Schema.Uint8ArrayFromHex);
const toHex = Schema.encodeSync(Schema.Uint8ArrayFromHex);
/** Text as bytes, a byte each. */
const ascii = (source: string) => globalThis.Array.from(source, (char) => char.charCodeAt(0));

const readRtf = (body: string) => makeRtfReader().read(text(`{\\rtf1 ${body}}`));
type Read = Effect.Success<ReturnType<typeof readRtf>>;

/** The files of a document: their types and bytes, in hex. */
const filesOf = (doc: Read) =>
  Object.values(Option.getOrElse(doc.resources, () => ({}))).map((file: Resource) => [
    file.mediaType,
    toHex(file.bytes),
  ]);
/** Each paragraph's inlines: text, or an image's alternate text and size in brackets. */
const outline = (doc: Read) =>
  doc.blocks.map((block) =>
    Predicate.isTagged(block, "Para")
      ? block.content
          .map((inline) => {
            if (Predicate.isTagged(inline, "Str")) return inline.text;
            if (!Predicate.isTagged(inline, "Image")) return inline._tag;
            const alt = inline.alt.map((part) =>
              Predicate.isTagged(part, "Str") ? part.text : "",
            );
            const size = Option.match(
              Option.flatMap(inline.attr, ({ data }) => data),
              {
                onNone: () => "",
                onSome: (data) =>
                  ` ${[data["width"], data["height"]].filter(Predicate.isString).join(" ")}`,
              },
            );
            return `[${alt.join("")}${size}]`;
          })
          .join("")
      : block._tag,
  );

const pngOf = (body: string, size = "") => `{\\pict${size}\\pngblip ${body}}`;
const property = (name: string, value: string) => `{\\sp{\\sn ${name}}{\\sv ${value}}}`;

/** A shape with a picture, and what follows that in it. */
const shape = (word: string, alt: string, inner = "") =>
  `{\\${word}{\\*\\shpinst${property("pib", pngOf(PNG_HEX))}${property("wzDescription", alt)}${inner}}{\\shprslt x}}`;
/** A field that shows the picture at an address. */
const field = (result: string) =>
  `{\\field{\\*\\fldinst INCLUDEPICTURE "https://a.test/b.png" \\\\d}{\\fldrslt ${result}}}`;

describe("RTF pictures: reading", () => {
  it.effect("a picture is an image where it is, its file in the media bag once", () =>
    Effect.gen(function* () {
      const doc = yield* readRtf(
        `a{\\*\\shppict{\\pict{\\*\\picprop${property("wzDescription", "an \\u945 ?")}}` +
          `\\picscalex50\\picscaley100\\picw2\\pich1\\picwgoal1440\\pichgoal720\\pngblip\\bliptag1{\\*\\blipuid 0a1b}\n` +
          `${PNG_HEX.slice(0, 20)}\n${PNG_HEX.slice(20)}}}{\\nonshppict{\\pict\\wmetafile8 00}}b\\par ${pngOf(PNG_HEX)}\\par`,
      );
      expect(outline(doc)).toEqual(["a[an α 0.5in 0.5in]b", "[]"]);
      expect(filesOf(doc)).toEqual([["image/png", PNG_HEX]]);
    }),
  );

  it.effect("binary data is the file, in a group of its own too", () =>
    Effect.gen(function* () {
      const around = (before: string, after: string) =>
        bytes(
          Uint8Array.from([...ascii(`{\\rtf1 ${before}`), ...fromHex(PNG_HEX), ...ascii(after)]),
        );
      const sources = [
        around("{\\pict\\pngblip\\bin24 ", "}b\\par}"),
        around("{\\pict\\pngblip {\\bin24 ", "}}b\\par}"),
      ];
      const docs = yield* Effect.forEach(sources, makeRtfReader().read, { concurrency: 1 });
      expect(docs.map(outline)).toEqual([["[]b"], ["[]b"]]);
      expect(docs.map(filesOf)).toEqual([[["image/png", PNG_HEX]], [["image/png", PNG_HEX]]]);
    }),
  );

  it.effect("the picture of a shape takes the shape's text, each of a group its own", () =>
    Effect.gen(function* () {
      const [doc, found] = yield* collectDiagnostics(
        readRtf(
          `a${shape("shp", "one", "{\\shptxt box\\par}")}b\\par` +
            `{\\shpgrp{\\*\\shpinst${shape("shp", "two")}${shape("shp", "three")}}}c\\par`,
        ),
      );
      expect(outline(doc)).toEqual(["a[one]b", "box", "[two][three]c"]);
      expect(found).toEqual([]);
    }),
  );

  it.effect("an object is what it looks like, and without that is reported", () =>
    Effect.gen(function* () {
      const [doc, found] = yield* collectDiagnostics(
        readRtf(
          `a{\\object\\objemb{\\*\\objclass X}{\\*\\objdata 0102}{\\result ${pngOf(PNG_HEX)}}}b{\\object{\\*\\objdata 01}}\\par`,
        ),
      );
      expect(outline(doc)).toEqual(["a[]b"]);
      expect(found.map(({ detail }) => detail)).toEqual([
        "embedded objects are not read: 1 left out",
      ]);
    }),
  );

  it.effect("bitmaps and metafiles get the headers of their files", () =>
    Effect.gen(function* () {
      // a bitmap of two colours, 1 by 1: a header of 40 bytes, two colours and a row
      const info = `28000000${"01000000".repeat(2)}01000100${"00000000".repeat(6)}`;
      const bitmap = `${info}00000000ffffff0080000000`;
      const doc = yield* readRtf(
        `{\\pict\\dibitmap0 ${bitmap}}{\\pict\\picwgoal1440\\pichgoal2880\\wmetafile8 0100}\\par`,
      );
      const [bmp, wmf] = filesOf(doc);
      expect(bmp).toEqual(["image/bmp", `424d42000000000000003e000000${bitmap}`]);
      expect(wmf?.[0]).toBe("image/x-wmf");
      const header = new DataView(fromHex(wmf?.[1] ?? "").buffer);
      expect([
        header.getInt16(10, true),
        header.getInt16(12, true),
        header.getUint16(14, true),
      ]).toEqual([1440, 2880, 1440]);
      // the last word of the header is such that all of them cancel out
      expect(
        globalThis.Array.from({ length: 11 }, (_, word) => header.getUint16(word * 2, true)).reduce(
          (sum, word) => sum ^ word,
          0,
        ),
      ).toBe(0);
      // and the writer leaves the headers out again
      const written = contentToText(yield* makeRtfWriter().write(doc)).replaceAll("\n", "");
      expect(written).toContain(`\\dibitmap0${bitmap}}`);
      expect(written).toContain("\\wmetafile80100}");
    }),
  );

  it.effect("a picture without a file is left out and reported, one in a header not at all", () =>
    Effect.gen(function* () {
      const [doc, found] = yield* collectDiagnostics(
        readRtf(
          `a{\\pict\\macpict 00}{\\pict\\pngblip}{\\v ${pngOf(PNG_HEX)}}{\\*\\listpicture ${pngOf(PNG_HEX)}}\\par`,
        ),
      );
      expect(outline(doc)).toEqual(["a"]);
      expect(filesOf(doc)).toEqual([]);
      expect(found.map(({ detail }) => detail)).toEqual(["pictures are not read: 2 left out"]);
    }),
  );

  it.effect("a linked picture is its address, unless the document has the file", () =>
    Effect.gen(function* () {
      const doc = yield* readRtf(`${field("alt")}${field("")}${field(pngOf(PNG_HEX))}\\par`);
      expect(
        doc.blocks.flatMap((block) =>
          Predicate.isTagged(block, "Para")
            ? block.content.map((inline) =>
                Predicate.isTagged(inline, "Image") ? inline.target.url.replace(/:.*/, "") : "",
              )
            : [],
        ),
      ).toEqual(["https", "https", "resource"]);
      expect(outline(doc)).toEqual(["[alt][][]"]);
    }),
  );
});

const image = (url: string, alt: string, data?: Readonly<Record<string, string>>) =>
  new Image({
    attr: Option.map(Option.fromUndefinedOr(data), (values) =>
      Attributes.make({ data: Option.some(values) }),
    ),
    alt: [str(alt)],
    target: { url, title: Option.some("a {tip}") },
  });
/** A paragraph written with an inch for its text. */
const write = (...content: ConstructorParameters<typeof Para>[0]["content"]) =>
  makeRtfWriter({ paperWidth: Option.some(5040) }).write(
    trustAs<FeaturesOf<typeof Rtf>>(
      document(
        [new Para({ content })],
        {},
        {
          png: new Resource({ mediaType: "image/png", bytes: fromHex(PNG_HEX) }),
          gif: new Resource({ mediaType: "image/gif", bytes: fromHex("474946") }),
        },
      ),
    ),
  );

describe("RTF pictures: writing", () => {
  it.effect("a file reads back with its text and the size it is drawn at", () =>
    Effect.gen(function* () {
      const given = image("resource:png", "a \\ {b}\nc é", { width: "1in", height: "50%" });
      const own = image("resource:png", "");
      const doc = yield* makeRtfReader().read(
        yield* write(new Link({ content: [given], target: { url: "u" } }), given, own),
      );
      expect(filesOf(doc)).toEqual([["image/png", PNG_HEX]]);
      // half the width of the text, which is an inch; and 2 by 1 pixels, 96 to the inch
      expect(outline(doc)).toEqual(["Link[a \\ {b} c é 1in 0.5in][ 0.0208in 0.0104in]"]);
      expect(doc.blocks).toMatchObject([
        { content: [{ content: [{ target: { title: Option.some("a {tip}") } }] }, {}, {}] },
      ]);
    }),
  );

  it.effect("an image that can't be written whole is its text or address, and reported", () =>
    Effect.gen(function* () {
      const [content, found] = yield* collectDiagnostics(
        write(
          image("resource:no", "x"),
          image("resource:gif", "y"),
          image("https://a.test/z", "z"),
        ),
      );
      expect(outline(yield* makeRtfReader().read(content))).toEqual(["xy[z]"]);
      expect(found.map(({ code }) => code)).toEqual([
        "rtf.imageMissing",
        "rtf.imageFormat",
        "rtf.imageAttributesSkipped",
      ]);
    }),
  );
});
