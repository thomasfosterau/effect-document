import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import { strToU8, zipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import { type Block, blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makeDocxReader } from "../../../src/ooxml/docx/index.ts";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const readBody = (body: string, maxDepth: Option.Option<number> = Option.none()) =>
  collectDiagnostics(
    makeDocxReader({ maxDepth }).read(
      bytes(
        zipSync({
          "_rels/.rels": strToU8(
            `<Relationships><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
          ),
          "word/document.xml": strToU8(
            `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
          ),
        }),
      ),
    ),
  );

const resolve = (inner: string) => `<w:r>${inner}</w:r>`;
const thunk = (text: string) => resolve(`<w:t>${text}</w:t>`);
const predicate = (inner: string, props = "") => `<w:p><w:pPr>${props}</w:pPr>${inner}</w:p>`;
const table = (cell: string) => `<w:tbl><w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;
const content = (inner: string) => `<w:txbxContent>${inner}</w:txbxContent>`;
const drawing = (graphic: string) =>
  `<w:drawing><wp:anchor><a:graphic><a:graphicData>${graphic}</a:graphicData></a:graphic></wp:anchor></w:drawing>`;
const shape = (inner: string) => `<wps:wsp><wps:txbx>${content(inner)}</wps:txbx></wps:wsp>`;
const old = (inner: string) =>
  `<w:pict><v:shape><v:textbox>${content(inner)}</v:textbox></v:shape></w:pict>`;
const twoForms = (choice: string, fallback: string) =>
  `<mc:AlternateContent><mc:Choice>${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;
/** A run with a text box, as Word writes it: twice. */
const box = (inner: string) => resolve(twoForms(drawing(shape(inner)), old(inner)));

const LEFT_OUT = "pictures and drawings are not read: 1 left out";
const outline = (blocks: ReadonlyArray<Block>) =>
  blocks.map((block) => `${block._tag}: ${blocksToText([block])}`);

describe("reading DOCX text boxes", () => {
  it.effect.each<{
    readonly name: string;
    readonly body: string;
    readonly expected: ReadonlyArray<string>;
    readonly left?: ReadonlyArray<string>;
  }>([
    {
      name: "after the paragraph it is anchored to, once",
      body:
        predicate(thunk("a") + box(predicate(thunk("box"))) + thunk("b")) + predicate(thunk("c")),
      expected: ["Para: ab", "Para: box", "Para: c"],
    },
    {
      name: "a paragraph that holds nothing else",
      body: predicate(box(predicate(thunk("box")))) + predicate(thunk("c")),
      expected: ["Para: box", "Para: c"],
    },
    {
      name: "one of an older version of Word",
      body: predicate(resolve(old(predicate(thunk("one")) + predicate(thunk("two"))))),
      expected: ["Para: one", "Para: two"],
    },
    {
      name: "each shape of a group",
      body: predicate(
        resolve(
          drawing(
            `<wpg:wgp>${shape(predicate(thunk("one")))}${shape(predicate(thunk("two")))}</wpg:wgp>`,
          ),
        ),
      ),
      expected: ["Para: one", "Para: two"],
    },
    {
      name: "a table in one, without the paragraph Word needs after it",
      body: predicate(thunk("a") + box(table(predicate(thunk("cell"))) + predicate(""))),
      expected: ["Para: a", "Table: cell"],
    },
    {
      name: "a list item's, as part of the item",
      body:
        predicate(
          thunk("one") + box(predicate(thunk("box"))),
          `<w:numPr><w:numId w:val="1"/></w:numPr>`,
        ) + predicate(thunk("two"), `<w:numPr><w:numId w:val="1"/></w:numPr>`),
      expected: ["BulletList: one\nbox\ntwo"],
    },
    {
      name: "a table cell's, in the cell",
      body: table(predicate(thunk("a") + box(predicate(thunk("box"))))) + predicate(thunk("c")),
      expected: ["Table: a\nbox", "Para: c"],
    },
    {
      name: "one before its paragraph's caption",
      body:
        predicate(box(predicate(thunk("box"))), "") +
        predicate(thunk("c"), `<w:pStyle w:val="Caption"/>`),
      expected: ["Para: box", "Para: c"],
    },
    {
      name: "one in deleted text, which is dropped with it",
      body: predicate(thunk("a") + `<w:del>${box(predicate(thunk("box")))}</w:del>`),
      expected: ["Para: a"],
    },
    {
      name: "one with no text, reported as the shape it is",
      body: predicate(thunk("a") + box(predicate(""))),
      expected: ["Para: a"],
      left: [LEFT_OUT],
    },
    {
      name: "a drawing in one, reported",
      body: predicate(box(predicate(thunk("box") + resolve(drawing("<c:chart/>"))))),
      expected: ["Para: box"],
      left: [LEFT_OUT],
    },
  ])("$name", ({ body, expected, left = [] }) =>
    Effect.gen(function* () {
      const [doc, diagnostics] = yield* readBody(body);
      expect(outline(doc.blocks)).toEqual(expected);
      expect(diagnostics.map((diagnostic) => diagnostic.detail)).toEqual(left);
    }),
  );

  const nested = (depth: number): string =>
    depth === 0 ? predicate(thunk("in")) : predicate(resolve(old(nested(depth - 1))));
  it.effect("boxes in boxes count towards maxDepth", () =>
    Effect.gen(function* () {
      const [doc] = yield* readBody(nested(4), Option.some(4));
      expect(outline(doc.blocks)).toEqual(["Para: in"]);
      const error = yield* Effect.flip(readBody(nested(5), Option.some(4)));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
    }),
  );
});
