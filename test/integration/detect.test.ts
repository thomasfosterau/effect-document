/**
 * Format detection: `detect` ranks the right format first for every
 * format's own output and every fixture, a file name only breaks ties, and
 * nothing a sniffer meets makes detection fail.
 */

import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Predicate from "effect/Predicate";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { assert, describe, expect } from "vite-plus/test";
import {
  cell,
  document,
  header,
  para,
  slide,
  slideShow,
  str,
  textBox,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import { type Doc, trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  type Content,
  detect,
  type DetectHints,
  type Sniffer,
  text,
  type DocumentWriteError,
} from "@thomasfosterau/effect-document/Io";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Keynote from "@thomasfosterau/effect-document/Keynote";
import * as Numbers from "@thomasfosterau/effect-document/Numbers";
import * as Pages from "@thomasfosterau/effect-document/Pages";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Pptx from "@thomasfosterau/effect-document/Pptx";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";
import * as Epub from "@thomasfosterau/effect-document/Epub";
import * as Html from "@thomasfosterau/effect-document/Html";
import * as Jupyter from "@thomasfosterau/effect-document/Jupyter";
import * as Pandoc from "@thomasfosterau/effect-document/Pandoc";
import * as Pdf from "@thomasfosterau/effect-document/Pdf";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";

/** What the throwing sniffer throws. */
class Boom extends Schema.TaggedError<Boom, { readonly brand: unique symbol }>()("Boom", {}) {}

const FORMATS = [
  Csv.format,
  Csv.tsvFormat,
  Xlsx.format,
  Docx.format,
  Pptx.format,
  Pdf.format,
  Pandoc.format,
  Rtf.format,
  Numbers.format,
  Pages.format,
  Keynote.format,
  Markdown.format,
  Html.format,
  Epub.format,
  Jupyter.format,
];

/** The id of the format `detect` ranks first, or "nothing". */
const best = (content: Content, hints: DetectHints = {}) =>
  Effect.map(
    detect(content, { formats: FORMATS, hints: Option.some(hints) }),
    ([first]) => first?.format.id ?? "nothing",
  );

/** What `format`'s writer makes of `doc`. */
const writeWith = (
  format: {
    readonly writer: Option.Option<{
      readonly write: (d: Doc<never>) => Effect.Effect<Content, DocumentWriteError>;
    }>;
  },
  doc: Doc<never>,
) => Effect.flatMap(Effect.fromOption(format.writer), (writer) => writer.write(doc));
const prose = trustAs<never>(document([header(1, [str("Title")]), para([str("Body text.")])]));
const sheet = trustAs<never>(
  document([
    worksheet("S", [
      [cell.text("name"), cell.text("n")],
      [cell.text("a"), cell.number(1)],
    ]),
  ]),
);
const deck = trustAs<never>(document([slideShow([slide([textBox([para([str("Hi")])])])])]));

/** What each format writes, which its own sniffer must recognise. */
const WRITTEN: ReadonlyArray<readonly [string, () => ReturnType<typeof writeWith>]> = [
  ["csv", () => writeWith(Csv.format, sheet)],
  ["tsv", () => writeWith(Csv.tsvFormat, sheet)],
  ["xlsx", () => writeWith(Xlsx.format, sheet)],
  ["docx", () => writeWith(Docx.format, prose)],
  ["pptx", () => writeWith(Pptx.format, deck)],
  ["pdf", () => writeWith(Pdf.format, prose)],
  ["pandoc-json", () => writeWith(Pandoc.format, prose)],
  ["rtf", () => writeWith(Rtf.format, prose)],
  ["markdown", () => writeWith(Markdown.format, prose)],
  ["epub", () => writeWith(Epub.format, prose)],
  ["html", () => writeWith(Html.format, prose)],
  ["ipynb", () => writeWith(Jupyter.format, prose)],
];

/** A fixture's bytes. */
const fixture = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;

    return bytes(
      yield* fs.readFile(new URL(`../../packages/core/test/${path}`, import.meta.url).pathname),
    );
  });

/** A format whose sniffer throws, which `detect` treats as a no. */
const throwing = {
  id: "boom",
  extensions: [],
  mimeTypes: [],
  sniff: Option.some<Sniffer>(() => {
    throw new Boom();
  }),
};
/** A format that always matches, with middling confidence. */
const kept = {
  id: "kept",
  extensions: [],
  mimeTypes: [],
  sniff: Option.some<Sniffer>(() => Option.some({ confidence: 0.5, evidence: "always" })),
};

layer(NodeServices.layer)((it) => {
  describe("detect", () => {
    it.effect.each(WRITTEN)("%s output is detected as %s", ([id, written]) =>
      Effect.gen(function* () {
        expect(yield* best(yield* written())).toBe(id);
      }),
    );

    it.effect.each([
      ["iwork/fixtures/simple-oneslide.key", "keynote"],
      ["iwork/fixtures/test-1.numbers", "numbers"],
      ["pdf/fixtures/libreoffice.pdf", "pdf"],
      ["pdf/fixtures/reportlab.pdf", "pdf"],
    ] as const)("the fixture %s is detected as %s", ([path, id]) =>
      Effect.gen(function* () {
        expect(yield* best(yield* fixture(path))).toBe(id);
      }),
    );

    it.effect("a PDF without its header is still a PDF, as the reader reads it", () =>
      Effect.gen(function* () {
        const written = yield* writeWith(Pdf.format, prose);
        assert(Predicate.isTagged(written, "Bytes"), "the PDF writer writes bytes");
        // cut everything before the first object definition: the header and its binary comment
        const latin1 = new TextDecoder("latin1").decode(written.bytes);
        const headerless = bytes(written.bytes.subarray(latin1.search(/\d+ \d+ obj\b/)));
        expect(yield* best(headerless)).toBe("pdf");
        const doc = yield* Pdf.makePdfReader().read(headerless);
        expect(doc.blocks.length).toBeGreaterThan(0);
      }),
    );

    it.effect("a misleading file name never outranks the content", () =>
      Effect.gen(function* () {
        const xlsx = yield* writeWith(Xlsx.format, sheet);
        expect(
          yield* best(xlsx, {
            fileName: Option.some("export.csv"),
            mimeType: Option.some("text/csv"),
          }),
        ).toBe("xlsx");
        const docx = yield* writeWith(Docx.format, prose);
        expect(yield* best(docx, { fileName: Option.some("notes.xlsx") })).toBe("docx");
      }),
    );

    it.effect("a file name breaks a tie between equally sure sniffers", () =>
      Effect.gen(function* () {
        // one column of text: CSV and TSV are equally (un)sure
        expect(yield* best(text("a\nb\nc\n"), { fileName: Option.some("list.tsv") })).toBe("tsv");
        expect(yield* best(text("a\nb\nc\n"), { fileName: Option.some("list.csv") })).toBe("csv");
      }),
    );

    it.effect("each candidate carries its evidence, most likely first", () =>
      Effect.gen(function* () {
        const candidates = yield* detect(yield* writeWith(Xlsx.format, sheet), {
          formats: FORMATS,
          hints: Option.some({ fileName: Option.some("book.xlsx") }),
        });
        expect(candidates.map((candidate) => candidate.format.id)).toEqual(["xlsx"]);
        expect(candidates[0]?.evidence).toContain("xl/workbook.xml");
        expect(candidates[0]?.evidence).toContain("extension .xlsx");
      }),
    );

    it.effect("binary garbage matches nothing, and a throwing sniffer is a no", () =>
      Effect.gen(function* () {
        expect(yield* best(bytes(new Uint8Array([0, 1, 2, 0xff, 0, 7])))).toBe("nothing");
        expect(yield* best(bytes(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])))).toBe("nothing");
        const logged: Array<unknown> = [];
        const logger = Logger.make(({ message }) => void logged.push(message));
        const ranked = yield* detect(text("x"), { formats: [throwing, kept] }).pipe(
          Effect.provideService(Logger.CurrentLoggers, new Set([logger])),
        );
        expect(ranked.map((current) => current.format.id)).toEqual(["kept"]);
        expect(logged).toEqual([["a format's sniffer threw", new Boom()]]);
      }),
    );
  });
});
