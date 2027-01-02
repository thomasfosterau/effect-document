import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";
import { document, type Meta, para, str } from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type RtfFeature } from "../../src/rtf/index.ts";

const metaOf = (source: string) =>
  Effect.map(makeRtfReader().read(text(source)), ({ meta }) => meta);

const withMeta = (meta: Meta) => trustAs<RtfFeature>(document([para([str("a")])], meta));

const createdOf = (words: string) =>
  Effect.map(metaOf(`{\\rtf1{\\info{\\creatim${words}}}}`), ({ created }) => created);

describe("RTF document properties", () => {
  it.effect("are read with the keys of the other formats, and no others", () =>
    Effect.gen(function* () {
      const info =
        "{\\info{\\title A {\\b B}\\{\\u233?\\'e9\\rquote\\}}{\\author}{\\operator Me}{\\doccomm one\\line two\\'0d\\'0athree}" +
        "{\\creatim\\yr2024\\mo5\\dy6\\hr7\\min8}{\\revtim\\yr2024\\mo5\\dy6\\hr7\\min8\\sec9}{\\printim\\yr2020}" +
        "\\version3\\nofpages1{\\*\\company C}{\\manager M}}";
      expect(
        yield* metaOf(`{\\rtf1\\ansi{\\*\\generator Word 16.0;}${info}{\\title body}text}`),
      ).toEqual({
        creator: "Word 16.0",
        title: "A B{éé’}",
        lastModifiedBy: "Me",
        description: "one\ntwo\nthree",
        revision: "3",
        created: "2024-05-06T07:08Z",
        modified: "2024-05-06T07:08:09Z",
      });
    }),
  );

  it.effect("times are as precise as they are given, and none when they can't be", () =>
    Effect.gen(function* () {
      expect(yield* createdOf("\\yr2024")).toBe("2024");
      expect(yield* createdOf("\\yr2024\\mo5\\dy0\\hr3")).toBe("2024-05");
      expect(yield* createdOf("\\yr2024\\mo5\\dy6")).toBe("2024-05-06");
      expect(yield* createdOf("\\yr2024\\mo5\\dy6\\min7")).toBe("2024-05-06T00:07Z");
      expect(yield* createdOf("\\yr0\\mo0\\dy0\\hr0\\min0")).toBeUndefined();
      expect(yield* createdOf("\\yr2024\\mo13\\dy6")).toBeUndefined();
    }),
  );

  it.effect("double-byte text goes through the code page, in escapes or as it is", () =>
    Effect.gen(function* () {
      const source = "{\\rtf1\\ansicpg932{\\info{\\title \x93\xfa\\'96\\'7b \\'83e}{\\subject x}}}";
      const input = bytes(Uint8Array.from(source, (character) => character.charCodeAt(0)));
      expect((yield* makeRtfReader().read(input)).meta).toEqual({ title: "日本 テ", subject: "x" });
    }),
  );

  it.effect("the last of a property's texts is kept: its Unicode twin", () =>
    Effect.gen(function* () {
      expect(
        yield* metaOf("{\\rtf1{\\info{\\upr{\\title ?}{\\*\\ud{\\title \\u26085?\\u26412?}}}}}"),
      ).toEqual({ title: "日本" });
    }),
  );

  it.effect("round-trip, and a date that is none is reported", () =>
    Effect.gen(function* () {
      const meta = {
        title: "A {title}; é",
        subject: "S",
        author: "Å",
        lastModifiedBy: "B",
        keywords: "x, y",
        description: "one\ntwo",
        category: "C",
        creator: "effect",
        revision: "7",
        created: "2024-05-06",
        modified: "2024-05-06T07:08:09Z",
      };
      const back = yield* makeRtfReader().read(yield* makeRtfWriter().write(withMeta(meta)));
      expect(back.meta).toEqual(meta);

      const [out, notes] = yield* collectDiagnostics(
        makeRtfWriter().write(
          withMeta({
            created: "yesterday",
            modified: "2024-05-06T07:08+10:00",
            revision: "b",
            n: 1,
          }),
        ),
      );
      expect(contentToText(out)).toContain("{\\info{\\revtim\\yr2024\\mo5\\dy5\\hr21\\min8}}");
      expect(notes.map(({ code, path }) => [code, path])).toEqual([
        ["rtf.metadataSkipped", ["meta", "created"]],
      ]);
    }),
  );
});
