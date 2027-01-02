import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  Attributes,
  type Block,
  blocksToText,
  BlockQuote,
  bulletList,
  DEFAULT_MAX_NESTING_DEPTH,
  codeBlock,
  document,
  OrderedList,
  Quoted,
  emph,
  header,
  HorizontalRule,
  type Inline,
  LineBlock,
  Link,
  link,
  math,
  orderedList,
  para,
  plainText,
  str,
  strong,
  table,
  Table,
  Header,
  Span,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { Docx, makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";

type DocxF = FeaturesOf<typeof Docx>;
const doc = (blocks: ReadonlyArray<Block>) => trustAs<DocxF>(document(blocks));
const roundtrip = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    return yield* makeDocxReader().read(yield* makeDocxWriter().write(doc(blocks)));
  });

const findInline = (inlines: ReadonlyArray<Inline>, tag: string): Option.Option<Inline> => {
  for (const inline of inlines) {
    if (inline._tag === tag) return Option.some(inline);
    // a note holds blocks: search the inlines of its paragraphs
    const kids = Predicate.isTagged(inline, "Note")
      ? inline.content.flatMap(inlinesOf)
      : "content" in inline
        ? inline.content
        : [];
    const found = findInline(kids, tag);
    if (Option.isSome(found)) return found;
  }
  return Option.none();
};

/** A one-cell table as the reader returns it (no column specs). */
const cellTable = (text: string) =>
  new Table({
    colSpecs: [],
    head: [],
    body: [new TableRow({ cells: [new TableCell({ content: [para([str(text)])] })] })],
    foot: [],
  });

describe("DOCX round-trip", () => {
  it.effect("preserves a heading level", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([header(3, [str("Section")])]);
      expect(back.blocks[0]).toMatchObject({ _tag: "Header", level: 3 });
    }),
  );

  it.effect("preserves bold / italic runs", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([para([strong([str("b")]), emph([str("i")])])]);
      const block = back.blocks[0];
      expect(block?._tag).toBe("Para");
      assert(block?._tag === "Para");
      expect(Option.isSome(findInline(block.content, "Strong"))).toBe(true);
      expect(Option.isSome(findInline(block.content, "Emph"))).toBe(true);
    }),
  );

  it.effect("preserves equations, in the text and on lines of their own", () =>
    Effect.gen(function* () {
      const blocks = [
        para([str("so "), math("x_1+\\frac{1}{2}"), str(" and")]),
        para([math("\\sum_{i=1}^ni", "display")]),
      ];
      expect((yield* roundtrip(blocks)).blocks).toEqual(blocks);
    }),
  );

  it.effect("preserves a hyperlink and its URL", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        para([str("see "), link([str("here")], "https://example.com")]),
      ]);
      const block = back.blocks[0];
      assert(block?._tag === "Para");
      const lnk = block.content.find((inline) => Predicate.isTagged(inline, "Link"));
      expect(lnk).toMatchObject({ _tag: "Link", target: { url: "https://example.com" } });
    }),
  );

  it.effect("a link reads back without an Underline: its look is the Hyperlink style", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([para([link([str("here")], "https://example.com")])]);
      const block = back.blocks[0];
      assert(block?._tag === "Para");
      expect(block.content).toEqual([
        expect.objectContaining({
          _tag: "Link",
          content: [expect.objectContaining({ text: "here" })],
        }),
      ]);
    }),
  );

  it.effect("blocks outside the profile are written best-effort, as their text", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        new HorizontalRule(),
        new BlockQuote({ content: [para([str("quoted")])] }),
        new LineBlock({ lines: [[str("one")], [str("two")]] }),
      ]);
      expect(blocksToText(back.blocks)).toContain("quoted");
      expect(blocksToText(back.blocks)).toContain("two");
    }),
  );

  it.effect(
    "a writer told to trust the document still writes the text of blocks outside the profile",
    () =>
      Effect.gen(function* () {
        const file = yield* makeDocxWriter().write(
          doc([
            new HorizontalRule(),
            new BlockQuote({ content: [para([str("quoted")])] }),
            new LineBlock({ lines: [[str("one")], [str("two")]] }),
          ]),
          { trusted: Option.some(true) },
        );
        const back = yield* makeDocxReader().read(file);
        expect(
          back.blocks.map((block) => blocksToText([block])).filter((text) => text !== ""),
        ).toEqual(["quoted", "one", "two"]);
      }),
  );

  it.effect("adjacent bullet lists stay two lists", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        bulletList([[plainText("a")]]),
        bulletList([[plainText("b")]]),
      ]);
      expect(back.blocks.map((block) => block._tag)).toEqual(["BulletList", "BulletList"]);
    }),
  );

  it.effect("a heading that leads a list item keeps its level", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([bulletList([[header(2, [str("h")])]])]);
      expect(back.blocks[0]).toMatchObject({
        _tag: "BulletList",
        items: [[{ _tag: "Header", level: 2 }]],
      });
    }),
  );

  it.effect("preserves bullet and ordered lists", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        bulletList([[plainText("a")], [plainText("b")]]),
        orderedList([[plainText("1")], [plainText("2")]]),
      ]);
      expect(back.blocks.map((block) => block._tag)).toEqual(["BulletList", "OrderedList"]);
      const bl = back.blocks[0];
      assert(bl?._tag === "BulletList");
      expect(bl.items).toHaveLength(2);
    }),
  );

  it.effect("preserves a table with a header row", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        table({
          headers: Option.some(["Name", "Age"]),
          rows: [[[plainText("alice")], [plainText("30")]]],
        }),
      ]);
      const block = back.blocks[0];
      expect(block?._tag).toBe("Table");
      assert(block?._tag === "Table");
      expect(block.head).toHaveLength(1);
      expect(block.body).toHaveLength(1);
      expect(blocksToText([block])).toContain("Name\tAge");
    }),
  );

  it.effect("output conforms to the DOCX profile", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([header(1, [str("Hi")]), para([emph([str("x")])])]);
      expect(Docx.is(back)).toBe(true);
    }),
  );
});

/** A paragraph inside `count` nested single-cell tables. */
const nestedTables = (count: number): Block => {
  let block: Block = para([str("x")]);
  for (let index = 0; index < count; index++) block = table({ rows: [[[block]]] });
  return block;
};

/**
 * `depth` nested single-cell tables around a paragraph, built as XML rather
 * than through the (recursive) writer, whose rendering of a very deep
 * document would exhaust Node's stack before the reader is ever reached.
 */
const deepTables = (depth: number) => {
  const text = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const body =
    "<w:tbl><w:tr><w:tc>".repeat(depth) +
    "<w:p><w:r><w:t>x</w:t></w:r></w:p>" +
    "</w:tc></w:tr></w:tbl>".repeat(depth);
  return bytes(
    zipSync({
      "_rels/.rels": strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(`<w:document ${text}><w:body>${body}</w:body></w:document>`),
    }),
  );
};

/** A DOCX of a paragraph inside `count` nested tables, written by our writer. */
const nestedDocx = (count: number) => makeDocxWriter().write(doc([nestedTables(count)]));

describe("DOCX nesting limit", () => {
  it.effect("tables nested past maxDepth fail with a LimitExceeded DocumentParseError", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        makeDocxReader({ maxDepth: Option.some(10) }).read(yield* nestedDocx(10)),
      );
      expect(error).toMatchObject({
        _tag: "DocumentParseError",
        format: "docx",
        code: Option.some("LimitExceeded"),
      });
    }),
  );

  it.effect("tables nested within maxDepth read normally", () =>
    Effect.gen(function* () {
      const back = yield* makeDocxReader({ maxDepth: Option.some(10) }).read(yield* nestedDocx(8));
      expect(blocksToText(back.blocks)).toBe("x");
    }),
  );

  it.effect("the default limit refuses very deep nesting", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(makeDocxReader().read(deepTables(1500)));
      expect(error).toMatchObject({ code: Option.some("LimitExceeded") });
    }),
  );

  it.effect("nesting exactly at the default limit reads without exhausting the stack", () =>
    Effect.gen(function* () {
      // 998 tables, their innermost paragraph and its text: 1000 levels
      const back = yield* makeDocxReader().read(deepTables(DEFAULT_MAX_NESTING_DEPTH - 2));
      expect(blocksToText(back.blocks)).toBe("x");
    }),
  );
});

/** A run of `text`, with `rPr` as its properties. */
const resolve = (text: string, rPr = "") =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** A paragraph-like block's inlines (none for any other block). */
const inlinesOf = (block?: Block): ReadonlyArray<Inline> =>
  block !== undefined &&
  (Predicate.isTagged(block, "Para") ||
    Predicate.isTagged(block, "Plain") ||
    Predicate.isTagged(block, "Header"))
    ? block.content
    : [];
/** Write `blocks`, and return a lookup of the package parts' text by path. */
const parts = (blocks: ReadonlyArray<Block>) =>
  Effect.gen(function* () {
    const out = yield* makeDocxWriter().write(doc(blocks));

    assert(Predicate.isTagged(out, "Bytes"), "expected bytes");
    const files = unzipSync(out.bytes);
    return (path: string) => (files[path] === undefined ? undefined : strFromU8(files[path]));
  });
/** A list item of numbering 9 at `ilvl`. */
const numbered9 = (text: string, ilvl: number) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="9"/></w:numPr></w:pPr>${resolve(text)}</w:p>`;
/** A `ListParagraph` item of numbering 4 at `ilvl`. */
const listParagraph4 = (text: string, ilvl: number) =>
  `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="4"/></w:numPr></w:pPr>${resolve(text)}</w:p>`;
/** A `ListParagraph` with no numbering, indented by the `ind` attributes. */
const indented = (text: string, ind: string) =>
  `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:ind ${ind}/></w:pPr>${resolve(text)}</w:p>`;
/** Bookmark `name` (id `id`) around `inner`. */
const bm = (id: number, name: string, inner: string) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${inner}<w:bookmarkEnd w:id="${id}"/>`;

describe("DOCX correctness", () => {
  const writer = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
  const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

  /** A hand-built package around a `w:body`, with optional numbering and hyperlink rels. */
  const docxWith = (body: string, numbering?: string, rels = "") => {
    const files = {
      "_rels/.rels": strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(`<w:document ${writer}><w:body>${body}</w:body></w:document>`),
      "word/_rels/document.xml.rels": strToU8(
        `<Relationships xmlns="${PKG}">` +
          (numbering === undefined
            ? ""
            : `<Relationship Id="rIdN" Type="${REL}/numbering" Target="numbering.xml"/>`) +
          rels +
          `</Relationships>`,
      ),
    };
    return bytes(
      zipSync(
        numbering === undefined
          ? files
          : {
              ...files,
              "word/numbering.xml": strToU8(`<w:numbering ${writer}>${numbering}</w:numbering>`),
            },
      ),
    );
  };
  const read = (body: string, numbering?: string, rels?: string) =>
    makeDocxReader().read(docxWith(body, numbering, rels));

  it.effect("reports what it leaves out once per kind, and nothing for deleted text", () =>
    Effect.gen(function* () {
      const [, notes] = yield* collectDiagnostics(
        read(
          `<w:p><w:r><w:t>a</w:t><w:footnoteReference w:id="2"/></w:r>` +
            `<w:r><w:drawing><x/></w:drawing></w:r><w:r><w:footnoteReference w:id="3"/></w:r>` +
            `<w:del><w:r><w:drawing/></w:r></w:del></w:p>` +
            `<w:sectPr><w:headerReference w:type="default" r:id="rId9"/></w:sectPr>`,
        ),
      );
      expect(notes.map((note) => [note.code, note.severity, note.detail])).toEqual([
        ["docx.contentSkipped", "dropped-content", "footnotes are not read: 2 left out"],
        [
          "docx.contentSkipped",
          "dropped-content",
          "pictures and drawings are not read: 1 left out",
        ],
        ["docx.contentSkipped", "dropped-content", "headers are not read: 1 left out"],
      ]);
    }),
  );

  it.effect(
    "reads the characters of symbol fonts, and reports those of a font it does not know",
    () =>
      Effect.gen(function* () {
        const [back, notes] = yield* collectDiagnostics(
          read(
            `<w:p><w:r><w:sym w:font="Symbol" w:char="F061"/><w:sym w:font="wingdings" w:char="00FC"/>` +
              `<w:sym w:font="Arial" w:char="2022"/><w:sym w:font="Mine" w:char="F041"/></w:r>` +
              `<w:r><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr><w:t>b\uf062</w:t></w:r>` +
              `<w:r><w:t>\uf062</w:t></w:r></w:p>`,
          ),
        );
        expect(blocksToText(back.blocks)).toBe("α✓•bβ\uf062");
        expect(notes.map(({ detail }) => detail)).toEqual(["symbols are not read: 1 left out"]);
      }),
  );

  it.effect("keeps the text in a w:dir or w:bdo direction wrapper", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p><w:dir w:val="rtl"><w:r><w:t>one</w:t></w:r></w:dir>` +
          `<w:bdo w:val="ltr"><w:r><w:t>two</w:t></w:r></w:bdo></w:p>`,
      );
      expect(blocksToText(back.blocks).trim()).toBe("onetwo");
    }),
  );

  // ---- writer

  it.effect("1. a hyperlink URL with a quote produces a readable package", () =>
    Effect.gen(function* () {
      const url = `https://example.com/?q="x"&y=1`;
      const back = yield* roundtrip([para([link([str("l")], url)])]);
      expect(findInline(inlinesOf(back.blocks[0]), "Link")).toMatchObject(
        Option.some({ target: { url } }),
      );
    }),
  );

  it.effect("2. separate ordered lists restart, and start round-trips", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        orderedList([[plainText("a")], [plainText("b")]]),
        para([str("between")]),
        new OrderedList({ start: Option.some(5), items: [[plainText("c")]] }),
      ]);
      expect(back.blocks.map((block) => block._tag)).toEqual([
        "OrderedList",
        "Para",
        "OrderedList",
      ]);
      expect(back.blocks[0]).toMatchObject({ start: Option.none() });
      expect(back.blocks[2]).toMatchObject({ start: Option.some(5) });
      const numbering = (yield* parts([
        orderedList([[plainText("a")]]),
        orderedList([[plainText("b")]]),
      ]))("word/numbering.xml")!;
      expect(numbering.match(/<w:num w:numId=/g)).toHaveLength(2);
      expect(numbering).toContain(`<w:startOverride w:val="1"/>`);
    }),
  );

  it.effect("3. nested lists and other item blocks are kept", () =>
    Effect.gen(function* () {
      const nested = bulletList([
        [plainText("a"), orderedList([[plainText("a1")], [plainText("a2")]])],
        [plainText("b")],
      ]);
      expect((yield* roundtrip([nested])).blocks).toEqual([nested]);
      const back = yield* roundtrip([bulletList([[plainText("a"), codeBlock("x = 1")]])]);
      expect(blocksToText(back.blocks)).toContain("x = 1");
    }),
  );

  it.effect("an item's blocks after its first paragraph stay in the item", () =>
    Effect.gen(function* () {
      const lists = [
        bulletList([[plainText("a"), para([str("a, continued")])], [plainText("b")]]),
        orderedList([
          [plainText("one"), codeBlock("x = 1"), cellTable("cell")],
          [plainText("two"), header(2, [str("heading")])],
        ]),
      ];
      expect((yield* roundtrip(lists)).blocks).toEqual(lists);
    }),
  );

  it.effect("an item that starts with a code block, table or list keeps it", () =>
    Effect.gen(function* () {
      const list = bulletList([
        [codeBlock("first")],
        [cellTable("t"), para([str("after")])],
        [bulletList([[plainText("inner")]]), para([str("outer again")])],
      ]);
      expect((yield* roundtrip([list])).blocks).toEqual([list]);
    }),
  );

  it.effect("a continuation after a nested list returns to its own item", () =>
    Effect.gen(function* () {
      const list = bulletList([
        [
          plainText("a"),
          orderedList([[plainText("a1"), para([str("a1 more")])]]),
          para([str("a more")]),
        ],
        [plainText("b")],
      ]);
      expect((yield* roundtrip([list, para([str("after the list")])])).blocks).toEqual([
        list,
        para([str("after the list")]),
      ]);
    }),
  );

  it.effect("continuation blocks are indented to their item's level", () =>
    Effect.gen(function* () {
      const xml = (yield* parts([
        bulletList([[plainText("a"), para([str("p")]), table({ rows: [[[para([str("t")])]]] })]]),
      ]))("word/document.xml");
      expect(xml).toContain(`<w:p><w:pPr><w:ind w:left="720"/></w:pPr>`);
      expect(xml).toContain(`<w:tblInd w:w="720" w:type="dxa"/>`);
    }),
  );

  it.effect("4. Quoted keeps its quotation marks", () =>
    Effect.gen(function* () {
      const back = yield* roundtrip([
        para([
          new Quoted({ quoteType: "double", content: [str("hi")] }),
          new Quoted({ quoteType: "single", content: [str("yo")] }),
        ]),
      ]);
      expect(blocksToText(back.blocks)).toBe("“hi”‘yo’");
    }),
  );

  it.effect("5. newlines and tabs become w:br and w:tab; code blocks round-trip", () =>
    Effect.gen(function* () {
      const xml = (yield* parts([codeBlock("a\n\tb"), para([str("c\nd")])]))("word/document.xml")!;
      expect(xml).toContain("<w:br/>");
      expect(xml).toContain("<w:tab/>");
      expect(xml).not.toMatch(/<w:t[^>]*>[^<]*\n/);
      expect((yield* roundtrip([codeBlock("a\n\tb")])).blocks).toEqual([codeBlock("a\n\tb")]);
    }),
  );

  it.effect("6. a styles part defines the styles the document uses", () =>
    Effect.gen(function* () {
      const get = yield* parts([
        header(1, [str("h")]),
        codeBlock("c"),
        table({ rows: [[[para([str("t")])]]] }),
      ]);
      const styles = get("word/styles.xml")!;
      for (const id of ["Heading1", "Heading6", "Code", "TableGrid"])
        expect(styles).toContain(`w:styleId="${id}"`);
      expect(get("word/_rels/document.xml.rels")).toContain(`Target="styles.xml"`);
      expect(get("[Content_Types].xml")).toContain("/word/styles.xml");
    }),
  );

  // ---- reader

  it.effect("7. explicit off values of toggle properties are off", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p>${resolve("a", `<w:b w:val="0"/><w:i w:val="false"/><w:strike w:val="off"/><w:u w:val="none"/>`)}${resolve("b", `<w:b/><w:u w:val="single"/>`)}</w:p>`,
      );
      const content = inlinesOf(back.blocks[0]);
      expect(content[0]).toMatchObject({ _tag: "Str", text: "a" });
      expect(content[1]!._tag).toBe("Underline");
    }),
  );

  it.effect("8. numId 0 is not a list", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr></w:pPr>${resolve("x")}</w:p>`,
      );
      expect(back.blocks[0]!._tag).toBe("Para");
    }),
  );

  it.effect("9. the list kind comes from numbering.xml", () =>
    Effect.gen(function* () {
      const numbering =
        `<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="lowerRoman"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>` +
        `<w:num w:numId="9"><w:abstractNumId w:val="7"/></w:num>`;
      const back = yield* read(numbered9("i", 0) + numbered9("dot", 1), numbering);
      expect(back.blocks).toEqual([
        new OrderedList({
          numberStyle: Option.some("lower-roman"),
          items: [[plainText("i"), bulletList([[plainText("dot")]])]],
        }),
      ]);
    }),
  );

  it.effect("a paragraph indented to an open list's level continues its last item", () =>
    Effect.gen(function* () {
      const numbering =
        `<w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:lvl>` +
        `<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/><w:pPr><w:ind w:start="1080" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>` +
        `<w:num w:numId="4"><w:abstractNumId w:val="3"/></w:num>`;
      const back = yield* read(
        listParagraph4("a", 0) +
          listParagraph4("a1", 1) +
          indented("a1 more", `w:left="1080"`) +
          indented("a more", `w:start="360"`) +
          indented("not the list's", `w:left="2000"`),
        numbering,
      );
      expect(back.blocks).toEqual([
        bulletList([
          [
            plainText("a"),
            bulletList([[plainText("a1"), para([str("a1 more")])]]),
            para([str("a more")]),
          ],
        ]),
        para([str("not the list's")]),
      ]);
    }),
  );

  it.effect("10. tracked insertions are kept and deletions dropped", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p>${resolve("a")}<w:ins w:id="1">${resolve("b")}</w:ins><w:del w:id="2"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`,
      );
      expect(blocksToText(back.blocks)).toBe("ab");
    }),
  );

  it.effect("11. inline and block content controls are kept", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:sdt><w:sdtPr/><w:sdtContent><w:p>${resolve("toc")}</w:p></w:sdtContent></w:sdt>` +
          `<w:p>${resolve("name: ")}<w:sdt><w:sdtContent>${resolve("Ada")}</w:sdtContent></w:sdt></w:p>`,
      );
      expect(blocksToText(back.blocks)).toBe("toc\nname: Ada");
    }),
  );

  it.effect(
    "12. simple and complex HYPERLINK fields become links; other fields keep their result",
    () =>
      Effect.gen(function* () {
        const back = yield* read(
          `<w:p><w:fldSimple w:instr=" PAGE ">${resolve("3")}</w:fldSimple>` +
            `<w:fldSimple w:instr='HYPERLINK "https://a.example"'>${resolve("A")}</w:fldSimple>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://b.example" </w:instrText></w:r>` +
            `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${resolve("B")}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
        );
        const content = inlinesOf(back.blocks[0]);
        expect(content.map((inline) => inline._tag)).toEqual(["Str", "Link", "Link"]);
        expect(content[1]).toMatchObject({ target: { url: "https://a.example" } });
        expect(content[2]).toMatchObject({
          target: { url: "https://b.example" },
          content: [{ text: "B" }],
        });
      }),
  );

  it.effect("13. internal hyperlinks become #anchor and round-trip", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p><w:hyperlink w:anchor="intro">${resolve("Intro")}</w:hyperlink></w:p>`,
      );
      expect(inlinesOf(back.blocks[0])[0]).toMatchObject({ target: { url: "#intro" } });
      const again = yield* roundtrip([para([link([str("x")], "#intro")])]);
      expect(inlinesOf(again.blocks[0])[0]).toMatchObject({ target: { url: "#intro" } });
    }),
  );

  it.effect("13a. a link keeps its tip, and the bookmark of another document", () =>
    Effect.gen(function* () {
      const target = { url: 'https://a.example/?a=1&b#"part"', title: Option.some('a "tip"') };
      const back = yield* roundtrip([para([new Link({ content: [str("x")], target })])]);
      expect(inlinesOf(back.blocks[0])[0]).toMatchObject({ target });
      const field = `HYPERLINK "https://a.example" \\l "part" \\o "a \\"tip\\"" \\t "_blank"`;
      const read1 = yield* read(
        `<w:p><w:fldSimple w:instr='${field}'>${resolve("A")}</w:fldSimple></w:p>`,
      );
      expect(inlinesOf(read1.blocks[0])[0]).toMatchObject({
        target: { url: "https://a.example#part", title: Option.some('a "tip"') },
      });
    }),
  );

  it.effect("13b. a heading's bookmark is its id, and round-trips with a link to it", () =>
    Effect.gen(function* () {
      const callback = (name: string, text: string) =>
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:bookmarkStart w:id="0" w:name="${name}"/>${resolve(text)}<w:bookmarkEnd w:id="0"/></w:p>`;
      const back = yield* read(
        [
          callback("intro", "Intro"),
          // Word's hidden bookmarks: a table of contents' one is kept only when a link goes to it
          callback("_Toc123", "Listed"),
          callback("_Toc456", "Unlisted"),
          callback("_GoBack", "Edited"),
          `<w:p><w:hyperlink w:anchor="_Toc123">${resolve("see")}</w:hyperlink></w:p>`,
          // so is one that a field goes to, its instruction in several runs
          callback("_Ref7", "Referred to"),
          `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK </w:instrText></w:r>` +
            `<w:r><w:instrText>\\l "_Ref7"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
            `${resolve("see")}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,
        ].join(""),
      );
      const ids = back.blocks.flatMap((other) =>
        Predicate.isTagged(other, "Header")
          ? [Option.getOrUndefined(Option.flatMap(other.attr, (value) => value.id))]
          : [],
      );
      expect(ids).toEqual(["intro", "_Toc123", undefined, undefined, "_Ref7"]);
      const again = yield* roundtrip([
        new Header({
          level: 2,
          attr: Option.some(Attributes.make({ id: Option.some("sec") })),
          content: [str("Section")],
        }),
        para([link([str("go")], "#sec")]),
      ]);
      const [heading, block] = again.blocks;
      assert(Predicate.isTagged(heading, "Header"));
      expect(heading.attr).toEqual(Option.some(Attributes.make({ id: Option.some("sec") })));
      expect(inlinesOf(block)[0]).toMatchObject({ target: { url: "#sec" } });
    }),
  );

  it.effect("13c. other bookmarked text is a span with the bookmark as its id", () =>
    Effect.gen(function* () {
      const back = yield* read(
        [
          `<w:p>${resolve("See ")}${bm(1, "here", resolve("this"))}${resolve(".")}</w:p>`,
          // an empty bookmark (a place to link to) is an empty span
          `<w:p>${bm(2, "spot", "")}${resolve("Text")}</w:p>`,
          // a bookmark that runs into the next paragraph covers the rest of this one
          `<w:p>${resolve("a ")}<w:bookmarkStart w:id="3" w:name="long"/>${resolve("b")}</w:p>`,
          `<w:p>${resolve("c")}<w:bookmarkEnd w:id="3"/></w:p>`,
          // a heading's first bookmark is its id; another one is a span in it
          `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${bm(4, "h", resolve("Head ") + bm(5, "word", resolve("word")))}</w:p>`,
          // a hidden bookmark no link goes to stays hidden
          `<w:p>${bm(6, "_GoBack", resolve("x"))}</w:p>`,
          // a bookmark on part of a heading is a span in it, not the heading's id
          `<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr>${resolve("Intro ")}${bm(7, "part", resolve("part"))}</w:p>`,
        ].join(""),
      );
      expect(back.blocks).toEqual([
        para([
          str("See "),
          new Span({
            attr: Option.some(Attributes.make({ id: Option.some("here") })),
            content: [str("this")],
          }),
          str("."),
        ]),
        para([
          new Span({
            attr: Option.some(Attributes.make({ id: Option.some("spot") })),
            content: [],
          }),
          str("Text"),
        ]),
        para([
          str("a "),
          new Span({
            attr: Option.some(Attributes.make({ id: Option.some("long") })),
            content: [str("b")],
          }),
        ]),
        para([str("c")]),
        new Header({
          level: 2,
          attr: Option.some(Attributes.make({ id: Option.some("h") })),
          content: [
            str("Head "),
            new Span({
              attr: Option.some(Attributes.make({ id: Option.some("word") })),
              content: [str("word")],
            }),
          ],
        }),
        para([str("x")]),
        new Header({
          level: 3,
          content: [
            str("Intro "),
            new Span({
              attr: Option.some(Attributes.make({ id: Option.some("part") })),
              content: [str("part")],
            }),
          ],
        }),
      ]);
    }),
  );

  it.effect("13d. overlapping bookmarks keep the outer one", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p><w:bookmarkStart w:id="1" w:name="a"/>${resolve("one ")}<w:bookmarkStart w:id="2" w:name="b"/>${resolve("two")}<w:bookmarkEnd w:id="1"/>${resolve(" three")}<w:bookmarkEnd w:id="2"/></w:p>`,
      );
      expect(back.blocks).toEqual([
        para([
          new Span({
            attr: Option.some(Attributes.make({ id: Option.some("a") })),
            content: [str("one "), str("two")],
          }),
          str(" three"),
        ]),
      ]);
    }),
  );

  it.effect("13e. a span's id round-trips as a bookmark a link can go to", () =>
    Effect.gen(function* () {
      const blocks = [
        para([str("Go "), link([str("there")], "#t"), str(".")]),
        para([
          str("It is "),
          new Span({
            attr: Option.some(Attributes.make({ id: Option.some("t") })),
            content: [strong([str("here")])],
          }),
        ]),
      ];
      const back = yield* roundtrip(blocks);
      expect(back.blocks).toEqual(blocks);
    }),
  );

  it.effect("14. a page break splits the paragraph", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p>${resolve("one")}<w:r><w:br w:type="page"/></w:r>${resolve("two")}<w:r><w:br/></w:r>${resolve("three")}</w:p>`,
      );
      expect(back.blocks.map((block) => block._tag)).toEqual(["Para", "Para"]);
      expect(blocksToText(back.blocks)).toBe("one\ntwo\nthree");
    }),
  );
});
