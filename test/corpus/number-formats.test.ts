/**
 * Number formats against what Excel displays: Apache POI's format test
 * workbooks list, in each row, a value, a format code and the text the value
 * shows in it. Skips when the corpus is not fetched (`vp run corpora:fetch`).
 */
import * as Option from "effect/Option";
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect } from "vite-plus/test";
import {
  cellAt,
  cellToText,
  displayText,
  Style,
  styledCell,
  type WorksheetRow,
} from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { makeXlsxReader } from "../../packages/core/src/ooxml/xlsx/index.ts";

const POI_COMMIT = "064406bd5a2ac5b7e38f060882ffe4b48cc16615";

const textAt = (row: WorksheetRow, col: number): string =>
  Option.match(cellAt(row, col), { onNone: () => "", onSome: cellToText });

layer(NodeServices.layer)((it) => {
  describe("number formats show what Excel shows", () => {
    it.effect.each([
      ["DateFormatTests.xlsx", 45],
      ["ElapsedFormatTests.xlsx", 50],
      ["FormatChoiceTests.xlsx", 24],
      ["FormatConditionTests.xlsx", 48],
      ["GeneralFormatTests.xlsx", 70],
      ["NumberFormatApproxTests.xlsx", 248],
      ["NumberFormatTests.xlsx", 325],
      ["TextFormatTests.xlsx", 27],
    ] as const)("%s: %i values", ([name, count], ctx) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = path.join(
          yield* path.fromFileUrl(new URL("../../", import.meta.url)),
          ".corpora/apache-poi",
          POI_COMMIT,
          "test-data/spreadsheet",
          name,
        );
        ctx.skip(!(yield* fs.exists(file)));
        const doc = yield* makeXlsxReader({ cellStyles: Option.some(false) }).read(
          bytes(yield* fs.readFile(file)),
        );
        const sheet = doc.blocks.find(
          (block) => Predicate.isTagged(block, "Worksheet") && block.name === "Tests",
        );
        assert(Predicate.isTagged(sheet, "Worksheet"), "expected the sheet of tests");
        const rows = sheet.rows.slice(1).flatMap((row) =>
          Option.toArray(
            Option.map(cellAt(row, 2), (value) => {
              const code = textAt(row, 1);
              const style = Style.make({ numberFormat: Option.some(code) });
              const given = [code, cellToText(value)];
              return {
                expected: [...given, textAt(row, 0)],
                shown: [...given, displayText(styledCell(value, style))],
              };
            }),
          ),
        );
        expect(rows).toHaveLength(count);
        expect(rows.map((row) => row.shown)).toEqual(rows.map((row) => row.expected));
      }),
    );
  });
});
