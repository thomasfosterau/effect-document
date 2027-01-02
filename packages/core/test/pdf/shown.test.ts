import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { makePdfReader, type PdfReaderOptions } from "../../src/pdf/index.ts";
import {
  latin1ToBytes,
  pdfArray,
  type PdfBuilder,
  pdfDict,
  pdfName,
  type PdfObject,
  pdfRef,
  type PdfRef,
  pdfStream,
} from "../../src/pdf/cos/index.ts";
import { buildPages } from "./onePage.ts";

const Font = pdfDict({
  F1: pdfDict({
    Type: pdfName("Font"),
    Subtype: pdfName("Type1"),
    BaseFont: pdfName("Helvetica"),
  }),
});

const show = (text: string, left: number, up: number): string =>
  `BT /F1 10 Tf ${left} ${up} Td (${text}) Tj ET\n`;

type Parts = Parameters<typeof buildPages>[1];

const read = (content: string, parts: Parts, options: PdfReaderOptions = {}) =>
  Effect.map(
    collectDiagnostics(makePdfReader(options).read(bytes(buildPages([content], parts)))),
    ([{ blocks }, diagnostics]) => [blocksToText(blocks), diagnostics.map(({ code }) => code)],
  );

/** An annotation that shows `text` with its left end at (`left`, `up`). */
const annotation = (
  pdf: PdfBuilder,
  subtype: string,
  [left, up]: readonly [number, number],
  text: string,
  entries: Record<string, PdfObject> = {},
): PdfRef => {
  const form = pdfDict({
    Subtype: pdfName("Form"),
    BBox: pdfArray([0, 0, 100, 20]),
    Resources: pdfDict({ Font }),
  });
  const shown = pdf.add(pdfStream(form, latin1ToBytes(`/Tx BMC ${show(text, 0, 5)} EMC`)));
  return pdf.add(
    pdfDict({
      Type: pdfName("Annot"),
      Subtype: pdfName(subtype),
      Rect: pdfArray([left, up - 5, left + 100, up + 15]),
      AP: pdfDict({ N: shown }),
      ...entries,
    }),
  );
};

const annotated =
  (annotationsOf: (pdf: PdfBuilder) => ReadonlyArray<PdfRef>): Parts =>
  (pdf) => ({
    resources: { Font },
    page: { Annots: pdfArray([...annotationsOf(pdf)]) },
    catalog: {},
  });

describe("annotations", () => {
  const form =
    show("Name:", 72, 700) +
    show("years old.", 200, 660) +
    show("Signed above this line.", 72, 500);
  const fields = annotated((pdf) => [
    annotation(pdf, "Stamp", [300, 300], "DRAFT"),
    annotation(pdf, "Widget", [110, 700], "Ada"),
    annotation(pdf, "Widget", [180, 661], "36"),
  ]);

  it.effect("the value of a field is read on the line it is filled in on, and a stamp last", () =>
    Effect.gen(function* () {
      expect(yield* read(form, fields)).toEqual([
        "Name: Ada\n36 years old.\nSigned above this line.\nDRAFT",
        [],
      ]);
      expect(yield* read(form, fields, { annotations: Option.some("skip") })).toEqual([
        "Name:\nyears old.\nSigned above this line.",
        [],
      ]);
    }),
  );

  it.effect("what is not shown, or is no text of the page's, is not read", () =>
    Effect.gen(function* () {
      const parts = annotated((pdf) => [
        annotation(pdf, "FreeText", [72, 600], "hidden", { F: 2 }),
        annotation(pdf, "FreeText", [72, 600], "no view", { F: 32 }),
        annotation(pdf, "Popup", [72, 600], "a note's window"),
        annotation(pdf, "FreeText", [72, 600], "printed", { F: 4 }),
        // a check box shows the state it is in
        annotation(pdf, "Widget", [72, 500], "", {
          AP: pdfDict({ N: pdfDict({ Yes: pdfRef(2), Off: pdfRef(4) }) }),
          AS: pdfName("Yes"),
        }),
      ]);
      expect(yield* read("", parts)).toEqual(["hidden\nprinted", []]);
    }),
  );
});

/** A tree of two paragraphs, the first with a field in it. */
const tagged =
  (owned: boolean): Parts =>
  (pdf, [page]) => {
    const field = annotation(pdf, "Widget", [400, 100], "Ada");
    const root = pdf.alloc();
    const paragraph = (kids: ReadonlyArray<PdfObject>): PdfRef =>
      pdf.add(pdfDict({ S: pdfName("P"), Pg: page!, P: root, K: pdfArray([...kids]) }));
    const reference = pdfDict({ Type: pdfName("OBJR"), Obj: field });
    pdf.set(
      root,
      pdfDict({
        Type: pdfName("StructTreeRoot"),
        K: pdfArray([paragraph(owned ? [0, reference] : [0]), paragraph([1])]),
      }),
    );
    return {
      resources: { Font },
      page: { Annots: pdfArray([field]) },
      catalog: { StructTreeRoot: root, MarkInfo: pdfDict({ Marked: true }) },
    };
  };

describe("annotations of a tagged file", () => {
  const content =
    `/P <</MCID 0>> BDC ${show("Name:", 72, 100)} EMC\n` +
    `/P <</MCID 1>> BDC ${show("The end.", 72, 80)} EMC\n`;

  it.effect.each([
    ["is where the tree has it", true, "Name: Ada\nThe end."],
    ["is after the page's text if the tree doesn't have it", false, "Name:\nThe end.\nAda"],
  ] as const)("a field %s", ([, owned, text]) =>
    Effect.gen(function* () {
      expect(yield* read(content, tagged(owned))).toEqual([text, []]);
    }),
  );
});

/** A page with layers `A`, which is on, and `B`, which is off, and `M`, a group of both. */
const layered =
  (config: Record<string, PdfObject>, group: (a: PdfRef, b: PdfRef) => Record<string, PdfObject>) =>
  (pdf: PdfBuilder) => {
    const layer = (Name: string) => pdf.add(pdfDict({ Type: pdfName("OCG"), T: pdfName(Name) }));
    const [on, off] = [layer("A"), layer("B")];
    return {
      resources: {
        Font,
        Properties: pdfDict({
          A: on,
          B: off,
          M: pdfDict({ Type: pdfName("OCMD"), ...group(on, off) }),
        }),
      },
      page: {},
      catalog: {
        OCProperties: pdfDict({
          OCGs: pdfArray([on, off]),
          D: pdfDict({ OFF: pdfArray([off]), ...config }),
        }),
      },
    };
  };

describe("layers", () => {
  const content =
    `/OC /A BDC ${show("first", 72, 700)} EMC\n` +
    `/OC /B BDC ${show("second", 72, 600)} /Span BMC ${show("third", 72, 500)} EMC EMC\n` +
    `/OC /M BDC ${show("fourth", 72, 400)} EMC\n`;
  const HIDDEN = ["pdf.hiddenLayers"];

  it.effect.each<readonly [string, (a: PdfRef, b: PdfRef) => Record<string, PdfObject>, boolean]>([
    ["any on", (on, off) => ({ OCGs: pdfArray([on, off]) }), true],
    ["all on", (on, off) => ({ OCGs: pdfArray([on, off]), P: pdfName("AllOn") }), false],
    ["any off", (on) => ({ OCGs: on, P: pdfName("AnyOff") }), false],
    ["all off", (_, off) => ({ OCGs: off, P: pdfName("AllOff") }), true],
    [
      "an expression",
      (on, off) => ({
        OCGs: off,
        VE: pdfArray([pdfName("And"), on, pdfArray([pdfName("Not"), off])]),
      }),
      true,
    ],
  ])("text in a group of layers is read as its policy says: %s", ([, group, isShown]) =>
    Effect.gen(function* () {
      expect(yield* read(content, layered({}, group))).toEqual([
        isShown ? "first\nfourth" : "first",
        HIDDEN,
      ]);
    }),
  );

  it.effect("hidden layers are read when asked for, and the base state may hide them all", () =>
    Effect.gen(function* () {
      const parts = layered({}, (on) => ({ OCGs: on }));
      expect(yield* read(content, parts, { hiddenLayers: Option.some("read") })).toEqual([
        "first\nsecond\nthird\nfourth",
        [],
      ]);
      const base = layered({ BaseState: pdfName("OFF"), OFF: pdfArray([]) }, () => ({}));
      expect(yield* read(content, base)).toEqual(["fourth", HIDDEN]);
    }),
  );
});
