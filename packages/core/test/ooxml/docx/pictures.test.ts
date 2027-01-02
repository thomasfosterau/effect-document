import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  addResource,
  Attributes,
  type Block,
  blocksToText,
  type Document,
  document,
  Figure,
  Image,
  type Inline,
  Link,
  Note,
  para,
  Resource,
  type Resources,
  resourceOf,
  resourceUrl,
  str,
} from "@thomasfosterau/effect-document/Document";
import {
  defineProfile,
  type FeaturesOf,
  narrow,
  trustAs,
} from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { Docx, makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";

/** The header of a PNG of a size in pixels, all of it that is read. */
const png = (width: number, height: number): Uint8Array => {
  const data = new DataView(new ArrayBuffer(33));
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, height].forEach((count, index) =>
    data.setUint32(index * 4, count),
  );
  return new Uint8Array(data.buffer);
};
const { resources, id } = addResource(
  {},
  new Resource({ mediaType: "image/png", bytes: png(192, 96) }),
);
const PICTURE = resourceUrl(id);

const image = (url: string, data: Record<string, string> = {}, alt = "") =>
  new Image({
    attr: Option.some(Attributes.make({ data: Option.some(data) })),
    alt: alt === "" ? [] : [str(alt)],
    target: { url },
  });
const write = (blocks: ReadonlyArray<Block>, bag: Resources = resources) =>
  collectDiagnostics(
    makeDocxWriter().write(trustAs<FeaturesOf<typeof Docx>>(document(blocks, {}, bag))),
  );
const partsOf = (content: Effect.Success<ReturnType<typeof write>>[0]) => {
  assert(Predicate.isTagged(content, "Bytes"));
  return unzipSync(content.bytes);
};

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = (inner: string) =>
  strToU8(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`,
  );
/** Read a document of `body`; `rIdP` is a picture's file, `rIdX` one missing, `rIdL` an address. */
const readBody = (body: string) =>
  collectDiagnostics(
    makeDocxReader().read(
      bytes(
        zipSync({
          "_rels/.rels": relationships(
            `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`,
          ),
          "word/_rels/document.xml.rels": relationships(
            `<Relationship Id="rIdP" Type="${REL}/image" Target="media/a.png"/>` +
              `<Relationship Id="rIdX" Type="${REL}/image" Target="media/none.png"/>` +
              `<Relationship Id="rIdL" Type="${REL}/image" Target="https://x.test/b.png" TargetMode="External"/>`,
          ),
          "word/media/a.png": png(2, 2),
          "word/document.xml": strToU8(
            `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
          ),
        }),
      ),
    ),
  );
const predicate = (inner: string, style = "") =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${inner}</w:p>`;
const resolve = (inner: string) => `<w:r>${inner}</w:r>`;
const thunk = (text: string) => resolve(`<w:t>${text}</w:t>`);
const pic = (blip: string, rest = "") =>
  `<pic:pic>${rest}<pic:blipFill><a:blip ${blip}/></pic:blipFill></pic:pic>`;
const inline = (graphic: string, docPr = `id="1"`) =>
  `<w:drawing><wp:inline><wp:extent cx="1828800" cy="914400"/><wp:docPr ${docPr}/>` +
  `<a:graphic><a:graphicData>${graphic}</a:graphicData></a:graphic></wp:inline></w:drawing>`;
const FILE = `r:embed="rIdP"`;
/** A picture of a group, with a size of its own. */
const sized = (cx: number) =>
  `<pic:pic><a:blip ${FILE}/><pic:spPr><a:xfrm><a:ext cx="${cx}" cy="914400"/></a:xfrm></pic:spPr></pic:pic>`;
/** A caption in no style, numbered by a field, its instruction in two runs. */
const numbered = (label: string, props = "", extra = "") =>
  `<w:p><w:pPr>${props}</w:pPr>${thunk(label)}<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
  `<w:r><w:instrText> SEQ </w:instrText></w:r><w:r><w:instrText>${label} \\* ARABIC</w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${thunk("1")}<w:r><w:fldChar w:fldCharType="end"/></w:r>${extra}</w:p>`;
const caption = (text: string) => predicate(thunk(text), "Caption");
const alternate = (choice: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice>${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

const imagesOf = (doc: Document): ReadonlyArray<Image> => {
  const within = (node: Inline): ReadonlyArray<Image> =>
    Predicate.isTagged(node, "Image")
      ? [node]
      : Predicate.isTagged(node, "Link")
        ? node.content.flatMap(within)
        : [];
  return doc.blocks.flatMap((block) =>
    Predicate.isTagged(block, "Para") ? block.content.flatMap(within) : [],
  );
};
const sizeOf = (node: Image) => Option.getOrNull(Option.flatMap(node.attr, (value) => value.data));
const tags = (doc: Document) => doc.blocks.map((block) => block._tag);
/** The width and height a picture is written at, in inches. */
const written = (node: Image, bag?: Resources) =>
  Effect.map(write([para([node])], bag), ([content]) => {
    const xml = new TextDecoder().decode(partsOf(content)["word/document.xml"]);
    const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"/.exec(xml) ?? [];
    return [Number(cx) / 914_400, Number(cy) / 914_400];
  });

const Plain = defineProfile("plain", ["block.para", "inline.str"]);

describe("reading DOCX pictures", () => {
  it.effect("reads a picture's file, text and size, and shares a file used twice", () =>
    Effect.gen(function* () {
      const one = inline(pic(FILE), `id="1" descr="a &amp; b" title="T"`);
      const [doc, diagnostics] = yield* readBody(
        predicate(resolve(one) + thunk("x") + resolve(inline(pic(FILE)))),
      );
      const [first, second] = imagesOf(doc);
      assert(first !== undefined && second !== undefined);
      expect(first.alt).toEqual([str("a & b")]);
      expect(first.target.title).toEqual(Option.some("T"));
      expect(sizeOf(first)).toEqual({ width: "2in", height: "1in" });
      expect(second.target.url).toBe(first.target.url);
      const file = Option.getOrNull(resourceOf(doc, first.target.url));
      expect(file?.mediaType).toBe("image/png");
      expect(file?.bytes).toEqual(png(2, 2));
      expect(diagnostics).toEqual([]);
    }),
  );

  it.effect("reads a linked picture, and a link around one", () =>
    Effect.gen(function* () {
      const linked = inline(pic(`r:link="rIdL"`));
      const under = inline(
        pic(FILE, `<pic:nvPicPr><pic:cNvPr><a:hlinkClick r:id="rIdL"/></pic:cNvPr></pic:nvPicPr>`),
      );
      const [doc] = yield* readBody(predicate(resolve(linked)) + predicate(resolve(under)));
      expect(imagesOf(doc)[0]?.target.url).toBe("https://x.test/b.png");
      const [, second] = doc.blocks;
      assert(second !== undefined && Predicate.isTagged(second, "Para"));
      assert(second.content[0] !== undefined && Predicate.isTagged(second.content[0], "Link"));
      expect(second.content[0].target.url).toBe("https://x.test/b.png");
    }),
  );

  it.effect("gives each picture of a group its own size", () =>
    Effect.gen(function* () {
      const [doc] = yield* readBody(
        predicate(resolve(inline(`<wpg:wgp>${sized(914_400)}${sized(457_200)}</wpg:wgp>`))),
      );
      expect(imagesOf(doc).map(sizeOf)).toEqual([
        { width: "1in", height: "1in" },
        { width: "0.5in", height: "1in" },
      ]);
    }),
  );

  it.effect("reads an older document's VML picture", () =>
    Effect.gen(function* () {
      const [doc, diagnostics] = yield* readBody(
        predicate(
          resolve(
            `<w:pict><v:shape style="position:absolute;width:72pt;height:36pt" alt="old"><v:imagedata r:id="rIdP"/></v:shape></w:pict>`,
          ),
        ),
      );
      const [only] = imagesOf(doc);
      assert(only !== undefined);
      expect(sizeOf(only)).toEqual({ width: "1in", height: "0.5in" });
      expect(only.alt).toEqual([str("old")]);
      expect(diagnostics).toEqual([]);
    }),
  );

  const picture = inline(pic(FILE));
  it.effect.each([
    {
      name: "a picture whose file is missing",
      xml: inline(pic(`r:embed="rIdX"`)),
      images: 0,
      left: 1,
    },
    { name: "a shape", xml: inline("<wps:wsp/>"), images: 0, left: 1 },
    {
      name: "an embedded object's preview",
      xml: `<w:object><v:shape><v:imagedata r:id="rIdP"/></v:shape></w:object>`,
      images: 1,
      left: 1,
    },
    { name: "a picture in two forms", xml: alternate(picture, picture), images: 1, left: 0 },
    {
      name: "a chart and the picture standing for it",
      xml: alternate(inline("<c:chart/>"), picture),
      images: 1,
      left: 1,
    },
    {
      name: "a text box with a picture",
      xml: inline(
        `<wps:txbx><w:txbxContent>${predicate(resolve(picture))}</w:txbxContent></wps:txbx>`,
      ),
      images: 1,
      left: 0,
    },
  ])("$name: $images read, $left reported", ({ xml, images, left }) =>
    Effect.gen(function* () {
      const [doc, diagnostics] = yield* readBody(predicate(resolve(xml)));
      expect(imagesOf(doc)).toHaveLength(images);
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(
        Array.from({ length: left }, () => "docx.contentSkipped"),
      );
    }),
  );

  it.effect.each([
    {
      name: "the caption after a picture",
      body: predicate(resolve(picture)) + caption("c"),
      expected: ["Figure"],
    },
    {
      name: "the caption before one",
      body: caption("c") + predicate(resolve(picture)),
      expected: ["Figure"],
    },
    {
      name: "a caption for each picture",
      body: predicate(resolve(picture)) + caption("a") + predicate(resolve(picture)) + caption("b"),
      expected: ["Figure", "Figure"],
    },
    {
      name: "a table's caption, which is not the picture's",
      body: `<w:tbl><w:tr><w:tc>${predicate(thunk("x"))}</w:tc></w:tr></w:tbl>${caption("t")}${predicate(resolve(picture))}`,
      expected: ["Table", "Para"],
    },
    {
      name: "a picture with text, which has no caption",
      body: predicate(resolve(picture) + thunk("x")) + caption("c"),
      expected: ["Para", "Para"],
    },
    {
      name: "a caption that only its number marks",
      body: predicate(resolve(picture)) + numbered("Figure"),
      expected: ["Figure"],
    },
    {
      name: "one that LibreOffice numbers",
      body: numbered("Illustration") + predicate(resolve(picture)),
      expected: ["Figure"],
    },
    {
      name: "a table's numbered caption, which is not the picture's",
      body: predicate(resolve(picture)) + numbered("Table") + predicate(thunk("x")),
      expected: ["Para", "Para", "Para"],
    },
    {
      name: "a table's numbered caption",
      body: numbered("Table") + `<w:tbl><w:tr><w:tc>${predicate(thunk("x"))}</w:tc></w:tr></w:tbl>`,
      expected: ["Table"],
    },
    {
      name: "a numbered heading, which is no caption",
      body: predicate(resolve(picture)) + numbered("Figure", `<w:pStyle w:val="Heading1"/>`),
      expected: ["Para", "Header"],
    },
    {
      name: "a picture with its caption in one paragraph, which is not the next one's",
      body: predicate(resolve(picture)) + numbered("Figure", "", resolve(picture)),
      expected: ["Para", "Para"],
    },
    {
      name: "a picture that can't be read, whose caption stays before it",
      body: caption("c") + predicate(resolve(inline("<wps:wsp/>"))),
      expected: ["Para", "Para"],
    },
  ])("figures: $name", ({ body, expected }) =>
    Effect.gen(function* () {
      const [doc] = yield* readBody(body);
      expect(tags(doc)).toEqual(expected);
    }),
  );
});

describe("writing DOCX pictures", () => {
  it.effect("round-trips pictures, figures and links, writing a shared file once", () =>
    Effect.gen(function* () {
      const picture = image(PICTURE, { width: "2in", height: "1in" }, `"a" & <b>`);
      const [content, diagnostics] = yield* write([
        para([str("x"), picture]),
        para([
          new Link({
            content: [image("https://x.test/a.png?a&b")],
            target: { url: "https://x.test/" },
          }),
        ]),
        new Figure({ content: [para([picture])], caption: [para([str("c")])] }),
        para([str("n"), new Note({ content: [para([picture])] })]),
      ]);
      expect(diagnostics).toEqual([]);
      const parts = partsOf(content);
      expect(Object.keys(parts).filter((name) => name.includes("media"))).toEqual([
        "word/media/image1.png",
      ]);
      expect(new TextDecoder().decode(parts["word/_rels/footnotes.xml.rels"])).toContain(
        "media/image1.png",
      );
      const doc = yield* makeDocxReader().read(content);
      expect(tags(doc)).toEqual(["Para", "Para", "Figure", "Para"]);
      const [first, second] = imagesOf(doc);
      assert(first !== undefined && second !== undefined);
      expect(first.target.url).toBe(PICTURE);
      expect(first.alt).toEqual(picture.alt);
      expect(sizeOf(first)).toEqual({ width: "2in", height: "1in" });
      expect(second.target.url).toBe("https://x.test/a.png?a&b");
      const figure = doc.blocks[2];
      assert(figure !== undefined && Predicate.isTagged(figure, "Figure"));
      expect(blocksToText(figure.caption)).toBe("c");
    }),
  );

  it.effect.each([
    { name: "its own size", data: {}, size: [2, 1] },
    { name: "a width, the height following it", data: { width: "1in" }, size: [1, 0.5] },
    { name: "a height, the width following it", data: { height: "72pt" }, size: [2, 1] },
    { name: "a percentage of the text's width", data: { width: "50%" }, size: [3.25, 1.625] },
    { name: "pixels", data: { width: "96", height: "48px" }, size: [1, 0.5] },
    { name: "Pandoc's small lengths", data: { width: "5.0e-1in", height: "1in" }, size: [0.5, 1] },
    { name: "a length it can't read", data: { width: "3em" }, size: [2, 1] },
  ])("draws a picture at $name", ({ data, size }) =>
    Effect.gen(function* () {
      expect(yield* written(image(PICTURE, data))).toEqual(size);
    }),
  );

  it.effect("fits a picture wider than the page", () =>
    Effect.gen(function* () {
      const wide = addResource({}, new Resource({ mediaType: "image/png", bytes: png(1248, 96) }));
      expect(yield* written(image(resourceUrl(wide.id)), wide.resources)).toEqual([6.5, 0.5]);
    }),
  );

  it.effect("writes the file of a data address, and names an SVG for Word", () =>
    Effect.gen(function* () {
      const svg = `data:image/svg+xml;base64,${btoa(`<svg width="96" height="96"/>`)}`;
      const [content] = yield* write([para([image(svg)])]);
      const parts = partsOf(content);
      expect(parts["word/media/image1.svg"]).toBeDefined();
      expect(new TextDecoder().decode(parts["word/document.xml"])).toContain("asvg:svgBlip");
    }),
  );

  it.effect("reports a picture without a file, and what a figure or an image loses", () =>
    Effect.gen(function* () {
      const [content, diagnostics] = yield* write([
        para([image("resource:none", {}, "alt")]),
        para([image(PICTURE, { loading: "lazy" })]),
        new Figure({ content: [para([str("text")])], caption: [] }),
      ]);
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
        "docx.imageMissing",
        "docx.imageAttributesSkipped",
        "docx.figureFlattened",
      ]);
      const doc = yield* makeDocxReader().read(content);
      expect(blocksToText(doc.blocks)).toContain("alt");
    }),
  );

  it("narrow leaves an embedded picture's id out of its text", () => {
    const { document: doc } = narrow(
      document([para([image(PICTURE, {}, "alt")])], {}, resources),
      Plain,
    );
    expect(blocksToText(doc.blocks)).toBe("alt");
  });
});
