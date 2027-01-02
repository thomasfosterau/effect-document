/** SmartArt read as lists of its text. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, expect } from "vite-plus/test";
import {
  bulletList,
  document,
  link,
  para,
  plain,
  ShapeGeometry,
  slide,
  slideShow,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makePptxReader, makePptxWriter } from "../../../src/ooxml/pptx/index.ts";

const SLIDE = "ppt/slides/slide1.xml";
const RELS = "ppt/slides/_rels/slide1.xml.rels";
const DATA = "ppt/diagrams/data1.xml";
const NS_DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
const NS_DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const FRAME =
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="9" name="D"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
  `<p:xfrm><a:off x="127000" y="254000"/><a:ext cx="1270000" cy="2540000"/></p:xfrm>` +
  `<a:graphic><a:graphicData uri="${NS_DGM}"><dgm:relIds xmlns:dgm="${NS_DGM}" r:dm="rIdData"/></a:graphicData></a:graphic></p:graphicFrame>`;

const run = (text: string, properties = "") => `<a:r><a:rPr${properties}<a:t>${text}</a:t></a:r>`;
const predicate = (text: string) => `<a:p>${run(text, "/>")}</a:p>`;
const point = (id: string, text = "<a:p/>", type = "node") =>
  `<dgm:pt modelId="${id}" type="${type}"><dgm:t><a:bodyPr/>${text}</dgm:t></dgm:pt>`;
const under = (parent: string, child: string, order = 0, type = "parOf") =>
  `<dgm:cxn type="${type}" srcId="${parent}" destId="${child}" srcOrd="${order}"/>`;
const model = (points: string, connections: string) =>
  `<dgm:dataModel xmlns:dgm="${NS_DGM}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${NS_DOC}">` +
  `<dgm:ptLst>${point("doc", "<a:p/>", "doc")}${points}</dgm:ptLst><dgm:cxnLst>${connections}</dgm:cxnLst></dgm:dataModel>`;

/** The shapes of a slide holding a diagram with this data, and what is reported. */
const read = (data?: string, rels = "") =>
  Effect.gen(function* () {
    const written = yield* makePptxWriter().write(trustAs(document([slideShow([slide([])])])));
    assert(Predicate.isTagged(written, "Bytes"));
    const files = unzipSync(written.bytes);
    const edit = (path: string, before: string, added: string) => {
      files[path] = strToU8(
        strFromU8(files[path] ?? new Uint8Array()).replace(before, `${added}${before}`),
      );
    };
    edit(SLIDE, "</p:spTree>", FRAME);
    edit(
      RELS,
      "</Relationships>",
      `<Relationship Id="rIdData" Type="${NS_DOC}/diagramData" Target="../diagrams/data1.xml"/>`,
    );
    if (data !== undefined) files[DATA] = strToU8(data);
    files["ppt/diagrams/_rels/data1.xml.rels"] = strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
    );
    const [doc, diagnostics] = yield* collectDiagnostics(
      makePptxReader().read(bytes(zipSync(files))),
    );

    const [show] = doc.blocks;
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    const [shape, ...rest] = show.slides[0]?.shapes ?? [];
    expect(rest).toEqual([]);
    return {
      shape: Option.fromUndefinedOr(shape),
      content: shape !== undefined && Predicate.isTagged(shape, "TextBox") ? shape.content : [],
      reported: diagnostics.map(({ code, detail }) => `${code}: ${detail}`),
    };
  });

const READ = "pptx.diagramText: 1 diagram(s) read as a list of their text";
const LEFT_OUT = "pptx.contentSkipped: diagrams and embedded objects are not read: 1 left out";
const item = (text: string) => plain([str(text)]);

describe("PPTX diagrams", () => {
  it.effect("reads points in order, nested under one another, at the diagram's place", () =>
    Effect.gen(function* () {
      const { shape, content, reported } = yield* read(
        model(
          point("b", predicate("B") + predicate("more")) +
            point("a", predicate("A")) +
            point("a1", predicate("A1"), "asst"),
          // the last draws the diagram
          under("doc", "b", 1) +
            under("doc", "a") +
            under("a", "a1") +
            under("b", "a1", 0, "presOf"),
        ),
      );
      expect(content).toEqual([
        bulletList([
          [item("A"), bulletList([[item("A1")]])],
          [item("B"), para([str("more")])],
        ]),
      ]);
      expect(Option.flatMap(shape, ({ geometry }) => geometry)).toEqual(
        Option.some(new ShapeGeometry({ x: 10, y: 20, width: 100, height: 200 })),
      );
      expect(reported).toEqual([READ]);
    }),
  );

  it.effect("keeps marks and links, and reports what a list can't hold", () =>
    Effect.gen(function* () {
      const linked = `><a:hlinkClick r:id="rIdLink"/></a:rPr>`;
      const { content, reported } = yield* read(
        model(
          point("a", `<a:p>${run("bold", ` b="1"/>`)}${run("link", linked)}</a:p>`) +
            point("arrow", predicate("then"), "sibTrans"),
          under("doc", "a"),
        ),
        `<Relationship Id="rIdLink" Type="${NS_DOC}/hyperlink" Target="https://example.com" TargetMode="External"/>` +
          `<Relationship Id="rIdImage" Type="${NS_DOC}/image" Target="../media/image1.png"/>`,
      );
      expect(content).toEqual([
        bulletList([[plain([strong([str("bold")]), link([str("link")], "https://example.com")])]]),
      ]);
      expect(reported).toHaveLength(3);
      expect(reported).toContain(READ);
      expect(reported.join()).toMatch(/diagrams' pictures.*text on diagrams' arrows/);
    }),
  );

  it.effect("puts what is under a point without text in its place, and stops at a cycle", () =>
    Effect.gen(function* () {
      const { content } = yield* read(
        model(
          point("empty") + point("a", predicate("A")) + point("b", predicate("B")),
          under("doc", "empty") + under("empty", "a") + under("a", "b") + under("b", "a"),
        ),
      );
      expect(content).toEqual([bulletList([[item("A"), bulletList([[item("B")]])]])]);
    }),
  );

  it.effect.each([
    ["without text", model(point("a", predicate(" ")), under("doc", "a"))],
    ["malformed", "<dgm:dataModel"],
    ["missing", undefined],
  ] as const)("leaves out a diagram whose data is %s", ([, data]) =>
    Effect.gen(function* () {
      const { shape, reported } = yield* read(data);
      expect(Option.isNone(shape)).toBe(true);
      expect(reported).toEqual([LEFT_OUT]);
    }),
  );
});
