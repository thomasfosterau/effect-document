/** The kinds of Office file beside the usual three: templates, shows, macros, Flat OPC and Strict. */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import {
  blocksToText,
  bulletList,
  cell,
  ColSpec,
  document,
  type Document,
  header,
  image,
  para,
  Resource,
  slide,
  slideShow,
  str,
  strong,
  Table,
  TableCell,
  TableRow,
  textBox,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import {
  bytes,
  collectDiagnostics,
  type Content,
  contentToBytes,
  detect,
  text,
} from "@thomasfosterau/effect-document/Io";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import * as Docx from "../../../src/ooxml/docx/index.ts";
import * as Pptx from "../../../src/ooxml/pptx/index.ts";
import * as Xlsx from "../../../src/ooxml/xlsx/index.ts";

/** The format that a file is recognised as. */
const formatOf = (content: Content) =>
  Effect.map(
    detect(content, { formats: [Docx.format, Pptx.format, Xlsx.format] }),
    ([first]) => first?.format.id,
  );

/** A package with `edit` made to each of its XML parts. */
const edited = (content: Content, edit: (xml: string, part: string) => string): Content =>
  bytes(
    zipSync(
      Record.map(unzipSync(contentToBytes(content)), (data, part) =>
        /\.(?:xml|rels)$/.test(part) ? strToU8(edit(strFromU8(data), part)) : data,
      ),
    ),
  );

const mainType = (content: Content): string => {
  const types = strFromU8(unzipSync(contentToBytes(content))["[Content_Types].xml"]!);
  return /ContentType="([^"]*\.main\+xml)"/.exec(types)?.[1] ?? "";
};

/** A 1 by 1 GIF. */
const DOT = Uint8Array.from(
  atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"),
  (char) => char.charCodeAt(0),
);
const resources = {
  dot: new Resource({ mediaType: "image/gif", bytes: DOT }),
};

const textCell = (content: string) => new TableCell({ content: [para([str(content)])] });
/** A table whose columns take a quarter and a half of the text's width. */
const grid = new Table({
  head: [],
  foot: [],
  colSpecs: [0.25, 0.5].map((width) => new ColSpec({ width: Option.some(width) })),
  body: [new TableRow({ cells: [textCell("a"), textCell("b")] })],
});

const prose: Document = document(
  [
    header(1, [str("Title & more")]),
    para([str("Some "), strong([str("bold")]), str("  text")]),
    bulletList([[para([str("one")])], [para([str("two")]), para([str("more of two")])]]),
    grid,
    para([image("resource:dot", [str("a dot")])]),
  ],
  { title: "A title" },
  resources,
);
const deck: Document = document([
  slideShow([
    slide([
      textBox([bulletList([[para([str("one")])], [para([str("two")])]])]),
      textBox([para([str("beside")])]),
    ]),
  ]),
]);
const book: Document = document([worksheet("Data", [[cell.text("a"), cell.number(1.5)]])]);

const writeDocx = (options: Docx.DocxWriterOptions) =>
  Docx.makeDocxWriter(options).write(trustAs(prose));
const writePptx = (options: Pptx.PptxWriterOptions) =>
  Pptx.makePptxWriter(options).write(trustAs(deck));
const writeXlsx = (options: Xlsx.XlsxWriterOptions) =>
  Xlsx.makeXlsxWriter(options).write(trustAs(book));

describe("templates and shows", () => {
  it.effect("dotx", () =>
    Effect.gen(function* () {
      const content = yield* writeDocx({ variant: Option.some("dotx") });
      expect(mainType(content)).toContain("wordprocessingml.template");
      expect(yield* formatOf(content)).toBe("docx");
      const reader = Docx.makeDocxReader();
      expect(yield* reader.read(content)).toEqual(yield* reader.read(yield* writeDocx({})));
    }),
  );

  it.effect("xltx", () =>
    Effect.gen(function* () {
      const content = yield* writeXlsx({ variant: Option.some("xltx") });
      expect(mainType(content)).toContain("spreadsheetml.template");
      expect(yield* formatOf(content)).toBe("xlsx");
      const reader = Xlsx.makeXlsxReader();
      expect(yield* reader.read(content)).toEqual(yield* reader.read(yield* writeXlsx({})));
    }),
  );

  it.effect("potx", () =>
    Effect.gen(function* () {
      const content = yield* writePptx({ variant: Option.some("potx") });
      expect(mainType(content)).toContain("presentationml.template");
      expect(yield* formatOf(content)).toBe("pptx");
      const reader = Pptx.makePptxReader();
      expect(yield* reader.read(content)).toEqual(yield* reader.read(yield* writePptx({})));
    }),
  );

  it.effect("ppsx", () =>
    Effect.gen(function* () {
      const content = yield* writePptx({ variant: Option.some("ppsx") });
      expect(mainType(content)).toContain("presentationml.slideshow");
      expect(yield* formatOf(content)).toBe("pptx");
      const reader = Pptx.makePptxReader();
      expect(yield* reader.read(content)).toEqual(yield* reader.read(yield* writePptx({})));
    }),
  );
});

describe("macros", () => {
  it.effect("a file with macros is read without them, which is reported", () =>
    Effect.gen(function* () {
      const plain = yield* writeXlsx({});
      const withMacros = edited(plain, (xml, part) => {
        if (part === "[Content_Types].xml")
          return xml.replace(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
            "application/vnd.ms-excel.addin.macroEnabled.main+xml",
          );
        return part === "xl/_rels/workbook.xml.rels"
          ? xml.replace(
              "</Relationships>",
              `<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>`,
            )
          : xml;
      });
      const reader = Xlsx.makeXlsxReader();
      const [doc, diagnostics] = yield* collectDiagnostics(reader.read(withMacros));
      expect(doc).toEqual(yield* reader.read(plain));
      expect(diagnostics.map(({ code, detail }) => [code, detail])).toEqual([
        ["xlsx.contentSkipped", "macros are not read: 1 left out"],
      ]);
    }),
  );
});

describe("Flat OPC", () => {
  it.effect("DOCX, with its picture", () =>
    Effect.gen(function* () {
      const flat = yield* writeDocx({ flat: Option.some(true) });
      const reader = Docx.makeDocxReader();
      expect(yield* reader.read(flat)).toEqual(yield* reader.read(yield* writeDocx({})));
      expect(yield* formatOf(flat)).toBe("docx");
    }),
  );

  it.effect("PPTX", () =>
    Effect.gen(function* () {
      const flat = yield* writePptx({ flat: Option.some(true), variant: Option.some("ppsx") });
      const reader = Pptx.makePptxReader();
      expect(yield* reader.read(flat)).toEqual(yield* reader.read(yield* writePptx({})));
      expect(yield* formatOf(flat)).toBe("pptx");
    }),
  );

  it.effect.each<readonly [name: string, xml: string, code: string]>([
    ["cut short", "<pkg:part", "MalformedXml"],
    ["of another program", "</pkg:package>", "WrongFormat"],
  ])("refuses one %s", ([, rest, code]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        Docx.makeDocxReader().read(
          text(
            `<?xml version="1.0"?><pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">${rest}`,
          ),
        ),
      );
      expect(error.code).toEqual(Option.some(code));
    }),
  );

  it.effect("its size is limited", () =>
    Effect.gen(function* () {
      const flat = yield* writeDocx({ flat: Option.some(true) });
      const limits = Option.some({ maxTotalSize: Option.some(1000) });
      const error = yield* Effect.flip(Docx.makeDocxReader({ limits }).read(flat));
      expect(error.code).toEqual(Option.some("LimitExceeded"));
    }),
  );
});

/** A Transitional part as Strict has it: its namespaces, and lengths that name their unit. */
const strict = (xml: string): string =>
  xml
    .replace(
      /http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/(?=relationships|math)/g,
      "http://purl.oclc.org/ooxml/officeDocument/",
    )
    .replace(
      /http:\/\/schemas\.openxmlformats\.org\/(\w+)\/2006\/(main|picture|wordprocessingDrawing|table)\b/g,
      "http://purl.oclc.org/ooxml/$1/$2",
    )
    .replace(
      /<w:ind w:left="(\d+)"/g,
      (_, twips: string) => `<w:ind w:start="${Number(twips) / 20}pt"`,
    )
    .replace(
      /(<w:(?:gridCol|tcW|pgSz)\b[^>]*? w:w=")(\d+)"/g,
      (_, before: string, twips: string) => `${before}${Number(twips) / 1440}in"`,
    )
    .replace(
      /<a:off x="(\d+)" y="(\d+)"/g,
      (_, left: string, top: string) =>
        `<a:off x="${Number(left) / 360_000}cm" y="${Number(top) / 36_000}mm"`,
    );

describe("Strict", () => {
  it.effect("DOCX reads as Transitional does", () =>
    Effect.gen(function* () {
      const content = yield* writeDocx({});
      const reader = Docx.makeDocxReader();
      const usual = yield* reader.read(content);
      expect(yield* reader.read(edited(content, strict))).toEqual(usual);
      expect(blocksToText(usual.blocks)).not.toBe("");
    }),
  );

  it.effect("PPTX reads as Transitional does", () =>
    Effect.gen(function* () {
      const content = yield* writePptx({});
      const reader = Pptx.makePptxReader();
      const usual = yield* reader.read(content);
      expect(yield* reader.read(edited(content, strict))).toEqual(usual);
      expect(blocksToText(usual.blocks)).not.toBe("");
    }),
  );

  it.effect("XLSX reads as Transitional does", () =>
    Effect.gen(function* () {
      const content = yield* writeXlsx({});
      const reader = Xlsx.makeXlsxReader();
      const usual = yield* reader.read(content);
      expect(yield* reader.read(edited(content, strict))).toEqual(usual);
      expect(blocksToText(usual.blocks)).not.toBe("");
    }),
  );
});
