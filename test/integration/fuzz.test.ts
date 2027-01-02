/**
 * Mutation fuzzing: every reader, fed seeded mutations of a valid file
 * of its format, ends in `Success` or a typed `DocumentParseError`, never a defect.
 * Zip-based formats are mutated inside an entry (the XML or IWA), not in the
 * zip's own bytes, so the corruption reaches the reader rather than the CRC
 * check. A failing case names its format, seed and mutation, so it replays.
 */

import * as Option from "effect/Option";
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import {
  blocksToText,
  bulletList,
  cell,
  document,
  type Document,
  header,
  link,
  para,
  slide,
  slideShow,
  str,
  strong,
  table,
  textBox,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  bytes,
  type Content,
  type DocumentParseError,
  text,
} from "@thomasfosterau/effect-document/Io";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Keynote from "@thomasfosterau/effect-document/Keynote";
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

/**
 * How many mutations each format gets on every test run: enough to catch a
 * regression cheaply (about 4 s in all). A longer run (3,000 a format) found
 * nothing more when the suite was added.
 */
const RUNS = 150;

/** A draw below `below` from a seeded Lehmer generator, so a failing seed replays. */
type Rng = (below: number) => number;

const rng = (seed: number): Rng => {
  let state = (seed % 2147483646) + 1;
  return (below) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
};

/** A mutated input and what was done to it. */
interface Mutation {
  readonly out: Uint8Array;
  readonly what: string;
}

/** A slice length at `at`: 1 to 64 bytes, within `right`. */
const sliceLength = (right: Uint8Array, at: number, result: Rng): number =>
  1 + result(Math.max(1, Math.min(64, right.length - at)));

/** The mutations: flip bits, truncate, insert junk, duplicate a slice, delete a slice. */
const MUTATIONS: ReadonlyArray<(b: Uint8Array, at: number, r: Rng) => Mutation> = [
  (right, _, result) => {
    const flips = 1 + result(8);
    const out = Array.makeBy(
      flips,
      () => [result(Math.max(1, right.length)), 1 << result(8)] as const,
    ).reduce((acc, [item, bit]) => {
      acc[item] = (acc[item] ?? 0) ^ bit;
      return acc;
    }, right.slice());
    return { out, what: `flip ${flips}` };
  },
  (right, at) => ({ out: right.slice(0, at), what: `truncate at ${at}` }),
  (right, at, result) => {
    const junk = Uint8Array.from({ length: 1 + result(16) }, () => result(256));
    return {
      out: Uint8Array.from([...right.subarray(0, at), ...junk, ...right.subarray(at)]),
      what: `insert ${junk.length} at ${at}`,
    };
  },
  (right, at, result) => {
    const len = sliceLength(right, at, result);
    return {
      out: Uint8Array.from([...right.subarray(0, at + len), ...right.subarray(at)]),
      what: `duplicate ${len} at ${at}`,
    };
  },
  (right, at, result) => {
    const len = sliceLength(right, at, result);
    return {
      out: Uint8Array.from([...right.subarray(0, at), ...right.subarray(at + len)]),
      what: `delete ${len} at ${at}`,
    };
  },
];

/** One seeded mutation of `right`. */
const mutate = (right: Uint8Array, result: Rng): Mutation => {
  const at = result(Math.max(1, right.length));
  const pick = MUTATIONS[result(MUTATIONS.length)] ?? MUTATIONS[0];
  return pick === undefined ? { out: right, what: "none" } : pick(right, at, result);
};

/** One seeded mutation inside one entry of a zip, re-zipped. */
const mutateZip = (right: Uint8Array, result: Rng): Mutation => {
  const files = unzipSync(right);
  const names = Object.getOwnPropertyNames(files).filter(
    (ownPropertyName) => !ownPropertyName.endsWith("/"),
  );
  const name = names[result(names.length)] ?? "";
  const inner = mutate(files[name] ?? new Uint8Array(), result);
  return { out: zipSync({ ...files, [name]: inner.out }), what: `${name}: ${inner.what}` };
};

/** Content's bytes. */
const bytesOf = (content: Content): Uint8Array =>
  Predicate.isTagged(content, "Bytes") ? content.bytes : strToU8(content.text);

interface Case {
  readonly format: string;
  readonly read: (c: Content) => Effect.Effect<Document, DocumentParseError>;
  /** A valid file of the format; a failure to make it is a defect of the test. */
  readonly sample: Effect.Effect<Uint8Array, never, FileSystem.FileSystem | Path.Path>;
  /** Whether to mutate inside a zip entry. */
  readonly zip: boolean;
  /** Whether the reader takes text. */
  readonly asText: boolean;
}

const PROSE = document([
  header(1, [str("Title")]),
  para([
    str("Some "),
    strong([str("bold")]),
    str(" text and "),
    link([str("a link")], "https://example.com"),
  ]),
  bulletList([[para([str("one")])], [para([str("two")])]]),
  table({ headers: Option.some(["A", "B"]), rows: [[[para([str("1")])], [para([str("2")])]]] }),
]);
const SHEET = document([
  worksheet("S", [
    [cell.text("h"), cell.number(1)],
    [cell.boolean(true), cell.text("x")],
  ]),
]);
const DECK = document([
  slideShow([slide([textBox([para([str("Slide one")])])]), slide([textBox([para([str("two")])])])]),
]);

/** A vendored iWork fixture. */
const fixture = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    return yield* fs.readFile(
      yield* path.fromFileUrl(
        new URL(`../../packages/core/test/iwork/fixtures/${name}`, import.meta.url),
      ),
    );
  }).pipe(Effect.orDie);

const CASES: ReadonlyArray<Case> = [
  {
    format: "csv",
    read: Csv.makeCsvReader().read,
    sample: Effect.succeed(strToU8('a,b,"c ""q"""\n1,2.5,true\n,x,"multi\nline"\n')),
    zip: false,
    asText: true,
  },
  {
    format: "rtf",
    read: Rtf.makeRtfReader().read,
    sample: Effect.orDie(Effect.map(Rtf.makeRtfWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: true,
  },
  {
    format: "pandoc-json",
    read: Pandoc.makePandocReader().read,
    sample: Effect.orDie(Effect.map(Pandoc.makePandocWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: true,
  },
  {
    format: "markdown",
    read: Markdown.makeMarkdownReader().read,
    sample: Effect.orDie(Effect.map(Markdown.makeMarkdownWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: true,
  },
  {
    format: "html",
    read: Html.makeHtmlReader().read,
    sample: Effect.orDie(Effect.map(Html.makeHtmlWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: true,
  },
  {
    format: "epub",
    read: Epub.makeEpubReader().read,
    sample: Effect.orDie(Effect.map(Epub.makeEpubWriter().write(trustAs(PROSE)), bytesOf)),
    zip: true,
    asText: false,
  },
  {
    format: "ipynb",
    read: Jupyter.makeJupyterReader().read,
    sample: Effect.orDie(Effect.map(Jupyter.makeJupyterWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: true,
  },
  {
    format: "pdf",
    read: Pdf.makePdfReader().read,
    sample: Effect.orDie(Effect.map(Pdf.makePdfWriter().write(trustAs(PROSE)), bytesOf)),
    zip: false,
    asText: false,
  },
  {
    format: "docx",
    read: Docx.makeDocxReader().read,
    sample: Effect.orDie(Effect.map(Docx.makeDocxWriter().write(trustAs(PROSE)), bytesOf)),
    zip: true,
    asText: false,
  },
  {
    format: "xlsx",
    read: Xlsx.makeXlsxReader().read,
    sample: Effect.orDie(Effect.map(Xlsx.makeXlsxWriter().write(trustAs(SHEET)), bytesOf)),
    zip: true,
    asText: false,
  },
  {
    format: "pptx",
    read: Pptx.makePptxReader().read,
    sample: Effect.orDie(Effect.map(Pptx.makePptxWriter().write(trustAs(DECK)), bytesOf)),
    zip: true,
    asText: false,
  },
  {
    format: "keynote",
    read: Keynote.makeKeynoteReader().read,
    sample: fixture("simple-oneslide.key"),
    zip: true,
    asText: false,
  },
];

/** The defect, if reading one seeded mutation of `sample` dies, described so it replays. */
const defectAt = (current: Case, sample: Uint8Array, seed: number) => {
  const rngResult = rng(seed);
  const { out, what } = current.zip ? mutateZip(sample, rngResult) : mutate(sample, rngResult);
  const input = current.asText ? text(new TextDecoder().decode(out)) : bytes(out);
  return Effect.map(Effect.exit(Effect.suspend(() => current.read(input))), (exit) =>
    Exit.isFailure(exit) && Cause.hasDies(exit.cause)
      ? [`seed ${seed} (${what}): ${Cause.pretty(exit.cause).split("\n").slice(0, 3).join(" | ")}`]
      : [],
  );
};

layer(NodeServices.layer)((it) => {
  describe("mutation fuzzing", () => {
    it.effect.each(CASES)(
      "$format: every mutated input reads or fails with a DocumentParseError",
      (current) =>
        Effect.gen(function* () {
          const sample = yield* current.sample;
          const found = yield* Effect.forEach(
            Array.range(0, RUNS - 1),
            (seed) => defectAt(current, sample, seed),
            { concurrency: 1 },
          );
          expect(found.flat()).toEqual([]);
        }),
      120_000,
    );
  });

  /** A DOCX whose document part declares a billion-laughs entity chain and uses it. */
  const BILLION_LAUGHS = (() => {
    const levels = Array.makeBy(10, (item) =>
      item === 0
        ? `<!ENTITY lol0 "lol">`
        : `<!ENTITY lol${item} "${`&lol${item - 1};`.repeat(10)}">`,
    ).join("");
    const xml = `<?xml version="1.0"?><!DOCTYPE w:document [${levels}]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&lol9;</w:t></w:r></w:p></w:body></w:document>`;
    return zipSync({
      "[Content_Types].xml": strToU8(
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
      ),
      "_rels/.rels": strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
      "word/document.xml": strToU8(xml),
    });
  })();

  describe("known-bad inputs", () => {
    it.effect("billion-laughs XML is never expanded: it fails or reads small", () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(Docx.makeDocxReader().read(bytes(BILLION_LAUGHS)));
        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(false);
        // a failure reads as nothing; a success must not hold the 3 × 10⁹ characters an expansion would
        const textLength = Exit.match(exit, {
          onSuccess: (doc) => blocksToText(doc.blocks).length,
          onFailure: () => 0,
        });
        expect(textLength).toBeLessThan(100_000);
      }),
    );
  });
});
