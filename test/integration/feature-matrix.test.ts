/**
 * The feature × format table in `packages/core/docs/formats.md` is generated
 * from the formats' profiles: this test fails, printing the table to paste,
 * when the copy between the `feature-matrix` markers differs (layout aside).
 */

import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";
import {
  ALL_FEATURES,
  ALL_ID_FEATURES,
  ALL_KEY_VALUE_FEATURES,
  ALL_STYLE_FEATURES,
  type Feature,
} from "@thomasfosterau/effect-document/Document";
import { type Format } from "@thomasfosterau/effect-document/Io";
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

const START = "<!-- feature-matrix:start -->";
const END = "<!-- feature-matrix:end -->";

/** A format's column: the features it reads and writes, `None` without a reader or writer. */
interface Column {
  readonly name: string;
  readonly read: Option.Option<ReadonlySet<Feature>>;
  readonly write: Option.Option<ReadonlySet<Feature>>;
}

/** A format as its column. */
const columnOf = <R extends Feature, W extends Feature>(
  name: string,
  format: Format<R, W>,
): Column => ({
  name,
  read: Option.as(format.reader, format.readProfile.features),
  write: Option.as(format.writer, format.writeProfile.features),
});

/** The formats, in the order the table lists them. */
const COLUMNS: ReadonlyArray<Column> = [
  columnOf("CSV", Csv.format),
  columnOf("TSV", Csv.tsvFormat),
  columnOf("XLSX", Xlsx.format),
  columnOf("DOCX", Docx.format),
  columnOf("PPTX", Pptx.format),
  columnOf("RTF", Rtf.format),
  columnOf("PDF", Pdf.format),
  columnOf("Pandoc", Pandoc.format),
  columnOf("Markdown", Markdown.format),
  columnOf("CommonMark", Markdown.commonmarkFormat),
  columnOf("HTML", Html.format),
  columnOf("EPUB", Epub.format),
  columnOf("Jupyter", Jupyter.format),
  columnOf("Keynote", Keynote.format),
  columnOf("Pages", Pages.format),
  columnOf("Numbers", Numbers.format),
];

/** The facets that stand for one on some kinds of node only. */
const PER_NODE = new Map<Feature, ReadonlyArray<Feature>>([
  ["attr.id", ALL_ID_FEATURES],
  ["attr.style", ALL_STYLE_FEATURES],
  ["attr.keyValue", ALL_KEY_VALUE_FEATURES],
]);

/** Whether `features` include `feature`; for an attribute facet, `"some"` when they allow it on some kinds of node only. */
const allows = (features: ReadonlySet<Feature>, feature: Feature): boolean | "some" =>
  features.has(feature) ||
  ((PER_NODE.get(feature) ?? []).some((candidate) => features.has(candidate)) && "some");

/** The letter for one direction: itself, starred for some nodes only, or nothing. */
const mark = (on: boolean | "some", letter: string): string =>
  on === false ? "" : on === "some" ? `${letter}*` : letter;

/** A format's cell for `feature`: `R` read, `W` written, `*` on some nodes only, `–` neither. */
const cellFor = (column: Column, feature: Feature): string => {
  const direction = (set: Option.Option<ReadonlySet<Feature>>, letter: string) =>
    Option.match(set, { onNone: () => "", onSome: (fs) => mark(allows(fs, feature), letter) });
  const both = `${direction(column.read, "R")}${direction(column.write, "W")}`;
  return both === "" ? "–" : both;
};

/** The table, a row per feature (per-node facets folded into the one they are of). */
const renderMatrix = (): string => {
  const perNode = Array.from(PER_NODE.values()).flat();
  const features = ALL_FEATURES.filter((feature) => !perNode.includes(feature));
  const header = `| Feature | ${COLUMNS.map((column) => column.name).join(" | ")} |`;
  const rule = `| --- |${COLUMNS.map(() => " :-: |").join("")}`;
  const rows = features.map(
    (feature) =>
      `| \`${feature}\` | ${COLUMNS.map((column) => cellFor(column, feature)).join(" | ")} |`,
  );
  return [
    START,
    "",
    "Generated from each format's read and write profiles by `test/integration/feature-matrix.test.ts`; `R` is read, `W` written, `*` on some kinds of node only (an id on a heading, but not on every node), `–` neither.",
    "",
    header,
    rule,
    ...rows,
    "",
    END,
  ].join("\n");
};

/**
 * A table with its layout taken out: the doc's copy is padded by `vp fmt`,
 * so runs of spaces and the dashes of the rule row don't count.
 */
const layoutFree = (table: string): string =>
  table
    .replace(/[ \t]+/g, " ")
    .replace(/:-+:/g, ":-:")
    .replace(/\| -+ \|/g, "| --- |");

/** The doc's current copy of the table, markers included. */
const docMatrix = Effect.fn("docMatrix")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readme = yield* fs.readFileString(
    yield* path.fromFileUrl(new URL("../../packages/core/docs/formats.md", import.meta.url)),
  );

  const from = readme.indexOf(START);
  const to = readme.indexOf(END);
  return from < 0 || to < 0 ? "" : readme.slice(from, to + END.length);
});

layer(NodeServices.layer)((it) => {
  describe("feature × format matrix", () => {
    it.effect("the doc's table is the one the profiles give", () =>
      Effect.gen(function* () {
        const current = yield* docMatrix();
        expect(
          layoutFree(current),
          `paste this into packages/core/docs/formats.md (then vp fmt):\n\n${renderMatrix()}\n`,
        ).toBe(layoutFree(renderMatrix()));
      }),
    );
  });
});
