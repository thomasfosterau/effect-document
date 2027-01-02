import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  type Block,
  BulletList,
  document,
  Emph,
  Header,
  Note,
  Para,
  Plain,
  str,
  Strong,
  Table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { collectDiagnostics, text } from "@thomasfosterau/effect-document/Io";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type Rtf } from "../../src/rtf/index.ts";

const readRtf = (body: string) => makeRtfReader().read(text(`{\\rtf1 ${body}}`));
const readBlocks = (body: string) => Effect.map(readRtf(body), ({ blocks }) => blocks);
const para = (...content: ConstructorParameters<typeof Para>[0]["content"]) =>
  new Para({ content });
const note = (...content: ReadonlyArray<Block>) => new Note({ content });

describe("RTF notes: reading", () => {
  it.effect("a note is where its text is anchored, without its number", () =>
    Effect.gen(function* () {
      expect(
        yield* readBlocks(
          "{\\b a{\\super\\chftn{\\footnote\\pard\\plain {\\super\\chftn } one {\\i two}\\par three}}} b\\par c\\par",
        ),
      ).toEqual([
        para(
          new Strong({ content: [str("a")] }),
          note(para(str("one "), new Emph({ content: [str("two")] })), para(str("three"))),
          str(" b"),
        ),
        para(str("c")),
      ]);
      // a mark that is no number is text of the note, and only its own space is no part of it
      expect(yield* readBlocks("a*{\\footnote * b}{\\footnote\\chftn\\tab  c}\\par")).toEqual([
        para(str("a*"), note(para(str("* b"))), note(para(str(" c")))),
      ]);
    }),
  );

  it.effect("the paragraph, list and table around a note go on after it", () =>
    Effect.gen(function* () {
      expect(
        yield* readBlocks(
          "\\trowd\\cellx1000\\cellx2000\\pard\\intbl a{\\footnote\\pard\\qc n\\par}\\cell b\\cell\\row\\pard" +
            "{\\*\\pn\\pnlvlblt}{\\footnote m}c\\par",
        ),
      ).toMatchObject([
        {
          _tag: "Table",
          body: [
            {
              cells: [
                { content: [para(str("a"), note(para(str("n"))))] },
                { content: [para(str("b"))] },
              ],
            },
          ],
        },
        { _tag: "BulletList", items: [[new Plain({ content: [note(para(str("m"))), str("c")] })]] },
      ]);
    }),
  );

  it.effect(
    "one in a hidden group or without text is none, and one in another follows its paragraph",
    () =>
      Effect.gen(function* () {
        expect(yield* readBlocks("a{\\v {\\footnote no}}{\\footnote\\chftn }b\\par")).toEqual([
          para(str("a"), str("b")),
        ]);
        expect(yield* readBlocks("a{\\footnote b{\\footnote c}d}\\par")).toEqual([
          para(str("a"), note(para(str("b"), str("d")), para(str("c")))),
        ]);
      }),
  );

  it.effect("an endnote is read as a note, and reported", () =>
    Effect.gen(function* () {
      const [doc, found] = yield* collectDiagnostics(readRtf("a{\\footnote\\ftnalt b}\\par"));
      expect(doc.blocks).toEqual([para(str("a"), note(para(str("b"))))]);
      expect(found.map(({ code, detail }) => [code, detail])).toEqual([
        ["rtf.endnotes", "1 endnote(s) read as notes, which are written as footnotes"],
      ]);
    }),
  );
});

describe("RTF notes: writing", () => {
  it.effect("notes that start or end with a list, a table or a space read back", () =>
    Effect.gen(function* () {
      const list = new BulletList({ items: [[new Plain({ content: [str("x")] })], []] });
      const foot = new TableRow({ cells: [new TableCell({ content: [para(str("y"))] })] });
      const table = new Table({ colSpecs: [], head: [], body: [foot], foot: [foot] });
      const blocks = [
        new Header({
          level: 1,
          content: [str("a"), note(list), note(table), note(para(str(" z")), list)],
        }),
      ];
      const doc = trustAs<FeaturesOf<typeof Rtf>>(document(blocks));
      const [content, found] = yield* collectDiagnostics(makeRtfWriter().write(doc));
      // a table in a note is counted with the others
      expect(found.map(({ code }) => code)).toEqual(["rtf.tableFoot"]);
      const back = yield* makeRtfReader().read(content);
      expect(back.blocks).toMatchObject([
        {
          _tag: "Header",
          attr: Option.none(),
          content: [
            str("a"),
            {
              content: [
                { _tag: "BulletList", items: [[new Plain({ content: [str("x")] })], [{}]] },
              ],
            },
            { content: [{ _tag: "Table", body: [{}, {}] }] },
            { content: [para(str(" z")), { _tag: "BulletList", items: [[{}], [{}]] }] },
          ],
        },
      ]);
    }),
  );
});
