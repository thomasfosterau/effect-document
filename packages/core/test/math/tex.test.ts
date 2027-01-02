import { it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";
import { readTex } from "../../src/math/readTex.ts";
import { writeTex } from "../../src/math/writeTex.ts";

const again = (source: string): string => writeTex(readTex(source));

/** Pieces of TeX, in which every way to break an equation is a few draws away. */
const PIECES = [
  ..."x 1 { } ^ _ ' [ ] ( ) & | % $ ~ = -".split(" "),
  " ",
  "\n",
  ..."\\ \\\\ \\frac \\sqrt \\left( \\right) \\left \\right \\middle| \\mathbf \\hat \\sum \\int".split(
    " ",
  ),
  ..."\\limits \\nolimits \\lim \\foo \\operatorname*{m} \\overset \\underset \\binom \\over".split(
    " ",
  ),
  ..."\\not \\, \\| \\pmod \\text{a} \\mathrm{ab} \\alpha \\underbrace \\substack{a\\\\b}".split(
    " ",
  ),
  ..."\\begin{matrix} \\end{matrix} \\begin{aligned} \\end{aligned} \\begin{cases} \\end{cases}".split(
    " ",
  ),
  "23",
  "\\begin{q}",
  "\\end{q}",
];

describe("TeX mathematics", () => {
  it.each([
    // braces only where they are needed, and the scripts in one order
    ["{x}^{2}_{i} + y_{ij}", "x_i^2+y_{ij}"],
    ["x^\\alpha x' f''^2", "x^{\\alpha}x'f''^2"],
    ["{ab}^2 10^2 {x^2}^3", "{ab}^210^2{x^2}^3"],
    ["\\frac12 {a \\over b} \\dfrac{a}{b}", "\\frac{1}{2}\\frac{a}{b}\\frac{a}{b}"],
    ["{n \\choose k}\\binom nk", "\\binom{n}{k}\\binom{n}{k}"],
    // names run on into letters, but not into digits or signs
    ["\\sin x \\sin 2 \\alpha\\beta", "\\sin x\\sin2\\alpha\\beta"],
    ["\\sum\\limits_i \\int\\limits_i \\int_i", "\\sum_i\\int\\limits_i\\int_i"],
    ["\\operatorname*{arg\\,max}_x", "\\operatorname*{arg\\,max}_x"],
    ["\\mathrm{d}x \\mathrm{if} \\mathbf{\\hat x}", "\\mathrm{d}x\\mathrm{if}\\hat{x}"],
    ["\\not= \\not\\in \\not x", "\\neq\\notin\\not x"],
    // brackets grow only around what is high
    ["\\left(x\\right)\\left(\\frac12\\right)", "(x)\\left(\\frac{1}{2}\\right)"],
    ["\\left.x\\right|_0 \\big(", "\\left.x\\right|_0("],
    ["\\left\\{x\\middle|\\frac12\\right\\}", "\\left\\{x\\middle|\\frac{1}{2}\\right\\}"],
    [
      "\\begin{pmatrix}1&2\\\\[2pt]3\\\\\\end{pmatrix}",
      "\\begin{pmatrix}1 & 2 \\\\ 3\\end{pmatrix}",
    ],
    ["\\begin{cases}x&y\\end{cases}", "\\begin{cases}x & y\\end{cases}"],
    ["\\begin{array}{c|c}1&2\\end{array}", "\\begin{matrix}1 & 2\\end{matrix}"],
    ["\\begin{align*}a&=b\\\\&=c\\end{align*}", "\\begin{aligned}a & =b \\\\  & =c\\end{aligned}"],
    // lines without an environment, and an environment of one
    ["a\\\\b", "\\begin{aligned}a \\\\ b\\end{aligned}"],
    ["\\begin{equation}x\\end{equation}", "x"],
    ["\\text{a\\_b 50\\% }", "\\text{a\\_b 50\\% }"],
    ["x % a note\n + 1", "x+1"],
  ])("%s", (source, expected) => {
    expect(again(source)).toBe(expected);
  });

  it.each([
    "\\foo{a}{b}",
    "\\text{if $x$}",
    "\\begin{tikzpicture}a & b\\end{tikzpicture}",
    "\\tag{1}",
  ])("what is not known stays as it is: %s", (source) => {
    expect(again(source)).toBe(source);
  });

  it.prop(
    "any text reads, and what is written of it reads as the same",
    { pieces: Schema.Array(Schema.Literals(PIECES)).check(Schema.isMaxLength(12)) },
    ({ pieces }) => {
      const once = again(pieces.join(""));
      expect(again(once)).toBe(once);
    },
    { arbitrary: { runs: 1000 } },
  );

  it.each([
    "{",
    "x'",
    "\\left(",
    "\\\\[",
    "\\begin{q}",
    "\\begin{matrix}",
    "\\sqrt[",
    "\\frac",
    "\\foo{",
    "\\not",
    "\\end",
    "\\sum_",
  ])("50,000 of %s read in linear time", (piece) => {
    expect(again(piece.repeat(50_000))).toBeTypeOf("string");
  });
});
