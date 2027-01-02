/** The equations of Word and PowerPoint, as XML. */

import { type MathElement } from "../../math/element.ts";
import { officeEquation } from "../../math/writeOffice.ts";
import type { Math as Equation } from "../../schema/index.ts";
import { escapeAttr, escapeXml } from "./xml.ts";

export const NS_MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";

/** An element as XML, whose runs also have the properties `runProperties` of the format that it is in. */
export const mathXml = (
  { name, attrs, children, text }: MathElement,
  runProperties: string,
): string => {
  const value = attrs["val"] === undefined ? "" : ` m:val="${escapeAttr(attrs["val"])}"`;
  if (name === "t") return `<m:t xml:space="preserve">${escapeXml(text)}</m:t>`;
  // a run's own properties come before the format's
  const content = children
    .map(
      (child) =>
        (name === "r" && child.name === "t" ? runProperties : "") + mathXml(child, runProperties),
    )
    .join("");
  return content === "" ? `<m:${name}${value}/>` : `<m:${name}${value}>${content}</m:${name}>`;
};

/** An equation, an `m:oMathPara` where it is on a line of its own, or nothing for an empty one. */
export const equationXml = (equation: Equation, runProperties: string): string =>
  officeEquation(equation)
    .map((el) => mathXml(el, runProperties))
    .join("");
