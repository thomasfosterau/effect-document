import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  type Block,
  BlockQuote,
  Code,
  CodeBlock,
  blocksToText,
  bulletList,
  document,
  emph,
  HorizontalRule,
  Link,
  OrderedList,
  para,
  plainText,
  str,
  Strikeout,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import {
  type DocxFeature,
  makeDocxReader,
  makeDocxWriter,
} from "@thomasfosterau/effect-document/Docx";

const WORDPROCESSING = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A package around a body, a styles part and a numbering part. */
const docx = (body: string, styles: string, numbering = "") =>
  bytes(
    zipSync({
      "_rels/.rels": strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(
        `<w:document ${WORDPROCESSING}><w:body>${body}</w:body></w:document>`,
      ),
      "word/_rels/document.xml.rels": strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>` +
          `<Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`,
      ),
      "word/styles.xml": strToU8(`<w:styles ${WORDPROCESSING}>${styles}</w:styles>`),
      "word/numbering.xml": strToU8(`<w:numbering ${WORDPROCESSING}>${numbering}</w:numbering>`),
    }),
  );
const read = (...parts: Parameters<typeof docx>) => makeDocxReader().read(docx(...parts));

const style = (id: string, name: string, pPr = "", basedOn = "") =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>` +
  (basedOn === "" ? "" : `<w:basedOn w:val="${basedOn}"/>`) +
  `<w:pPr>${pPr}</w:pPr></w:style>`;
const outline = (level: number) => `<w:outlineLvl w:val="${level}"/>`;
const numPr = (numId: number, ilvl?: number) =>
  `<w:numPr>${ilvl === undefined ? "" : `<w:ilvl w:val="${ilvl}"/>`}<w:numId w:val="${numId}"/></w:numPr>`;
/** A paragraph in a style (none for ""), with any other properties. */
const paragraph = (text: string, styleId = "", pPr = "") =>
  `<w:p><w:pPr>${styleId === "" ? "" : `<w:pStyle w:val="${styleId}"/>`}${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

const lvl = (ilvl: number, fmt: string, text: string, inner = "") =>
  `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${inner}<w:lvlText w:val="${text}"/></w:lvl>`;
const abstract = (id: number, inner: string) =>
  `<w:abstractNum w:abstractNumId="${id}">${inner}</w:abstractNum>`;
const num = (id: number, abstractId: number, inner = "") =>
  `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${inner}</w:num>`;

/** Each block's kind and text, a heading's with its level. */
const outlineOf = (blocks: ReadonlyArray<Block>) =>
  blocks.map((block) =>
    Predicate.isTagged(block, "Header")
      ? `h${block.level} ${blocksToText([block])}`
      : Predicate.isTagged(block, "Para")
        ? blocksToText([block])
        : block._tag,
  );
/** Where each ordered list at the top starts. */
const startsOf = (blocks: ReadonlyArray<Block>) =>
  blocks.flatMap((block) =>
    Predicate.isTagged(block, "OrderedList") ? [Option.getOrElse(block.start, () => 1)] : [],
  );

/** A run with properties of its own, in a character style (none for ""). */
const run = (text: string, styleId = "", rPr = "") =>
  `<w:r><w:rPr>${styleId === "" ? "" : `<w:rStyle w:val="${styleId}"/>`}${rPr}</w:rPr><w:t>${text}</w:t></w:r>`;
const textStyle = (type: string, id: string, name: string, rPr: string, basedOn = "") =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>` +
  `${basedOn === "" ? "" : `<w:basedOn w:val="${basedOn}"/>`}<w:rPr>${rPr}</w:rPr></w:style>`;

/** A part of a field, in a run of hidden text. */
const hiddenField = (type: string) =>
  `<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="${type}"/></w:r>`;

describe("DOCX character styles", () => {
  it.effect("mark the text in them, under what a run says itself", () =>
    Effect.gen(function* () {
      const back = yield* read(
        `<w:p>${run("a", "Strong")}${run("b", "Both")}${run("c", "Both", '<w:b w:val="0"/>')}` +
          `${run("d", "Loop")}${run("e", "Link")}${run("f", "", "<w:dstrike/><w:strike w:val='0'/>")}</w:p>`,
        textStyle("character", "Strong", "Strong", "<w:b/>") +
          textStyle("character", "Both", "Both", "<w:i/>", "Strong") +
          textStyle("character", "Loop", "Loop", "<w:i/>", "Loop") +
          // the line under a link is not the author's
          textStyle("character", "Link", "Hyperlink", '<w:u w:val="single"/>'),
      );
      expect(back.blocks).toEqual([
        para([
          strong([str("a")]),
          strong([emph([str("b")])]),
          emph([str("c")]),
          emph([str("d")]),
          str("e"),
          new Strikeout({ content: [str("f")] }),
        ]),
      ]);
    }),
  );

  it.effect("leave out hidden text, and say so", () =>
    Effect.gen(function* () {
      const link = `<w:r><w:rPr><w:vanish/></w:rPr><w:instrText>HYPERLINK "https://a.test"</w:instrText></w:r>`;
      const [back, notes] = yield* collectDiagnostics(
        read(
          paragraph("form", "Form") +
            `<w:p>${run("a")}${run("hidden", "", "<w:vanish/>")}${run("shown", "", '<w:vanish w:val="0"/>')}</w:p>` +
            // a field whose marks alone are hidden is still a link
            `<w:p>${hiddenField("begin")}${link}${hiddenField("separate")}${run("link")}${hiddenField("end")}</w:p>`,
          textStyle("paragraph", "Form", "HTML Top of Form", "<w:vanish/>"),
        ),
      );
      expect(back.blocks).toEqual([
        para([]),
        para([str("a"), str("shown")]),
        para([
          new Link({
            content: [str("link")],
            target: { url: "https://a.test", title: Option.none() },
          }),
        ]),
      ]);
      expect(notes.map(({ code, detail }) => [code, detail])).toEqual([
        ["docx.contentSkipped", "pieces of hidden text are not read: 2 left out"],
      ]);
    }),
  );
});

describe("DOCX headings", () => {
  it.effect("are found by name or outline level, whatever the language of the style's id", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("named", "berschrift1") +
          paragraph("outlined", "Titre2") +
          paragraph("based on one", "Kapitel") +
          paragraph("undefined", "Heading3") +
          paragraph("body", "Standard"),
        style("berschrift1", "heading 1") +
          style("Titre2", "Mon titre", outline(1)) +
          style("Kapitel", "Kapitel", "", "berschrift1") +
          style("Standard", "Normal"),
      );
      expect(outlineOf(back.blocks)).toEqual([
        "h1 named",
        "h2 outlined",
        "h1 based on one",
        "h3 undefined",
        "body",
      ]);
    }),
  );

  it.effect("a paragraph's own outline level wins, and body text is none", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("own", "", outline(2)) +
          paragraph("not one", "Heading1", outline(9)) +
          paragraph("Contents", "TOCHeading"),
        style("Heading1", "heading 1", outline(0)) +
          style("TOCHeading", "TOC Heading", outline(9), "Heading1"),
      );
      expect(outlineOf(back.blocks)).toEqual(["h3 own", "not one", "Contents"]);
    }),
  );

  it.effect("below level 6 are read as level 6, and reported once", () =>
    Effect.gen(function* () {
      const [back, diagnostics] = yield* collectDiagnostics(
        read(
          paragraph("seven", "Heading7") + paragraph("nine", "Heading9"),
          style("Heading7", "heading 7"),
        ),
      );
      expect(outlineOf(back.blocks)).toEqual(["h6 seven", "h6 nine"]);
      expect(diagnostics).toMatchObject([{ code: "docx.headingLevel", severity: "converted" }]);
    }),
  );

  it.effect("styles based on each other do not hang the reader", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("x", "A"),
        style("A", "A", "", "B") + style("B", "B", "", "A"),
      );
      expect(outlineOf(back.blocks)).toEqual(["x"]);
    }),
  );

  it.effect(
    "numbered by their style are headings, not list items, and restart the lists under them",
    () =>
      Effect.gen(function* () {
        const back = yield* read(
          paragraph("One", "H") +
            paragraph("a", "", numPr(1, 1)) +
            paragraph("b", "", numPr(1, 1)) +
            paragraph("Two", "H") +
            paragraph("c", "", numPr(1, 1)),
          style("H", "heading 1", numPr(1)),
          abstract(0, lvl(0, "decimal", "%1.") + lvl(1, "decimal", "%2.")) + num(1, 0),
        );
        expect(outlineOf(back.blocks)).toEqual(["h1 One", "OrderedList", "h1 Two", "OrderedList"]);
        expect(startsOf(back.blocks)).toEqual([1, 1]);
      }),
  );
});

describe("DOCX lists", () => {
  it.effect("a style puts its paragraphs in a list, unless they opt out", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("a", "ListBullet") +
          paragraph("a1", "ListBullet2") +
          paragraph("b", "ListBullet") +
          paragraph("no", "ListBullet", numPr(0)),
        style("ListBullet", "List Bullet", numPr(1)) +
          style("ListBullet2", "List Bullet 2", numPr(2)),
        abstract(0, lvl(0, "bullet", "•")) +
          abstract(1, lvl(0, "bullet", "•")) +
          num(1, 0) +
          num(2, 1),
      );
      expect(back.blocks).toEqual([
        bulletList([[plainText("a"), bulletList([[plainText("a1")]])], [plainText("b")]]),
        para([str("no")]),
      ]);
    }),
  );

  it.effect("a style has the level of its list that names it", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("a", "L1") + paragraph("b", "L2"),
        style("L1", "L1", numPr(1)) + style("L2", "L2", numPr(1)),
        abstract(
          0,
          lvl(0, "decimal", "%1.", `<w:pStyle w:val="L1"/>`) +
            lvl(1, "bullet", "•", `<w:pStyle w:val="L2"/>`),
        ) + num(1, 0),
      );
      expect(back.blocks).toMatchObject([
        { _tag: "OrderedList", items: [[{ _tag: "Plain" }, { _tag: "BulletList" }]] },
      ]);
    }),
  );

  it.effect("an interrupted list goes on counting, and a restarted one does not", () =>
    Effect.gen(function* () {
      const restart = `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>`;
      const back = yield* read(
        [1, 1, 1, 2, 3, 3].map((id) => paragraph("x", "", numPr(id, 0))).join(paragraph("between")),
        "",
        abstract(0, lvl(0, "decimal", "%1.")) + num(1, 0) + num(2, 0) + num(3, 0, restart),
      );
      // 2 has the definition of 1, and no start of its own
      expect(startsOf(back.blocks)).toEqual([1, 2, 3, 4, 1, 2]);
    }),
  );

  it.effect("a list may take its levels from a list style, or change one", () =>
    Effect.gen(function* () {
      const back = yield* read(
        paragraph("a", "", numPr(1, 0)) + paragraph("b", "", numPr(2, 0)),
        "",
        abstract(0, `<w:numStyleLink w:val="S"/>`) +
          abstract(1, `<w:styleLink w:val="S"/>${lvl(0, "upperLetter", "(%1)")}`) +
          num(1, 0) +
          num(2, 1, `<w:lvlOverride w:ilvl="0">${lvl(0, "bullet", "•")}</w:lvlOverride>`),
      );
      expect(back.blocks).toMatchObject([
        {
          _tag: "OrderedList",
          numberStyle: Option.some("upper-alpha"),
          numberDelim: Option.some("two-parens"),
        },
        { _tag: "BulletList" },
      ]);
    }),
  );

  it.effect("the writer keeps each list's numbers, at any level", () =>
    Effect.gen(function* () {
      const inner = new OrderedList({
        start: Option.some(3),
        numberStyle: Option.some("lower-alpha"),
        numberDelim: Option.some("one-paren"),
        items: [[plainText("c")], [plainText("d")]],
      });
      const blocks = [
        bulletList([
          [plainText("a"), inner],
          [plainText("b"), inner],
        ]),
        new OrderedList({ numberStyle: Option.some("upper-roman"), items: [[plainText("I")]] }),
      ];
      const out = yield* makeDocxWriter().write(trustAs<DocxFeature>(document(blocks)));
      assert(Predicate.isTagged(out, "Bytes"));
      expect((yield* makeDocxReader().read(out)).blocks).toEqual(blocks);
      // Word restarts only the level a start is given for
      expect(strFromU8(unzipSync(out.bytes)["word/numbering.xml"]!)).toContain(
        `<w:lvlOverride w:ilvl="1"><w:startOverride w:val="3"/>`,
      );
    }),
  );
});

const code = (text: string) => new CodeBlock({ text });
const quote = (...content: ReadonlyArray<Block>) => new BlockQuote({ content });
const words = (text: string) => para([str(text)]);

/** A run in the character style `id`. */
const coded = (text: string, id: string) =>
  `<w:r><w:rPr><w:rStyle w:val="${id}"/></w:rPr><w:t>${text}</w:t></w:r>`;
/** The lines at these sides of a paragraph. */
const border = (...sides: ReadonlyArray<string>) =>
  `<w:pBdr>${sides.map((side) => `<w:${side} w:val="single"/>`).join("")}</w:pBdr>`;
const empty = (pPr: string) => `<w:p><w:pPr>${pPr}</w:pPr></w:p>`;

describe("quotes, rules and code", () => {
  it.effect("a quote and code are found by their style's name, whatever its id", () =>
    Effect.gen(function* () {
      const styles =
        style("Zitat", "Quote") +
        style("Mine", "My own", "", "Zitat") +
        style("HTML", "HTML Preformatted") +
        `<w:style w:type="character" w:styleId="VC"><w:name w:val="Verbatim Char"/></w:style>` +
        `<w:style w:type="character" w:styleId="Kw"><w:name w:val="KeywordTok"/><w:basedOn w:val="VC"/><w:rPr><w:b/></w:rPr></w:style>`;
      const { blocks } = yield* read(
        paragraph("one", "Zitat") +
          paragraph("two", "Mine") +
          paragraph("between") +
          paragraph("if x:", "HTML") +
          paragraph("", "HTML") +
          paragraph("  y", "HTML") +
          // Word splits a run where it was edited
          `<w:p>${coded("re", "VC")}${coded("turn", "Kw")}</w:p>`,
        styles,
      );
      expect(blocks).toEqual([
        quote(words("one"), words("two")),
        words("between"),
        code("if x:\n\n  y"),
        para([new Code({ text: "return" })]),
      ]);
    }),
  );

  it.effect("a line across the page is a rule, and a box or a line under text is not", () =>
    Effect.gen(function* () {
      const shape = `<w:p><w:r><w:pict><v:rect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" o:hr="t"/></w:pict></w:r></w:p>`;
      const body = [
        empty(border("bottom")),
        shape,
        empty(border("top", "left", "bottom", "right")),
        empty(`<w:pBdr><w:bottom w:val="none"/></w:pBdr>`),
        paragraph("a", "", border("bottom")),
      ];
      const [{ blocks }, diagnostics] = yield* collectDiagnostics(read(body.join(""), ""));
      expect(blocks).toEqual([
        new HorizontalRule({}),
        new HorizontalRule({}),
        para([]),
        para([]),
        words("a"),
      ]);
      expect(diagnostics).toEqual([]);
    }),
  );

  it.effect.each<readonly [string, ReadonlyArray<Block>]>([
    ["quotes one after another", [quote(words("a"), words("b")), quote(words("c"))]],
    ["a quote in a quote", [quote(words("a"), quote(words("b")), words("c"))]],
    ["a quote of other blocks", [quote(bulletList([[plainText("a")]]), code("b"))]],
    ["code blocks one after another", [code("a"), code("b"), code("c\nd"), code("e")]],
    [
      "quotes and code in a list",
      [
        bulletList([
          [plainText("a"), quote(words("b")), quote(code("c")), code("d"), code("e")],
          [plainText("f"), new HorizontalRule({})],
        ]),
      ],
    ],
  ])("the writer keeps %s", ([, blocks]) =>
    Effect.gen(function* () {
      const out = yield* makeDocxWriter().write(trustAs<DocxFeature>(document(blocks)));
      expect((yield* makeDocxReader().read(out)).blocks).toEqual(blocks);
    }),
  );
});
