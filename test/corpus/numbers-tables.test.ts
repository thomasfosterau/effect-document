/**
 * Numbers tables in numbers-parser's test documents, against what
 * numbers-parser 4.23.2 reads from them. Between them they keep merges in each
 * of the three layouts Numbers has used. Skips when the corpus is not fetched
 * (`vp run corpora:fetch`).
 */
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { describe, expect } from "vite-plus/test";
import { rowEntries, rowsOf } from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import * as Numbers from "@thomasfosterau/effect-document/Numbers";

const COMMIT = "a6affe5599c8373f575192ac5777d0c6426da696";

/** Each document's worksheets: name, number of cells, and merges as `[fromRow, fromCol, toRow, toCol]`. */
const EXPECTED = [
  ["issue-18.numbers", [["Sheet 1", 14, [[2, 1, 2, 3]]]]],
  [
    "test-4.numbers",
    [
      ["ZZZ_Sheet_1::ZZZ_Table_1", 8, [[1, 0, 1, 1]]],
      ["ZZZ_Sheet_1::ZZZ_Table_2", 20, []],
    ],
  ],
  // a shared document, with its log of operations
  ["issue-32.numbers", [["Sheet 1", 20, []]]],
  [
    "issue-102-v15.1.numbers",
    [
      [
        "Cats",
        32,
        [
          [0, 2, 0, 9],
          [2, 0, 5, 0],
          [6, 0, 6, 1],
          [6, 2, 6, 10],
        ],
      ],
    ],
  ],
] as const;

layer(NodeServices.layer)((it) => {
  describe("Numbers tables in real documents", () => {
    it.effect.each(EXPECTED)("%s", ([name, expected], ctx) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = path.join(
          yield* path.fromFileUrl(new URL("../../", import.meta.url)),
          ".corpora/numbers-parser",
          COMMIT,
          "tests/data",
          name,
        );
        ctx.skip(!(yield* fs.exists(file)));
        const doc = yield* Numbers.makeNumbersReader().read(bytes(yield* fs.readFile(file)));
        const sheets = doc.blocks.flatMap((block) =>
          Predicate.isTagged(block, "Worksheet")
            ? [
                [
                  block.name,
                  rowsOf(block).reduce(
                    (accumulated, row) => accumulated + rowEntries(row).length,
                    0,
                  ),
                  block.merges
                    .map((merge) => [merge.fromRow, merge.fromCol, merge.toRow, merge.toCol])
                    .toSorted(([r1 = 0, c1 = 0], [r2 = 0, c2 = 0]) => r1 - r2 || c1 - c2),
                ],
              ]
            : [],
        );
        expect(sheets).toEqual(expected);
      }),
    );
  });
});
