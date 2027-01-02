import * as Effect from "effect/Effect";
import { it } from "@effect/vitest";
import { strToU8, zipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import {
  bulletList,
  link,
  para,
  plain,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makeDocxReader } from "../../../src/ooxml/docx/index.ts";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const relationships = (inner: string) => strToU8(`<Relationships>${inner}</Relationships>`);

/** What is read of a document of `body`, `rIdD` naming a diagram's `data`. */
const read = (body: string, data: string, rels = "") =>
  Effect.map(
    collectDiagnostics(
      makeDocxReader().read(
        bytes(
          zipSync({
            "_rels/.rels": relationships(
              `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`,
            ),
            "word/_rels/document.xml.rels": relationships(
              `<Relationship Id="rIdD" Type="${REL}/diagramData" Target="diagrams/data1.xml"/>`,
            ),
            "word/document.xml": strToU8(
              `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
            ),
            "word/diagrams/data1.xml": strToU8(data),
            "word/diagrams/_rels/data1.xml.rels": relationships(rels),
          }),
        ),
      ),
    ),
    ([doc, diagnostics]) => ({
      blocks: doc.blocks,
      reported: diagnostics.map(({ code, detail }) => `${code}: ${detail}`),
    }),
  );

const point = (id: string, runs = "") =>
  `<dgm:pt modelId="${id}"><dgm:t><a:p>${runs}</a:p></dgm:t></dgm:pt>`;
const under = (parent: string, child: string) => `<dgm:cxn srcId="${parent}" destId="${child}"/>`;
const model = (points: string) =>
  `<dgm:dataModel><dgm:ptLst><dgm:pt modelId="doc" type="doc"/>${points}</dgm:ptLst>` +
  `<dgm:cxnLst>${under("doc", "a")}${under("a", "b")}</dgm:cxnLst></dgm:dataModel>`;
const run = (text: string, props = "") => `<a:r><a:rPr${props}<a:t>${text}</a:t></a:r>`;
const text = (inner: string) => `<w:r><w:t>${inner}</w:t></w:r>`;
const DIAGRAM = `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><dgm:relIds r:dm="rIdD"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

describe("reading DOCX diagrams", () => {
  it.effect("lists a diagram's text after the paragraph it is in", () =>
    Effect.gen(function* () {
      const linked = ` b="1"><a:hlinkClick r:id="rIdL"/></a:rPr>`;
      const { blocks, reported } = yield* read(
        `<w:p>${text("x")}${DIAGRAM}</w:p><w:p>${text("y")}</w:p>`,
        model(point("a", run("one", "/>")) + point("b", run("two", linked))),
        `<Relationship Id="rIdL" Type="${REL}/hyperlink" Target="https://x.test/" TargetMode="External"/>` +
          `<Relationship Id="rIdI" Type="${REL}/image" Target="../media/a.png"/>`,
      );
      expect(blocks).toEqual([
        para([str("x")]),
        bulletList([
          [
            plain([str("one")]),
            bulletList([[plain([link([strong([str("two")])], "https://x.test/")])]]),
          ],
        ]),
        para([str("y")]),
      ]);
      expect(reported).toEqual([
        "docx.contentSkipped: diagrams' pictures are not read: 1 left out",
        "docx.diagramText: 1 diagram(s) read as a list of their text",
      ]);
    }),
  );

  it.effect("goes before its caption", () =>
    Effect.gen(function* () {
      const { blocks } = yield* read(
        `<w:p>${DIAGRAM}</w:p><w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr>${text("c")}</w:p>`,
        model(point("a", run("one", "/>"))),
      );
      expect(blocks).toEqual([bulletList([[plain([str("one")])]]), para([str("c")])]);
    }),
  );

  it.effect.each([
    { name: "no text", data: model(point("a")) },
    { name: "data that is not XML", data: "<" },
  ])("reports a diagram with $name", ({ data }) =>
    Effect.gen(function* () {
      const { reported } = yield* read(`<w:p>${DIAGRAM}</w:p>`, data);
      expect(reported).toEqual([
        "docx.contentSkipped: pictures and drawings are not read: 1 left out",
      ]);
    }),
  );
});
