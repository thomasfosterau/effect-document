/**
 * Profile honesty: every feature in a format's write profile must
 * survive `read(write(doc))`. For each such feature a small sample document
 * exercising it is written and read back; the feature must still be used
 * (or, for the few purely textual normalisations, the text must match).
 */

import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { header, para, quoted, str, strong } from "@thomasfosterau/effect-document/Document";
import { narrow } from "@thomasfosterau/effect-document/Profile";
import { collectDiagnostics, convert } from "@thomasfosterau/effect-document/Io";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import {
  document,
  type Feature,
  LineBlock,
  HorizontalRule,
  blocksToText,
  cell,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import { collectFeatures, trustAs } from "@thomasfosterau/effect-document/Profile";
import { type Format, bytes } from "@thomasfosterau/effect-document/Io";
import * as Csv from "@thomasfosterau/effect-document/Csv";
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
import { type Family, sampleFor } from "../samples.ts";

/**
 * Features whose loss is a purely textual normalisation (same text, simpler
 * nodes). An unstyled blank cell is one: a sparse worksheet holds only the
 * cells it has, so XLSX writes no `<c>` for it and reads back the gap.
 */
const TEXTUAL: ReadonlySet<Feature> = new Set([
  "inline.space",
  "inline.softBreak",
  "block.plain",
  "cell.blank",
]);

/** Text with whitespace runs collapsed, for comparing textual normalisations. */
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

// `Format` is contravariant in its writer, so a list of formats with different
// profiles can only be typed with the profiles erased.
export const FORMATS: ReadonlyArray<readonly [Format<any, any>, Family]> = [
  [Csv.format, "sheet"],
  [Xlsx.format, "sheet"],
  [Docx.format, "prose"],
  [Pptx.format, "deck"],
  [Rtf.format, "prose"],
  [Pdf.format, "prose"],
  [Pandoc.format, "prose"],
  [Markdown.format, "prose"],
  [Markdown.commonmarkFormat, "prose"],
  [Html.format, "prose"],
  [Epub.format, "prose"],
  [Jupyter.format, "prose"],
];

describe("write profiles round-trip", () => {
  it.effect.each(FORMATS.map(([format, family]) => ({ id: format.id, format, family })))(
    "$id: every write-profile feature survives write -> read",
    ({ format, family }) =>
      Effect.gen(function* () {
        const profile = format.writeProfile;
        const reader = yield* Effect.fromOption(format.reader);
        const writer = yield* Effect.fromOption(format.writer);
        const lost: string[] = [];
        yield* Effect.forEach(
          profile.features,
          (feature) =>
            Effect.gen(function* () {
              if (feature.startsWith("attr.")) return;
              const sample = sampleFor(feature, family);
              if (Option.isNone(sample)) return;
              const doc = sample.value;
              const back = yield* Effect.flatMap(writer.write(trustAs(doc)), (current) =>
                reader.read(current),
              );
              const kept =
                collectFeatures(back).has(feature) ||
                (TEXTUAL.has(feature) &&
                  squash(blocksToText(back.blocks)) === squash(blocksToText(doc.blocks)));
              if (!kept) lost.push(feature);
              expect(format.readProfile.is(back)).toBe(true);
            }),
          { concurrency: 1, discard: true },
        );
        expect(lost).toEqual([]);
      }),
  );
});

describe("convert keeps what both sides can hold", () => {
  it.effect("XLSX -> XLSX keeps an ISO date cell, written as a serial", () =>
    Effect.gen(function* () {
      // A workbook whose A1 is an ISO date cell (t="d"), which the reader reads as CellDate.
      const out = yield* Xlsx.makeXlsxWriter().write(
        trustAs(document([worksheet("S", [[cell.number(1)]])])),
      );
      assert(Predicate.isTagged(out, "Bytes"), "expected bytes");
      const files = unzipSync(out.bytes);
      files["xl/worksheets/sheet1.xml"] = strToU8(
        strFromU8(files["xl/worksheets/sheet1.xml"]!).replace(
          /<c r="A1"[^>]*>.*?<\/c>/,
          `<c r="A1" t="d"><v>2024-01-02T00:00:00Z</v></c>`,
        ),
      );
      const input = bytes(zipSync(files));
      const { content, loss } = yield* convert({ from: Xlsx.format, to: Xlsx.format, input });
      expect(loss.isLossless).toBe(true);
      const back = yield* Xlsx.makeXlsxReader().read(content);
      expect(collectFeatures(back).has("cell.date")).toBe(true);
    }),
  );

  test("narrowing to DOCX reports the lines the writer can't round-trip", () => {
    const { loss } = narrow(
      document([new LineBlock({ lines: [[str("a line")]] })]),
      Docx.format.writeProfile,
    );
    expect(loss.entries.map((entry) => entry.feature)).toContain("block.lineBlock");
  });
});

describe("writers check their document against the profile", () => {
  const boldHeading = document([header(1, [str("a "), strong([str("b")])])]);

  it.effect.each(FORMATS.map(([format, family]) => ({ id: format.id, format, family })))(
    "$id: a document outside the profile is written as narrow leaves it, and reported",
    ({ format, family }) =>
      Effect.gen(function* () {
        const profile = format.writeProfile;
        const writer = yield* Effect.fromOption(format.writer);
        expect(writer.profile).toBe(profile);
        // a sample no profile here holds beside one this profile does
        const inside = sampleFor(family === "sheet" ? "cell.text" : "inline.str", family);
        assert(Option.isSome(inside));
        const outside =
          family === "deck"
            ? sampleFor("inline.quoted", family)
            : Option.some(
                document([
                  ...inside.value.blocks,
                  para([quoted([str("q")])]),
                  new HorizontalRule({}),
                  // for a format that holds all prose
                  ...(family === "prose" ? [worksheet("S", [[cell.number(1)]])] : []),
                ]),
              );
        assert(Option.isSome(outside));
        const expected = narrow(outside.value, profile);
        expect(expected.loss.isLossless).toBe(false);
        const [content, notes] = yield* collectDiagnostics(writer.write(trustAs(outside.value)));
        expect(content).toEqual(yield* writer.write(expected.document));
        expect(notes.map((note) => [note.code, note.severity, note.path])).toEqual(
          expected.loss.summary.map((item) => [
            `${format.id}.nonConforming`,
            item.severity,
            item.paths[0],
          ]),
        );
      }),
  );

  const PROSE: ReadonlyArray<Format<any, any>> = [Rtf.format, Pdf.format];
  it.effect.each(PROSE.map((format) => ({ id: format.id, format })))(
    "$id: bold in a heading, which the type allows, is reported",
    ({ format }) =>
      Effect.gen(function* () {
        const { write } = yield* Effect.fromOption(format.writer);
        const [, notes] = yield* collectDiagnostics(write(trustAs(boldHeading)));
        expect(notes).toMatchObject([
          { code: `${format.id}.nonConforming`, severity: "converted", path: [0, 1] },
        ]);
        const [, unchecked] = yield* collectDiagnostics(
          write(trustAs(boldHeading), { trusted: Option.some(true) }),
        );
        expect(unchecked).toEqual([]);
      }),
  );
});
