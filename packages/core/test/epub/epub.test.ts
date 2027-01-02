import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { describe, expect } from "vite-plus/test";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics, contentToBytes } from "@thomasfosterau/effect-document/Io";
import {
  Attributes,
  type Block,
  Div,
  document,
  type Document,
  Header,
  header,
  image,
  Link,
  link,
  Math as Equation,
  Note,
  para,
  Resource,
  resourceUrl,
  Span,
  str,
} from "@thomasfosterau/effect-document/Document";
import {
  type EpubFeature,
  type EpubWriterOptions,
  makeEpubReader,
  makeEpubWriter,
  sniffEpub,
} from "../../src/epub/index.ts";
import { ZipReader, zipOf } from "../../src/zip/archive.ts";

type Files = Readonly<Record<string, string | Uint8Array>>;

const CONTAINER = `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

const page = (body: string, attributes = "") =>
  `<?xml version="1.0"?><!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "x.dtd"><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"${attributes}><head><title>t</title></head><body>${body}</body></html>`;

/** A package whose manifest has each of `items`, as `id: [href, type]`, and whose spine has the ids in `spine`. */
const packageOf = (
  items: Readonly<Record<string, readonly [href: string, mediaType: string]>>,
  spine: ReadonlyArray<string>,
  metadata = "",
) =>
  `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata><manifest>${Record.toEntries(
    items,
  )
    .map(([id, [href, type]]) => `<item id="${id}" href="${href}" media-type="${type}"/>`)
    .join(
      "",
    )}</manifest><spine>${spine.map((id) => `<itemref idref="${id}"/>`).join("")}</spine></package>`;

const book = (files: Files) =>
  bytes(
    zipOf({ mimetype: "application/epub+zip", "META-INF/container.xml": CONTAINER, ...files }, 6),
  );

/** A book of pages alone. */
const pagesBook = (pages: Readonly<Record<string, string>>, others: Files = {}) =>
  book({
    "OPS/book.opf": packageOf(
      Record.map(pages, (_, name) => [`${name}.xhtml`, "application/xhtml+xml"] as const),
      Record.keys(pages),
    ),
    ...Record.mapEntries(pages, (body, name) => [`OPS/${name}.xhtml`, page(body)]),
    ...others,
  });

const read = makeEpubReader().read;

const write = (doc: Document, options: EpubWriterOptions = {}) =>
  makeEpubWriter(options).write(trustAs<EpubFeature>(doc));

/** The text of a file of a book that the writer made. */
const fileOf = (content: Uint8Array, name: string) =>
  Option.match(new ZipReader(content).bytes(name), {
    onNone: () => "",
    onSome: (data) => new TextDecoder().decode(data),
  });

const withId = (id: string) => Option.some(Attributes.make({ id: Option.some(id) }));

const heading = (id: string, text: string) =>
  new Header({ level: 1, attr: withId(id), content: [str(text)] });

const note = (text: string) => new Note({ content: [para([str(text)])] });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** The bytes of a book of `doc`. */
const written = (doc: Document, options: EpubWriterOptions = {}) =>
  Effect.map(write(doc, options), contentToBytes);

/** How sure the sniffer is of an archive. */
const confidence = (files: Files) =>
  Option.getOrElse(
    Option.map(sniffEpub(bytes(zipOf(files, 0))), (sniff) => sniff.confidence),
    () => 0,
  );

describe("reading", () => {
  it.effect("the pages are in the order of the spine, with links and ids as of one page", () =>
    Effect.gen(function* () {
      const doc = yield* read(
        pagesBook({
          two: `<p id="a">second <a href="one.xhtml#a">back</a> <a href="one.xhtml">start</a></p>`,
          one: `<h1>First</h1><p><span id="a">x</span> <a href="two.xhtml#a">on</a></p>`,
        }),
      );
      expect(doc.blocks).toEqual([
        para([
          new Span({
            attr: withId("a"),
            content: [
              str("second "),
              link([str("back")], "#one-a"),
              str(" "),
              link([str("start")], "#one"),
            ],
          }),
        ]),
        heading("one", "First"),
        para([
          new Span({ attr: withId("one-a"), content: [str("x")] }),
          str(" "),
          link([str("on")], "#a"),
        ]),
      ]);
    }),
  );

  it.effect("the metadata and the cover of an EPUB 2 book", () =>
    Effect.gen(function* () {
      const metadata = `<dc:title>A  Book</dc:title><dc:creator>One</dc:creator><dc:creator>Two</dc:creator><dc:subject>x</dc:subject><dc:identifier>other</dc:identifier><dc:identifier id="uid">main</dc:identifier><dc:date>2001</dc:date><meta name="cover" content="pic"/>`;
      const doc = yield* read(
        book({
          "OPS/book.opf": packageOf(
            {
              pic: ["pictures/a%20b.png", "image/png"],
              c: ["cover.xhtml", "application/xhtml+xml"],
            },
            ["c"],
            metadata,
          ),
          "OPS/cover.xhtml": page(
            `<svg:svg xmlns:svg="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><svg:image xlink:href="pictures/a%20b.png"/></svg:svg>`,
          ),
          "OPS/pictures/a b.png": PNG,
        }),
      );
      const [id = ""] = Record.keys(Option.getOrElse(doc.resources, () => ({})));
      expect(doc.meta).toEqual({
        title: "A Book",
        author: "One; Two",
        keywords: "x",
        identifier: "main",
        created: "2001",
        "cover-image": resourceUrl(id),
      });
      expect(doc.blocks).toMatchObject([{ content: [image(resourceUrl(id))] }]);
    }),
  );

  it.effect("XHTML that HTML reads otherwise", () =>
    Effect.gen(function* () {
      const doc = yield* read(
        pagesBook({
          a: `<p>a<a id="x"/>b<![CDATA[<c> & ]]>d</p><script/><p>e</p><m:math xmlns:m="http://www.w3.org/1998/Math/MathML"><m:mi>x</m:mi></m:math>`,
        }),
      );
      expect(doc.blocks).toEqual([
        para([str("a"), new Span({ attr: withId("x"), content: [] }), str("b<c> & d")]),
        para([str("e")]),
        expect.objectContaining({
          content: [new Equation({ mathType: "inline", text: "x" })],
        }),
      ]);
    }),
  );

  it.effect("a note may be in another file than its reference", () =>
    Effect.gen(function* () {
      const doc = yield* read(
        pagesBook({
          text: `<p>a<a epub:type="noteref" href="notes.xhtml#n1">1</a></p>`,
          notes: `<section epub:type="endnotes"><ol><li id="n1" epub:type="endnote"><p>b</p></li></ol></section>`,
        }),
      );
      expect(doc.blocks).toEqual([para([str("a"), note("b")])]);
    }),
  );

  it.effect.each<readonly [name: string, files: Files, code: string]>([
    ["no container", { "META-INF/container.xml": "<container/>" }, "MissingPart"],
    ["no package", {}, "MissingPart"],
    ["a package that is no XML", { "OPS/book.opf": "<package>" }, "MalformedXml"],
    ["no pages", { "OPS/book.opf": packageOf({}, []) }, "MissingPart"],
    [
      "a page that is not there",
      { "OPS/book.opf": packageOf({ a: ["a.xhtml", "application/xhtml+xml"] }, ["a"]) },
      "MissingPart",
    ],
    [
      "a page that is encrypted",
      {
        "OPS/book.opf": packageOf({ a: ["a.xhtml", "application/xhtml+xml"] }, ["a"]),
        "META-INF/encryption.xml": `<encryption xmlns:e="http://www.w3.org/2001/04/xmlenc#"><e:EncryptedData><e:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><e:CipherData><e:CipherReference URI="OPS/a.xhtml"/></e:CipherData></e:EncryptedData></encryption>`,
      },
      "Encrypted",
    ],
  ])("fails for %s", ([, files, code]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read(book(files)));
      expect(error.code).toEqual(Option.some(code));
    }),
  );

  it.effect("fonts that are hidden from copying don't stop a book being read", () =>
    Effect.gen(function* () {
      const encryption = `<encryption xmlns:e="http://www.w3.org/2001/04/xmlenc#"><e:EncryptedData><e:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><e:CipherData><e:CipherReference URI="OPS/a.xhtml"/></e:CipherData></e:EncryptedData></encryption>`;
      const doc = yield* read(
        pagesBook({ a: "<p>a</p>" }, { "META-INF/encryption.xml": encryption }),
      );
      expect(doc.blocks).toEqual([para([str("a")])]);
    }),
  );

  it.effect("limits hold, and what is no zip is refused", () =>
    Effect.gen(function* () {
      const reader = makeEpubReader({
        limits: Option.some({ maxEntrySize: Option.some(1000) }),
      });
      const big = yield* Effect.flip(reader.read(pagesBook({ a: `<p>${"x".repeat(1000)}</p>` })));
      expect(big.code).toEqual(Option.some("LimitExceeded"));
      const text = yield* Effect.flip(read(bytes(new Uint8Array(100))));
      expect(text.code).toEqual(Option.some("InvalidContainer"));
    }),
  );
});

describe("writing", () => {
  it.effect("a page for each chapter, with links between them, reads back as it was", () =>
    Effect.gen(function* () {
      const blocks: ReadonlyArray<Block> = [
        para([str("before "), link([str("on")], "#second"), note("one")]),
        header(1, [str("First")]),
        header(2, [str("Under")]),
        new Div({
          content: [heading("second", "Second"), para([str("a"), note("two"), note("three")])],
        }),
        para([link([str("back")], "#second"), link([str("nowhere")], "#missing")]),
      ];
      const content = yield* written(document(blocks));
      expect(fileOf(content, "EPUB/text/ch001.xhtml")).toContain('href="ch003.xhtml#second"');
      expect(fileOf(content, "EPUB/text/ch002.xhtml")).toContain('<h2 id="toc-2">Under</h2>');
      const last = fileOf(content, "EPUB/text/ch003.xhtml");
      expect(last).toContain('<a href="#second">back</a><a data-href="#missing">nowhere</a>');
      expect(last).toContain('<li id="fn2" epub:type="footnote">');
      expect(fileOf(content, "EPUB/nav.xhtml")).toContain(
        `<li><a href="text/ch002.xhtml#toc-1">First</a>\n<ol>\n<li><a href="text/ch002.xhtml#toc-2">Under</a></li>\n</ol>\n</li>\n<li><a href="text/ch003.xhtml#second">Second</a></li>`,
      );
      expect((yield* read(bytes(content))).blocks).toEqual(blocks);
    }),
  );

  it.effect("an id that the contents would use is left to the heading that has it", () =>
    Effect.gen(function* () {
      const blocks = [
        header(1, [str("a")]),
        heading("toc-1", "b"),
        para([link([str("c")], "#toc-1")]),
      ];
      const content = yield* written(document(blocks));
      expect(fileOf(content, "EPUB/text/ch001.xhtml")).toContain('<h1 id="toc-2">a</h1>');
      expect((yield* read(bytes(content))).blocks).toEqual(blocks);
    }),
  );

  it.effect("where chapters are divided is an option", () =>
    Effect.gen(function* () {
      const doc = document([header(1, [str("a")]), header(2, [str("b")]), header(2, [str("c")])]);
      const last = (splitLevel: number) =>
        Effect.map(written(doc, { splitLevel: Option.some(splitLevel) }), (content) =>
          [1, 2, 3].filter((count) => fileOf(content, `EPUB/text/ch00${count}.xhtml`) !== ""),
        );
      expect(yield* last(0)).toEqual([1]);
      expect(yield* last(1)).toEqual([1]);
      expect(yield* last(2)).toEqual([1, 2, 3]);
    }),
  );

  it.effect("pictures are files, and those a book can't have are their alternate text", () =>
    Effect.gen(function* () {
      const doc = document(
        [
          para([image("resource:p", [str("a")]), image("resource:p", [str("b")])]),
          para([
            image("resource:t", [str("tiff")]),
            image("https://example.com/x.png", [str("far")]),
          ]),
        ],
        { "cover-image": "resource:p" },
        {
          p: new Resource({ mediaType: "image/png", bytes: PNG }),
          t: new Resource({ mediaType: "image/tiff", bytes: PNG }),
        },
      );
      const [content, diagnostics] = yield* collectDiagnostics(written(doc));
      expect(diagnostics).toMatchObject([
        { code: "epub.imageMissing", detail: expect.stringMatching(/^2 /) },
      ]);
      expect(fileOf(content, "EPUB/package.opf")).toContain(
        '<item id="image1" href="media/image1.png" media-type="image/png" properties="cover-image"/>\n</manifest>',
      );
      const back = yield* read(bytes(content));
      const [id = ""] = Record.keys(Option.getOrElse(back.resources, () => ({})));
      expect(back.meta["cover-image"]).toBe(resourceUrl(id));
      expect(back.blocks).toEqual([
        para([image(resourceUrl(id), [str("a")]), image(resourceUrl(id), [str("b")])]),
        para([str("tifffar")]),
      ]);
    }),
  );

  it.effect("attributes that would make a page invalid are kept for the reader", () =>
    Effect.gen(function* () {
      const blocks = [
        para([
          new Link({
            attr: Option.some(
              Attributes.make({
                data: Option.some({ target: "_blank", "aria-describedby": "no" }),
              }),
            ),
            content: [str("a")],
            target: { url: "other.html", title: Option.none() },
          }),
        ]),
      ];
      const content = yield* written(document(blocks));
      expect(fileOf(content, "EPUB/text/ch001.xhtml")).toContain(
        '<a data-href="other.html" data-attributes="{&quot;target&quot;:&quot;_blank&quot;,&quot;aria-describedby&quot;:&quot;no&quot;}">a</a>',
      );
      expect((yield* read(bytes(content))).blocks).toEqual(blocks);
    }),
  );

  it.effect(
    "the metadata comes back, and what a book must have is made up where there is none",
    () =>
      Effect.gen(function* () {
        const meta = {
          title: "A & B",
          lang: "en-au",
          author: "One; Two",
          identifier: "urn:isbn:1",
          keywords: "x, y",
          created: "2020-01",
          modified: "2021-02-03T04:05:06Z",
        };
        const text = [para([str("a\u0000\u0001")])];
        expect((yield* read(bytes(yield* written(document(text, meta))))).meta).toEqual(meta);

        const bare = yield* written(document(text));
        expect(fileOf(bare, "EPUB/package.opf")).toMatch(
          /<dc:title>Untitled<\/dc:title>\n<dc:language>und<\/dc:language>\n<dc:identifier id="id">urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}</,
        );
        const back = yield* read(bytes(bare));
        expect(Record.keys(back.meta)).toEqual(["title", "identifier"]);
        expect(back.blocks).toEqual([para([str("a\ufffd\ufffd")])]);
        // the same document is the same bytes
        expect(yield* written(document(text))).toEqual(bare);
      }),
  );

  it.effect("the first entry is the type, as it is, and a style sheet is linked to", () =>
    Effect.gen(function* () {
      const css = "p { margin: 0 }";
      const content = yield* written(document([para([str("a")])]), { css: Option.some(css) });
      expect(new TextDecoder().decode(content.subarray(30, 58))).toBe(
        "mimetypeapplication/epub+zip",
      );
      expect(fileOf(content, "EPUB/style.css")).toBe(css);
      expect(fileOf(content, "EPUB/text/ch001.xhtml")).toContain(
        '<link rel="stylesheet" href="../style.css"/>',
      );
    }),
  );
});

describe("sniffEpub", () => {
  it("goes by the type an archive gives, and by its container where it gives none", () => {
    expect(confidence({ mimetype: "application/epub+zip\n" })).toBe(1);
    expect(confidence({ "META-INF/container.xml": CONTAINER })).toBe(0.9);
    expect(
      confidence({ mimetype: "application/vnd.oasis", "META-INF/container.xml": CONTAINER }),
    ).toBe(0);
    expect(sniffEpub(bytes(PNG))).toEqual(Option.none());
  });
});
