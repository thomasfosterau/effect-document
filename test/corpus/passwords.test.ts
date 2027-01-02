/**
 * Apache POI's password-protected files, as Office wrote them, open with their
 * passwords. Skips when the corpus is not fetched (`vp run corpora:fetch`).
 */
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { describe, expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { makeDocxReader } from "../../packages/core/src/ooxml/docx/index.ts";
import { makeXlsxReader } from "../../packages/core/src/ooxml/xlsx/index.ts";

const POI_COMMIT = "064406bd5a2ac5b7e38f060882ffe4b48cc16615";

layer(NodeServices.layer)((it) => {
  describe("Office's own protected files", () => {
    it.effect.each([
      [
        "document/bug53475-password-is-pass.docx",
        Option.some("pass"),
        "The is a password protected document.",
      ],
      [
        "document/bug53475-password-is-solrcell.docx",
        Option.some("solrcell"),
        "This is password protected Word document.",
      ],
      [
        "spreadsheet/protected_passtika.xlsx",
        Option.some("tika"),
        "This is an Encrypted Excel spreadsheet.",
      ],
      // Office protects a workbook that is only not to be changed with a password it tries by itself
      ["spreadsheet/58616.xlsx", Option.none<string>(), ""],
    ] as const)("%s", ([name, password, text], ctx) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));
        const file = path.join(root, ".corpora/apache-poi", POI_COMMIT, "test-data", name);
        ctx.skip(!(yield* fs.exists(file)));
        const options = { password: Option.map(password, (word) => Redacted.make(word)) };
        const reader = name.endsWith("docx") ? makeDocxReader(options) : makeXlsxReader(options);
        const doc = yield* reader.read(bytes(yield* fs.readFile(file)));
        expect(blocksToText(doc.blocks)).toContain(text);
      }),
    );
  });
});
