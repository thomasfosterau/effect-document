/**
 * `narrow` degrades instead of dropping: a grid becomes paragraphs in a
 * target without tables, a horizontal rule a `***` paragraph, an image its alt
 * text and URL; each reported as `converted`.
 */

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { describe, expect, test } from "vite-plus/test";
import { blocksToText, document, Image, para, str } from "@thomasfosterau/effect-document/Document";
import { defineProfile, narrow } from "@thomasfosterau/effect-document/Profile";
import { convert, text } from "@thomasfosterau/effect-document/Io";
import { HorizontalRule } from "@thomasfosterau/effect-document/Document";
import * as Csv from "@thomasfosterau/effect-document/Csv";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";

const Prose = defineProfile("prose", ["block.para", "inline.str", "inline.space"]);

describe("narrow degrades content", () => {
  it.effect("CSV -> RTF keeps the data as a paragraph per row", () =>
    Effect.gen(function* () {
      const { content, loss } = yield* convert({
        from: Csv.format,
        to: Rtf.format,
        input: text("a,b\n1,2\n"),
      });
      const back = yield* Rtf.makeRtfReader().read(content);
      expect(blocksToText(back.blocks)).toBe("a\tb\n1\t2");
      expect(loss.entries.map((entry) => [entry.feature, entry.action])).toEqual([
        ["sheet.worksheet", "converted"],
      ]);
    }),
  );

  test("a horizontal rule becomes a *** paragraph", () => {
    const { document: out, loss } = narrow(document([new HorizontalRule({})]), Prose);
    expect(blocksToText(out.blocks)).toBe("***");
    expect(loss.entries.map((entry) => entry.action)).toEqual(["converted"]);
  });

  test("an image keeps its alt text and URL", () => {
    const image = new Image({ alt: [str("logo")], target: { url: "https://example.com/l.png" } });
    const { document: out } = narrow(document([para([image])]), Prose);
    expect(blocksToText(out.blocks)).toBe("logo (https://example.com/l.png)");
    const bare = new Image({ alt: [], target: { url: "x.png" } });
    expect(blocksToText(narrow(document([para([bare])]), Prose).document.blocks)).toBe("(x.png)");
    expect(out.blocks.every((block) => Predicate.isTagged(block, "Para"))).toBe(true);
  });
});
