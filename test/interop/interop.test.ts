/**
 * Interoperability with independent implementations: what our writers
 * produce must open in other tools.
 *
 * - LibreOffice (headless) converts the DOCX, XLSX, PPTX and RTF sample of
 *   every feature each writer accepts to PDF; a crash, a missing PDF or one
 *   without the sample's text fails.
 * - `qpdf --check` passes on every PDF sample, and `pdftotext` finds every
 *   word of the sample's text in it.
 * - `pandoc` reads every DOCX, Pandoc JSON, Markdown, HTML, EPUB and Jupyter sample and finds every word of its
 *   text, and the JSON it writes for a Markdown document reads without loss and
 *   writes back the same. Through `pandocFormat` it converts other formats.
 *
 * The tools are not dependencies: `vp run ci` runs this suite, and a missing
 * tool skips its tests, unless `INTEROP=1` asks for all of them. CI's `lts`
 * leg installs them and sets it, so a missing tool fails there.
 */
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vite-plus/test";
import * as Predicate from "effect/Predicate";
import {
  type Block,
  type SheetCell,
  blocksToText,
  cellToText,
  type Document,
  rowEntries,
  rowsOf,
  slide,
  type SlideShow,
  slideShow,
  type Worksheet,
} from "@thomasfosterau/effect-document/Document";
import {
  bytes,
  collectDiagnostics,
  contentToBytes,
  contentToText,
  convert,
  text as textContent,
} from "@thomasfosterau/effect-document/Io";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Pptx from "@thomasfosterau/effect-document/Pptx";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";
import * as Epub from "@thomasfosterau/effect-document/Epub";
import * as Html from "@thomasfosterau/effect-document/Html";
import * as Jupyter from "@thomasfosterau/effect-document/Jupyter";
import * as Pandoc from "@thomasfosterau/effect-document/Pandoc";
import { pandocFormat } from "@thomasfosterau/effect-document/PandocCli";
import { makePdfWriter } from "@thomasfosterau/effect-document/Pdf";
import { makeRtfWriter } from "@thomasfosterau/effect-document/Rtf";
import { type AnyWriter, type Family, type WrittenSample, writeSamples } from "../samples.ts";

/** The external tools, each with the arguments that print its version. */
const TOOLS = {
  soffice: ["--version"],
  qpdf: ["--version"],
  pdftotext: ["-v"],
  pandoc: ["--version"],
} satisfies Record<string, ReadonlyArray<string>>;
type Tool = keyof typeof TOOLS;

/** Which tools run here, and whether every one is required (`INTEROP=1`). */
const environment = Effect.fn("environment")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const found = yield* Effect.forEach(
    Record.keys(TOOLS),
    (tool) =>
      spawner.exitCode(ChildProcess.make(tool, TOOLS[tool])).pipe(
        Effect.map((code) => [tool, code === 0] as const),
        Effect.orElseSucceed(() => [tool, false] as const),
      ),
    { concurrency: "unbounded" },
  );
  const required = Option.contains(yield* Config.option(Config.String("INTEROP")), "1");

  const available: ReadonlyArray<Tool> = found.filter(([, ok]) => ok).map(([tool]) => tool);
  return { available, required };
});

/** The tools found, probed once for the suite. */
class Tools extends Context.Service<
  Tools,
  { readonly available: ReadonlyArray<Tool>; readonly required: boolean }
>()("test/Tools") {
  static readonly layer = Layer.effect(Tools, environment());
}

/** Whether a test needing `tools` is skipped: one is missing here and `INTEROP=1` does not require them. */
const skip = (...tools: ReadonlyArray<Tool>) =>
  Effect.map(
    Tools,
    ({ available, required }) => !required && !tools.every((tool) => available.includes(tool)),
  );

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/**
 * Pandoc's JSON without what is its own: its version of the model, and the
 * number of a citation's note, which it works out again.
 */
const comparable = (json: string) =>
  decodeJson(
    json
      .replace(/"pandoc-api-version":\[[\d,]+\]/, '"pandoc-api-version":[]')
      .replace(/"citationNoteNum":\d+/g, '"citationNoteNum":0'),
  );

/** Markdown using each construct Pandoc's reader has a node for. */
const MARKDOWN = `
# Heading {#top .unnumbered lang=en}

Text with *emphasis*, **strong**, ~~struck~~, H~2~O, x^2^, [small]{.smallcaps},
[under]{.underline}, "double" and 'single' quotes, \`code\`{.hs}, $x^2$, $$y$$ and
a hard\\
break. See [@doe p. 3; -@roe] and @poe. A [link](https://example.com "title"),
<https://example.com>, [a span]{.mark key=value} and a note.[^1]

[^1]: The note, with

    two paragraphs.

> Quoted.

| A line block
|   indented

~~~ {#code .haskell .numberLines startFrom="10"}
main = pure ()
~~~

    indented code

iv) four
v) five

(@) example

- tight
- list
    1. nested

- loose

  item

Term
:   Definition one
:   Definition two

***

![A figure](figure.png){width=50%}

::: {.warning}
Inside a div, <b>raw</b>.
:::

\\begin{center}raw\\end{center}

| Left | Right |
|:-----|------:|
| 1    | **2** |

: A table {#tbl}

+-----+-----+
| a   | b   |
|     +-----+
|     | - c |
+-----+-----+
`;

/** The words of `text`, each once. */
const wordsIn = (text: string): ReadonlyArray<string> =>
  Array.dedupe(text.split(/[^\p{L}\p{N}]+/u).filter((part) => part !== ""));

/** The words of a document's text, for checking another tool recovered it. */
const wordsOf = (doc: Document): ReadonlyArray<string> => wordsIn(blocksToText(doc.blocks));

/** Whether a worksheet's column `col` is hidden. */
const isHiddenColumn = (ws: Worksheet, col: number): boolean =>
  Option.exists(Array.get(ws.columns, col), (column) => Option.contains(column.hidden, true));

/** A cell's text as an application shows it: a date without the parts it doesn't have. */
const shownCellText = (sheetCell: SheetCell): string =>
  Predicate.isTagged(sheetCell, "CellDate")
    ? cellToText(sheetCell)
        .replace("T", " ")
        .replace(/( 00:00:00)?\.000Z$/, "")
    : cellToText(sheetCell);

/** The text of a worksheet's shown cells: none for a hidden sheet, nothing from a hidden row or column. */
const shownSheetText = (ws: Worksheet): string =>
  Option.isNone(ws.visibility)
    ? rowsOf(ws)
        .filter((row) => !Option.contains(row.hidden, true))
        .flatMap((row) =>
          rowEntries(row)
            .filter(([col]) => !isHiddenColumn(ws, col))
            .map(([, sheetCell]) => shownCellText(sheetCell)),
        )
        .join(" ")
    : "";

/** The text of slides without their pictures, whose alternate text isn't shown. */
const shownSlidesText = ({ slides }: SlideShow): string =>
  blocksToText([
    slideShow(
      slides.map(({ shapes }) =>
        slide(shapes.filter((shape) => !Predicate.isTagged(shape, "Picture"))),
      ),
    ),
  ]);

/**
 * The words an application shows of a document, which prints a sheet's
 * shown cells only (LibreOffice leaves hidden sheets, rows and columns out
 * of a PDF, as Excel does of a printout).
 */
const shownWordsOf = (doc: Document): ReadonlyArray<string> =>
  wordsIn(
    doc.blocks
      .map((block: Block) =>
        Predicate.isTagged(block, "Worksheet")
          ? shownSheetText(block)
          : Predicate.isTagged(block, "SlideShow")
            ? shownSlidesText(block)
            : blocksToText([block]),
      )
      .join(" "),
  );

/** The sample's `words` (by default all of its text's) missing from `text`, as `<feature>: <word>` messages. */
const missingWords = (
  sample: WrittenSample,
  text: string,
  words: ReadonlyArray<string> = wordsOf(sample.doc),
): ReadonlyArray<string> =>
  words
    // case-blind: spreadsheet applications show booleans as TRUE / FALSE
    .filter((word) => !text.toLowerCase().includes(word.toLowerCase()))
    .map((word) => `${sample.feature}: "${word}" missing`);

/** Run a tool, returning its standard output and error together. */
const run = (tool: Tool, args: ReadonlyArray<string>) =>
  Effect.flatMap(ChildProcessSpawner.ChildProcessSpawner, (spawner) =>
    spawner.string(ChildProcess.make(tool, args), { includeStderr: true }),
  );

/** Write each sample to `dir` as `<feature>.<extension>`, returning the paths in order. */
const writeFiles = (dir: string, extension: string, samples: ReadonlyArray<WrittenSample>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* Effect.forEach(
      samples,
      (sample) => {
        const file = path.join(dir, `${sample.feature}.${extension}`);
        return Effect.as(fs.writeFile(file, sample.bytes), file);
      },
      { concurrency: 8 },
    );
  });

/** The office formats LibreOffice is asked to open, with the writer and family each sample is made for. */
const OFFICE: ReadonlyArray<{
  readonly extension: string;
  readonly writer: AnyWriter;
  readonly family: Family;
}> = [
  { extension: "docx", writer: Docx.makeDocxWriter(), family: "prose" },
  { extension: "xlsx", writer: Xlsx.makeXlsxWriter(), family: "sheet" },
  { extension: "pptx", writer: Pptx.makePptxWriter(), family: "deck" },
  { extension: "rtf", writer: makeRtfWriter(), family: "prose" },
];

layer(Tools.layer.pipe(Layer.provideMerge(NodeServices.layer)))((it) => {
  describe("LibreOffice opens our output", () => {
    it.effect.each(OFFICE)(
      "$extension: every feature sample converts to a PDF with its text",
      ({ extension, writer, family }, ctx) =>
        Effect.gen(function* () {
          ctx.skip(yield* skip("soffice", "pdftotext"));
          const problems = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const dir = yield* fs.makeTempDirectoryScoped({ prefix: `interop-${extension}-` });
            const samples = yield* writeSamples(writer, family);
            // LibreOffice given no files waits for input instead of exiting
            if (Array.isReadonlyArrayEmpty(samples)) return [`${extension}: no samples written`];
            const files = yield* writeFiles(dir, extension, samples);
            const out = path.join(dir, "pdf");
            // one LibreOffice process for the whole batch; a separate profile
            // directory keeps it from colliding with a running instance
            yield* run("soffice", [
              `-env:UserInstallation=file://${path.join(dir, "profile")}`,
              "--headless",
              "--norestore",
              "--convert-to",
              "pdf",
              "--outdir",
              out,
              ...files,
            ]);
            const perSample = yield* Effect.forEach(
              samples,
              (sample) =>
                Effect.gen(function* () {
                  const pdf = path.join(out, `${sample.feature}.pdf`);
                  if (!(yield* fs.exists(pdf))) return [`${sample.feature}: no PDF`];
                  const text = yield* run("pdftotext", ["-layout", pdf, "-"]);

                  return missingWords(sample, text, shownWordsOf(sample.doc));
                }),
              { concurrency: 4 },
            );

            return perSample.flat();
          });
          expect(problems).toEqual([]);
        }),
      180_000,
    );
  });

  describe("PDF output passes qpdf and pdftotext", () => {
    it.effect("every feature sample is a valid PDF holding its text", (ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("qpdf", "pdftotext"));
        const problems = yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "interop-pdf-" });
          const samples = yield* writeSamples(makePdfWriter(), "prose");
          const files = yield* writeFiles(dir, "pdf", samples);
          const perSample = yield* Effect.forEach(
            Array.zip(samples, files),
            ([sample, file]) =>
              Effect.gen(function* () {
                const check = yield* run("qpdf", ["--check", file]);
                const checked = /No syntax or stream encoding errors found/.test(check)
                  ? []
                  : [`${sample.feature}: qpdf --check: ${check.trim()}`];
                const text = yield* run("pdftotext", [file, "-"]);

                return [...checked, ...missingWords(sample, text)];
              }),
            { concurrency: 4 },
          );

          return perSample.flat();
        });
        expect(problems).toEqual([]);
      }),
    );
  });

  describe("pandoc reads our output", () => {
    it.effect.each([
      { extension: "docx", from: "docx", writer: Docx.makeDocxWriter() },
      { extension: "json", from: "json", writer: Pandoc.makePandocWriter() },
      { extension: "md", from: "gfm", writer: Markdown.makeMarkdownWriter() },
      { extension: "md", from: "commonmark", writer: Markdown.makeCommonMarkWriter() },
      { extension: "html", from: "html", writer: Html.makeHtmlWriter() },
      { extension: "epub", from: "epub", writer: Epub.makeEpubWriter() },
      { extension: "ipynb", from: "ipynb", writer: Jupyter.makeJupyterWriter() },
    ])("$from: every feature sample's text comes back", ({ extension, from, writer }, ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("pandoc"));
        const problems = yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "interop-pandoc-" });
          const samples = yield* writeSamples(writer, "prose");
          const files = yield* writeFiles(dir, extension, samples);
          const perSample = yield* Effect.forEach(
            Array.zip(samples, files),
            ([sample, file]) =>
              Effect.map(
                run("pandoc", ["--from", from, "--to", "plain", "--wrap", "none", file]),
                (plain) =>
                  // plain text leaves out raw content of other formats
                  sample.feature.includes(".raw") ? [] : missingWords(sample, plain),
              ),
            { concurrency: 4 },
          );

          return perSample.flat();
        });
        expect(problems).toEqual([]);
      }),
    );
  });

  describe("we read pandoc's JSON", () => {
    it.effect("a Markdown document reads without loss and writes back the same", (ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("pandoc"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "interop-pandoc-json-" });
        const file = path.join(dir, "document.md");
        yield* fs.writeFileString(file, MARKDOWN);
        const theirs = yield* run("pandoc", ["--from", "markdown", "--to", "json", file]);
        const [doc, notes] = yield* collectDiagnostics(
          Pandoc.makePandocReader().read(textContent(theirs)),
        );
        expect(notes).toEqual([]);
        const ours = contentToText(yield* Pandoc.makePandocWriter().write(doc));
        expect(comparable(ours)).toEqual(comparable(theirs));
      }),
    );
  });

  describe("we convert through pandoc", () => {
    it.effect("reStructuredText to DOCX, and back out as Org", (ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("pandoc"));
        const rst = yield* pandocFormat("rst");
        const org = yield* pandocFormat("org", { standalone: Option.some(false) });
        const docx = yield* convert({
          from: rst,
          to: Docx.format,
          input: textContent("Title\n=====\n\n- *one*\n- two\n"),
        });
        const back = yield* convert({
          from: Docx.format,
          to: org,
          input: bytes(contentToBytes(docx.content)),
        });
        expect(contentToText(back.content)).toMatch(/^\* Title\n[^]*- \/one\/\n- two\n/);
      }),
    );

    it.effect("a document can't make pandoc read another file, unless the sandbox is off", (ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("pandoc"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "interop-pandoc-sandbox-" });
        const file = path.join(dir, "secret.txt");
        yield* fs.writeFileString(file, "secret words");
        const input = textContent(`.. include:: ${file}\n`);
        const read = (sandbox: boolean) =>
          Effect.gen(function* () {
            const rst = yield* pandocFormat("rst", { sandbox: Option.some(sandbox) });

            return yield* Effect.result(convert({ from: rst, to: Markdown.format, input }));
          });
        const text = (result: Effect.Success<ReturnType<typeof read>>) =>
          Result.match(result, {
            onFailure: (error) => error.message,
            onSuccess: ({ content }) => contentToText(content),
          });
        expect(text(yield* read(true))).not.toContain("secret words");
        expect(text(yield* read(false))).toContain("secret words");
      }),
    );

    it.effect("what pandoc leaves out is in the loss report, and a name it lacks fails", (ctx) =>
      Effect.gen(function* () {
        ctx.skip(yield* skip("pandoc"));
        const json = textContent(
          '{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[{"t":"RawBlock","c":["html","<hr>"]}]}',
        );
        const latex = yield* pandocFormat("latex");
        const { loss } = yield* convert({ from: Pandoc.format, to: latex, input: json });
        expect(loss.diagnostics.map(({ code }) => code)).toEqual(["pandoc.skipped"]);
        const nope = yield* pandocFormat("nope");
        const error = yield* Effect.flip(convert({ from: nope, to: Markdown.format, input: json }));
        expect(error).toMatchObject({ code: Option.some("Unsupported") });
      }),
    );
  });
});
