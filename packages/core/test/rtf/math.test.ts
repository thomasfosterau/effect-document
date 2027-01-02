import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";
import { text } from "@thomasfosterau/effect-document/Io";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makeRtfReader, makeRtfWriter, type RtfFeature } from "../../src/rtf/index.ts";
import { document, type Inline, Math, Para, str } from "@thomasfosterau/effect-document/Document";

const inline = (tex: string) => new Math({ mathType: "inline", text: tex });
const display = (tex: string) => new Math({ mathType: "display", text: tex });
const para = (...content: ReadonlyArray<Inline>) => [new Para({ content })];

const read = (body: string) =>
  Effect.map(
    makeRtfReader().read(text(`{\\rtf1\\ansi{\\fonttbl{\\f7\\fcharset161 Greek;}}${body}\\par}`)),
    ({ blocks }) => blocks,
  );

const math = (inner: string): string => `{\\mmath{\\*\\moMath ${inner}}}`;

describe("RTF equations", () => {
  it.effect.each<readonly [name: string, body: string, tex: string]>([
    [
      "a run's look is on around it, or in it",
      math(String.raw`{\i\f7 {\mr\mscr0\msty2 x}}{\mr\mscr3\msty0 R}{\mr\mnor  if }`),
      String.raw`x\mathbb{R}\text{ if }`,
    ],
    [
      "bytes are of the font they are in, and the characters after a code are its fallback",
      math(String.raw`{\f7{\mr\msty2 \'f0}}{\uc2{\mr\msty2 \u8734\'81\'87}}`),
      String.raw`\pi\infty`,
    ],
    [
      "a property is a group's text, which may be empty or escaped",
      math(String.raw`{\md{\mdPr{\mbegChr \{}{\mendChr }}{\me{\mr a}}}`),
      String.raw`\left\{a\right.`,
    ],
    [
      "what is deleted or hidden is left out, and a destination in an equation is no part of it",
      math(
        String.raw`{\deleted{\mr a}}{\v{\mr b}}{\*\bkmkstart c}{\mrad{\mradPr{\mdegHide on}{\mctrlPr\i d}}{\mdeg}{\me{\mr e}}}`,
      ),
      String.raw`\sqrt{e}`,
    ],
  ])("%s", ([, body, tex]) =>
    Effect.map(read(`x${body}y`), (blocks) =>
      expect(blocks).toEqual(para(str("x"), inline(tex), str("y"))),
    ),
  );

  it.effect("each equation of a paragraph of them is on a line of its own", () =>
    Effect.map(
      read(
        String.raw`{\mmath{\*\moMathPara{\moMathParaPr{\mjc left}}{\*\moMath{\mr a}}{\*\moMath{\mr b}}}}`,
      ),
      (blocks) => expect(blocks).toEqual(para(display("a"), display("b"))),
    ),
  );

  it.effect("its picture, for apps that show no equations, is not read", () =>
    Effect.map(
      read(String.raw`${math(String.raw`{\mr a}`)}{\mmathPict{\pict\pngblip 89504e47}}`),
      (blocks) => expect(blocks).toEqual(para(inline("a"))),
    ),
  );

  it.effect("equations read back as they were written", () =>
    Effect.gen(function* () {
      const blocks = para(
        str("For "),
        inline(String.raw`\{x\}\in\mathbb{R}`),
        display(
          String.raw`\sum_{i=1}^n\frac{x_i}{\sqrt[3]{2}}=\left\{\begin{aligned}\alpha, & x>0 \\ 0\end{aligned}\right.`,
        ),
        inline(String.raw`\int f\,\mathrm{d}x\text{ if }\overline{\mathbf{A}}\neq\foo`),
      );
      const written = yield* makeRtfWriter().write(trustAs<RtfFeature>(document(blocks)));
      const again = yield* makeRtfReader().read(written);
      expect(again.blocks).toEqual(blocks);
    }),
  );
});
