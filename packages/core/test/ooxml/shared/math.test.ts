import { it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { describe, expect } from "vite-plus/test";
import { readTex } from "../../../src/math/readTex.ts";
import { writeTex } from "../../../src/math/writeTex.ts";
import { readMath } from "../../../src/math/readOffice.ts";
import { officeMath } from "../../../src/math/writeOffice.ts";
import { mathXml, NS_MATH } from "../../../src/ooxml/shared/mathXml.ts";
import { parseXml } from "../../../src/ooxml/shared/xml.ts";

/** The TeX of Office Math. */
const tex = (inner: string): string =>
  writeTex(readMath(parseXml(`<m:oMath xmlns:m="${NS_MATH}">${inner}</m:oMath>`)));

const run = (text: string, properties = ""): string =>
  `<m:r><m:rPr>${properties}</m:rPr><m:t>${text}</m:t></m:r>`;

/** TeX in the form that the package writes, each with a place for another. */
const SHAPES = [
  (inner: string) => `x+${inner}`,
  (inner: string) => `\\frac{${inner}}{2}`,
  (inner: string) => `\\sfrac{1}{${inner}}`,
  (inner: string) => `{${inner}}_i^{2n}`,
  (inner: string) => `{}_a^b${inner}`,
  (inner: string) => `\\sum_{i=1}^{${inner}}${inner}=0`,
  (inner: string) => `(\\int\\limits_D${inner})`,
  (inner: string) => `\\prod${inner}`,
  (inner: string) => `\\lim_{x\\to0}${inner}`,
  (inner: string) => `\\operatorname*{argmax}_x(${inner})-1`,
  (inner: string) => `\\operatorname{foo}`.concat(inner),
  (inner: string) => `\\sqrt[3]{${inner}}\\sqrt{${inner}}`,
  (inner: string) => `\\left\\{x\\middle|${inner}\\right.`,
  (inner: string) => `\\begin{pmatrix}1&${inner}\\\\3\\end{pmatrix}`,
  (inner: string) => `\\begin{cases}${inner}&x>0\\end{cases}`,
  (inner: string) => `\\begin{aligned}a&=${inner}\\\\&=c\\end{aligned}`,
  (inner: string) => `\\widehat{${inner}}\\overline{${inner}}\\boxed{${inner}}`,
  (inner: string) => `\\underbrace{${inner}}_n\\overbrace{${inner}}^n`,
  (inner: string) => `\\underset{a}{\\overset{${inner}}{=}}`,
  (inner: string) => `\\binom{n}{${inner}}\\text{ if }\\foo{x}\\,\\&`,
  (inner: string) => `\\mathbf{v}\\mathbb{R}\\mathrm{d}\\Gamma'\\not x${inner}`,
];

describe("Office Math", () => {
  it.prop(
    "what is written of TeX reads back as it",
    {
      shapes: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20 }))).check(
        Schema.isMaxLength(5),
      ),
    },
    ({ shapes }) => {
      const source = shapes.reduce((inner, index) => SHAPES[index]?.(inner) ?? inner, "y");
      const inner = mathXml(officeMath(readTex(source)), "").replace(
        /^<m:oMath>|<\/m:oMath>$/g,
        "",
      );
      expect(tex(inner)).toBe(writeTex(readTex(source)));
    },
    { arbitrary: { runs: 300 } },
  );

  it.each([
    [
      "nothing said of an n-ary operator is an integral",
      `<m:nary><m:e>${run("x")}</m:e></m:nary>`,
      "\\int x",
    ],
    ["brackets are round", `<m:d><m:e>${run("x")}</m:e><m:e>${run("y")}</m:e></m:d>`, "(x|y)"],
    ["an accent is a hat", `<m:acc><m:e>${run("x")}</m:e></m:acc>`, "\\hat{x}"],
    ["a bar is under", `<m:bar><m:e>${run("x")}</m:e></m:bar>`, "\\underline{x}"],
    ["and so is a brace", `<m:groupChr><m:e>${run("x")}</m:e></m:groupChr>`, "\\underbrace{x}"],
  ])("%s", (_, xml, expected) => {
    expect(tex(xml)).toBe(expected);
  });

  it.each([
    [
      "letters in alphabets of their own",
      run("𝑥𝐱𝔤ℝℎ𝜖𝟐"),
      "x\\mathbf{x}\\mathfrak{g}\\mathbb{R}h\\epsilon\\mathbf{2}",
    ],
    ["upright names of functions", run("sin x", '<m:sty m:val="p"/>'), "\\sin\\ \\mathrm{x}"],
    ["spaces typed beside signs", run("a = b"), "a=b"],
    ["words", run("if x", "<m:nor/>"), "\\text{if x}"],
    [
      "a name that is not upright",
      `<m:func><m:fName>${run("cos")}</m:fName><m:e>${run("x")}</m:e></m:func>`,
      "\\cos x",
    ],
    [
      "a fraction on one line",
      `<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${run("a+b")}</m:num><m:den>${run("c")}</m:den></m:f>`,
      "(a+b)/c",
    ],
    ["tracked deletions", `${run("a")}<m:del>${run("b")}</m:del><m:ins>${run("c")}</m:ins>`, "ac"],
    [
      "what is only measured",
      `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr><m:e>${run("b")}</m:e></m:phant>`,
      "",
    ],
    [
      "letters for brackets",
      `<m:d><m:dPr><m:begChr m:val="a"/></m:dPr><m:e>${run("x")}</m:e></m:d>`,
      "ax)",
    ],
  ])("%s", (_, xml, expected) => {
    expect(tex(xml)).toBe(expected);
  });

  it("keeps the text of what nests too deep", () => {
    const [open, close] = ["<m:box><m:e>", "</m:e></m:box>"];
    expect(tex(open.repeat(200) + run("x") + close.repeat(200))).toBe("\\text{x}");
  });
});
