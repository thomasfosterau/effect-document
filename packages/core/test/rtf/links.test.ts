import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import {
  Attributes,
  type Block,
  document,
  Header,
  type Inline,
  inlinesToText,
  Link,
  Para,
  Span,
  str,
  Underline,
} from "@thomasfosterau/effect-document/Document";
import { contentToText, text } from "@thomasfosterau/effect-document/Io";
import { type FeaturesOf, trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type Rtf } from "../../src/rtf/index.ts";

const readBlocks = (body: string) =>
  Effect.map(makeRtfReader().read(text(`{\\rtf1 ${body}}`)), ({ blocks }) => blocks);

/** Inlines as a string: a link as `<url|title:text>`, a bookmark as `[id:text]`, other marks left out. */
const outline = (inlines: ReadonlyArray<Inline>): string =>
  inlines
    .map((inline) => {
      if (Predicate.isTagged(inline, "Link")) {
        const { url, title } = inline.target;
        return `<${url}${Option.match(title, { onNone: () => "", onSome: (tip) => `|${tip}` })}:${outline(inline.content)}>`;
      }
      if (Predicate.isTagged(inline, "Span"))
        return `[${Option.getOrElse(
          Option.flatMap(inline.attr, ({ id }) => id),
          () => "",
        )}:${outline(inline.content)}]`;
      return inlinesToText([inline]);
    })
    .join("");
const outlineBlocks = (blocks: ReadonlyArray<Block>) =>
  blocks.map((block) =>
    Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Header")
      ? outline(block.content)
      : block._tag,
  );
const read = (body: string) => Effect.map(readBlocks(body), outlineBlocks);

const field = (instruction: string, result: string) =>
  `{\\field{\\*\\fldinst{\\b0 ${instruction}}}{\\fldrslt{\\cs12\\ul\\cf2 ${result}}}}`;

const contentOf = (block: Block) =>
  Predicate.isTagged(block, "Para") ? inlinesToText(block.content) : "";
const linkTo = (result: string) => field('HYPERLINK "u"', result);
const start = (name: string) => `{\\*\\bkmkstart ${name}}`;
const end = (name: string) => `{\\*\\bkmkend ${name}}`;
const id = (name: string) => Option.some(Attributes.make({ id: Option.some(name) }));

describe("RTF links: reading", () => {
  it.effect("the address, the bookmark and the tip of a HYPERLINK field", () =>
    Effect.gen(function* () {
      expect(yield* read(`a ${field('HYPERLINK "https://a.test/?q=1"', "b")} c\\par`)).toEqual([
        "a <https://a.test/?q=1:b> c",
      ]);
      expect(yield* read(field('HYPERLINK \\\\l "part"', "b"))).toEqual(["<#part:b>"]);
      expect(
        yield* read(
          field(
            'hyperlink "https://a.test" \\\\l "part" \\\\t "_blank" \\\\o "a \\\\"tip\\\\""',
            "b",
          ),
        ),
      ).toEqual(['<https://a.test#part|a "tip":b>']);
      expect(yield* read(field('HYPERLINK "C:\\\\\\\\dir\\\\\\\\\\u945 ?"', "b"))).toEqual([
        "<C:\\dir\\α:b>",
      ]);
      expect(yield* read(field("HYPERLINK https://a.test", "b"))).toEqual(["<https://a.test:b>"]);
    }),
  );

  it.effect("any other field is its result, and a link in one is a link", () =>
    Effect.gen(function* () {
      const inner = field('HYPERLINK \\\\l "_Toc1"', `one ${field("PAGEREF _Toc1", "7")}`);
      expect(yield* read(`${field("TOC", `${inner}\\par two`)}\\par`)).toEqual([
        "<#_Toc1:one 7>",
        "two",
      ]);
      expect(
        yield* read(`a${field('HYPERLINK "u"', "")}b{\\v ${field('HYPERLINK "u"', "no")}}\\par`),
      ).toEqual(["ab"]);
    }),
  );

  it.effect("a link goes on over paragraphs, and around the text box anchored in it", () =>
    Effect.gen(function* () {
      const box = "{\\shp{\\*\\shpinst{\\shptxt box\\par}}}";
      expect(yield* read(`a${field('HYPERLINK "u"', `b\\par ${box}c`)}d\\par`)).toEqual([
        "a<u:b>",
        "<u:c>d",
        "box",
      ]);
    }),
  );

  it.effect("its underline is its look, unless the text around it has one", () =>
    Effect.gen(function* () {
      const link = field('HYPERLINK "u"', "b");
      expect(yield* readBlocks(`${link}{\\ul ${link}}\\par`)).toEqual([
        new Para({
          content: [
            new Link({ content: [str("b")], target: { url: "u" } }),
            new Link({ content: [new Underline({ content: [str("b")] })], target: { url: "u" } }),
          ],
        }),
      ]);
    }),
  );
});

describe("RTF bookmarks: reading", () => {
  it.effect("a bookmark is a span, and one around a heading its id", () =>
    Effect.gen(function* () {
      expect(yield* read(`a${start("x")}b${end("x")}c\\par`)).toEqual(["a[x:b]c"]);
      const [heading] = yield* readBlocks(
        `\\pard\\outlinelevel0${start("x")}{\\i a}b${end("x")}\\par`,
      );
      expect(heading).toMatchObject({
        _tag: "Header",
        attr: Option.some({ id: Option.some("x") }),
      });
    }),
  );

  it.effect("hidden ones are kept only where a link goes to them", () =>
    Effect.gen(function* () {
      expect(
        yield* read(
          `${start("_GoBack")}a${end("_GoBack")}${start("_Ref1")}b${end("_Ref1")}` +
            `${field('HYPERLINK \\\\l "_Ref1"', "c")}\\par`,
        ),
      ).toEqual(["a[_Ref1:b]<#_Ref1:c>"]);
    }),
  );

  it.effect(
    "those that overlap one another or a link lose the inner one, and none goes past its paragraph",
    () =>
      Effect.gen(function* () {
        expect(yield* read(`${start("x")}a${start("y")}b${end("x")}c${end("y")}\\par`)).toEqual([
          "[x:ab]c",
        ]);
        expect(yield* read(`${start("x")}a${linkTo(`b${end("x")}c`)}\\par`)).toEqual(["a<u:bc>"]);
        expect(yield* read(`${linkTo(`a${start("x")}b`)}c${end("x")}\\par`)).toEqual(["<u:ab>c"]);
        expect(yield* read(`${linkTo(`a${start("x")}b${end("x")}`)}\\par`)).toEqual(["<u:a[x:b]>"]);
        expect(yield* read(`a${start("x")}b\\par c${end("x")}\\par`)).toEqual(["a[x:b]", "c"]);
      }),
  );

  it.effect(
    "any number of them around one another stays within the nesting a document may have",
    () =>
      Effect.gen(function* () {
        const opened = globalThis.Array.from(
          { length: 200 },
          (_, index) => `${start(`x${index}`)}a`,
        );
        const blocks = yield* readBlocks(`${opened.join("")}\\par`);
        expect(blocks.map(contentOf)).toEqual(["a".repeat(200)]);
      }),
  );
});

describe("RTF links: writing", () => {
  it.effect("addresses, tips and ids with characters RTF or a field escapes read back", () =>
    Effect.gen(function* () {
      const blocks = [
        new Header({ level: 1, attr: id("the {x}"), content: [str("a"), str("b")] }),
        new Para({
          content: [
            new Link({
              content: [str("one")],
              target: { url: 'C:\\dir\\"é"\\', title: Option.some('a "tip" \\l "x"') },
            }),
            str(" "),
            new Link({ content: [str("two")], target: { url: "#the {x}" } }),
            str(" "),
            new Span({ attr: id("y"), content: [str("three")] }),
          ],
        }),
      ];
      const doc = trustAs<FeaturesOf<typeof Rtf>>(document(blocks));
      const source = contentToText(yield* makeRtfWriter().write(doc));
      const back = (yield* makeRtfReader().read(text(source))).blocks;
      expect(outlineBlocks(back)).toEqual(outlineBlocks(blocks));
      expect(back[0]).toMatchObject({ attr: id("the {x}") });
    }),
  );
});
