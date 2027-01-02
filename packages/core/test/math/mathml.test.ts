import { it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";
import { Math as Equation } from "@thomasfosterau/effect-document/Document";
import type { MathElement } from "../../src/math/element.ts";
import { readMathml } from "../../src/math/readMathml.ts";
import { readTex } from "../../src/math/readTex.ts";
import { mathmlOf } from "../../src/math/writeMathml.ts";
import { writeTex } from "../../src/math/writeTex.ts";

const again = (source: string): string => writeTex(readTex(source));

const written = (text: string): MathElement =>
  mathmlOf(new Equation({ mathType: "display", text }));

const withoutTex = (el: MathElement): MathElement => ({
  ...el,
  children: el.children.filter(({ name }) => name !== "annotation").map(withoutTex),
});

/** TeX as it comes back from its MathML alone. */
const through = (source: string): string => writeTex(readMathml(withoutTex(written(source))));

describe("MathML", () => {
  it.each([
    "x^2+y_{i_j}^{k}=12.5",
    "\\frac{a}{b+c}\\binom{n}{k}",
    "\\sum_{i=0}^n\\int_0^\\infty\\iint\\limits_D",
    "\\sqrt{2}+\\sqrt[3]{x}",
    "\\left(\\frac{1}{2}\\right)+(a)+(b)",
    "\\left\\{\\frac{1}{2}\\right.\\left.\\frac{a}{b}\\right|_0",
    "\\left\\{x\\middle|\\frac{1}{2}\\right\\}",
    "\\sin x+\\cos(y)+\\lim_{x\\to0}f",
    "\\hat{x}\\vec{v}\\bar{z}\\overline{ab}\\underline{d}\\boxed{E}",
    "\\overbrace{a+b}^{n}\\underbrace{a+b}_{n}",
    "\\begin{pmatrix}a & b \\\\ c & d\\end{pmatrix}\\begin{vmatrix}a\\end{vmatrix}",
    "\\begin{cases}x & \\text{if }y \\\\ 0\\end{cases}",
    "\\begin{aligned}a & =b \\\\ c & =d\\end{aligned}",
    "\\mathbb{R}\\mathcal{L}\\mathfrak{g}\\mathbf{v}\\mathrm{d}\\mathsf{T}\\mathtt{t}",
    "\\Gamma\\alpha\\leq\\neq\\in\\notin",
    "f'(x)+f''^2+y'_1",
    "a\\quad b\\,c\\;d",
    "{}_aX^b\\overset{!}{=}\\underset{x}{A}",
  ])("has all that %s says", (source) => expect(through(source)).toBe(again(source)));

  it.prop(
    "any text is TeX that is kept, in elements that reading bounds",
    { text: Schema.String },
    ({ text }) => {
      const [semantics] = written(text).children;
      expect(semantics?.children.at(-1)?.text).toBe(text);
      expect(through(through(text))).toBeTypeOf("string");
    },
    { arbitrary: { runs: 300 } },
  );
});
