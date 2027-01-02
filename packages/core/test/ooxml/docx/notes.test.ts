import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  bulletList,
  document,
  link,
  Image,
  Note,
  para,
  Space,
  str,
  table,
} from "@thomasfosterau/effect-document/Document";
import { type FeaturesOf, narrow, trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { Docx, makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";

const write = (blocks: ReadonlyArray<Block>) =>
  makeDocxWriter().write(trustAs<FeaturesOf<typeof Docx>>(document(blocks)));
const note = (...content: ReadonlyArray<Block>) => new Note({ content });

const writer = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = (inner: string) =>
  strToU8(`<Relationships xmlns="${PKG}">${inner}</Relationships>`);
/** Read a document of `body`, with `footnotes` and `endnotes` parts. */
const readWith = (body: string, footnotes: string, endnotes = "") =>
  collectDiagnostics(
    makeDocxReader().read(
      bytes(
        zipSync({
          "_rels/.rels": relationships(
            `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`,
          ),
          "word/_rels/document.xml.rels": relationships(
            `<Relationship Id="rId1" Type="${REL}/footnotes" Target="footnotes.xml"/>` +
              `<Relationship Id="rId2" Type="${REL}/endnotes" Target="endnotes.xml"/>`,
          ),
          "word/footnotes.xml": strToU8(`<w:footnotes ${writer}>${footnotes}</w:footnotes>`),
          "word/endnotes.xml": strToU8(`<w:endnotes ${writer}>${endnotes}</w:endnotes>`),
          "word/document.xml": strToU8(
            `<w:document ${writer}><w:body>${body}</w:body></w:document>`,
          ),
        }),
      ),
    ),
  );
const predicate = (inner: string, style = "") =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${inner}</w:p>`;
const resolve = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const footnote = (id: number, inner: string, attrs = "") =>
  `<w:footnote ${attrs} w:id="${id}">${inner}</w:footnote>`;
const MARK = "<w:r><w:footnoteRef/></w:r>";
const refTo = (id: number, attrs = "", rest = "") =>
  `<w:r><w:footnoteReference ${attrs} w:id="${id}"/>${rest}</w:r>`;

describe("DOCX notes", () => {
  it.effect("notes round-trip, with the links and blocks in them", () =>
    Effect.gen(function* () {
      const blocks = [
        para([
          str("one"),
          note(para([str(" a "), link([str("in")], "https://note.example/")]), para([str("b")])),
          link([str("out")], "https://text.example/"),
        ]),
        table({ rows: [[[para([str("cell"), note(bulletList([[para([str("item")])]]))])]]] }),
        para([str("two"), note(table({ rows: [[[para([str("t")])]]] })), note()]),
      ];
      const out = yield* write(blocks);
      const read = yield* makeDocxReader().read(out);
      const [first, second, third] = read.blocks;
      expect(first).toEqual(blocks[0]);
      expect(second).toMatchObject({
        body: [
          { cells: [{ content: [{ content: [{}, { content: [{ _tag: "BulletList" }] }] }] }] },
        ],
      });
      expect(third).toMatchObject({
        content: [{}, { content: [{ _tag: "Table" }] }, { _tag: "Note" }],
      });
    }),
  );

  it.effect("a note that starts with a picture keeps it", () =>
    Effect.gen(function* () {
      const picture = new Image({ alt: [str("x")], target: { url: "https://image.example/" } });
      const blocks = [para([note(para([picture]), para([str("b")]))])];
      const read = yield* makeDocxReader().read(yield* write(blocks));
      expect(read.blocks).toMatchObject([
        { content: [{ content: [{ content: [{ _tag: "Image" }] }, { content: [str("b")] }] }] },
      ]);
    }),
  );

  it.effect("a document without notes has no part for them", () =>
    Effect.gen(function* () {
      const out = yield* write([para([str("a")])]);
      assert(Predicate.isTagged(out, "Bytes"));
      expect(Object.keys(unzipSync(out.bytes)).filter((path) => path.includes("note"))).toEqual([]);
    }),
  );

  it.effect("reads footnotes and endnotes, without their numbers or separators", () =>
    Effect.gen(function* () {
      const [doc, notes] = yield* readWith(
        predicate(resolve("a") + refTo(1) + `<w:r><w:endnoteReference w:id="1"/></w:r>`),
        footnote(0, predicate("<w:r><w:separator/></w:r>"), `w:type="separator"`) +
          footnote(
            1,
            predicate(`${MARK}<w:r><w:t xml:space="preserve"> </w:t></w:r>${resolve("foot")}`),
          ),
        `<w:endnote w:id="1">${predicate(`<w:r><w:endnoteRef/><w:tab/></w:r>${resolve("end")}`)}</w:endnote>`,
      );
      expect(doc.blocks).toEqual([
        para([str("a"), note(para([str("foot")])), note(para([str("end")]))]),
      ]);
      expect(notes.map((data) => data.code)).toEqual(["docx.endnotes"]);
    }),
  );

  it.effect("leaves out a reference's own mark, and reports a note that is not there", () =>
    Effect.gen(function* () {
      const [doc, notes] = yield* readWith(
        predicate(
          refTo(1, `w:customMarkFollows="1"`, "<w:t>*</w:t>") + resolve("b") + refTo(1) + refTo(9),
        ) + predicate(resolve("code") + refTo(2), "Code"),
        footnote(1, predicate(resolve("x") + refTo(2))) + footnote(2, predicate(resolve("y"))),
      );
      expect(doc.blocks[0]).toEqual(para([note(para([str("x")])), str("b")]));
      expect(blocksToText(doc.blocks.slice(1))).toBe("code");
      // a second reference to a note, one to none, one in a note and one in code
      expect(notes.map((data) => data.detail)).toEqual(["footnotes are not read: 4 left out"]);
    }),
  );

  it.effect("reports the content a note leaves out", () =>
    Effect.gen(function* () {
      const [, notes] = yield* readWith(
        predicate(refTo(1)),
        footnote(1, predicate("<w:r><w:drawing/></w:r>")) +
          footnote(2, predicate("<w:r><w:object/></w:r>")),
      );
      expect(notes.map((data) => data.detail)).toEqual([
        "pictures and drawings are not read: 1 left out",
      ]);
    }),
  );

  it.effect("a note in a note is reported and put in brackets", () =>
    Effect.sync(() => {
      const nested = para([note(para([str("outer"), note(para([str("inner")]))]))]);
      const { document: out, loss } = narrow(document([nested]), Docx);
      expect(out.blocks).toEqual([
        para([note(para([str("outer"), new Space({}), str("["), str("inner"), str("]")]))]),
      ]);
      expect(loss.entries.map((entry) => [entry.feature, entry.detail])).toEqual([
        [
          "inline.note",
          "note converted to text in brackets: a note in Word has no notes of its own",
        ],
      ]);
    }),
  );
});
