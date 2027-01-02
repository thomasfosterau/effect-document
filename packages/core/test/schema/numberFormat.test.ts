import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { describe, expect, test } from "vite-plus/test";
import {
  cell,
  displayText,
  numberFormatter,
  Style,
  styledCell,
} from "@thomasfosterau/effect-document/Document";

// oxlint-disable-next-line effect/use-clock-service -- a fixed date
const date = (iso: string) => cell.date(DateTime.makeUnsafe(iso));

// what Excel displays; `test/corpus/number-formats.test.ts` holds many more
describe("numberFormatter", () => {
  test.each([
    // binary fractions round as the decimals they stand for
    ["0.00", 1.005, "1.01"],
    ["General", 0.1 + 0.2, "0.3"],
    ["General", 123456789012, "1.23457E+11"],
    ["General", 0.00001234, "0.00001234"],
    ["General", 0.0000123456789, "1.23457E-05"],
    ["", -5, "-5"],
    ["0%", 0.256, "26%"],
    ["#,##0,", 1234567, "1,235"],
    ['0.0,,"M"', 1234567, "1.2M"],
    ["#,##0.00", 1e20, "100,000,000,000,000,000,000.00"],
    ["0,000", 7, "0,007"],
    ["(000) 000-0000", 5551234567, "(555) 123-4567"],
    ["[$€-407] #,##0.00", 1234.5, "€ 1,234.50"],
    // sections: positive, negative, zero and text
    ["#,##0_);[Red](#,##0);-", 1234, "1,234 "],
    ["#,##0_);[Red](#,##0);-", -1234, "(1,234)"],
    ["#,##0_);[Red](#,##0);-", 0, "-"],
    ['0;-0;0;"<"@">"', "x", "<x>"],
    ["0.00", "x", "x"],
    [";;;", 5, ""],
    ['[<1]"low";[>=10]"high";0', 5, "5"],
    ['[<1]"low";[>=10]"high";0', 12, "high"],
    ["[<1]0;[>10]0", 5, "########"],
    ["0.00E+00", 9.999, "1.00E+01"],
    ["0.0E-0", 0.0012, "1.2E-3"],
    ["##0.0E+0", 12345, "12.3E+3"],
    ["##0.0E+0", 999.96, "1.0E+3"],
    ["# ?/?", 0.5, " 1/2"],
    ["# ?/?", 2.99, "3    "],
    ["# ??/??", 1.5, "1  1/2 "],
    ["# ??/??", 1.1414, "1 14/99"],
    ["# ??/16", 1.3, "1  5/16"],
    ["?/?", 1.5, "3/2"],
    // dates: 2 January 2024 is day 45293
    ["dddd d mmmm yyyy", 45293, "Tuesday 2 January 2024"],
    ["h:mm AM/PM", 45293, "12:00 AM"],
    ["h:mm a/p", 0.75, "6:00 p"],
    ["mm:ss.00", 0.0007, "01:00.48"],
    ["h:mm:ss", 0.999999, "0:00:00"],
    ["[h]:mm", 1.5, "36:00"],
    ["[h]:mm", -0.5, "-12:00"],
    ["d/m/yyyy", 60, "29/2/1900"],
    ["d/m/yyyy", 0, "0/1/1900"],
    ["d/m/yyyy", -1, "########"],
    ["yyyy", 3e6, "########"],
    ["0.0", Number.NaN, "NaN"],
  ])("%s of %s is %s", (code, value, text) => {
    expect(numberFormatter(code)(value)).toBe(text);
  });

  test("takes any code without failing", () => {
    const pieces = [
      "0",
      "#",
      "?",
      ".",
      ",",
      "%",
      "/",
      "E+",
      ";",
      "@",
      "[h]",
      "[<5]",
      "[",
      '"',
      "\\",
      "_",
      "*",
      "m",
      "s",
      "AM/PM",
      "1",
      "General",
      " ",
    ];
    // a Lehmer generator, so the codes are the same on every run
    let seed = 7;
    const next = (count: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % count;
    };
    const values = [0, 1, -1, 0.5, 1e-300, 1.7976931348623157e308, 45293.6, "x"];
    const texts = Array.from({ length: 4000 }, () => {
      const code = Array.from({ length: next(9) }, () => pieces[next(pieces.length)]).join("");
      return values.map(numberFormatter(code));
    });
    expect(texts.flat().filter((text) => /undefined|NaN|Infinity/.test(text))).toEqual([]);
  });
});

test("displayText shows a cell as its format does", () => {
  const percent = Style.make({ numberFormat: Option.some("0.0%") });
  expect(
    [
      styledCell(0.256, percent),
      styledCell(cell.formula("A1", 0.5), percent),
      cell.formula("A1"),
      cell.formula("A1", true),
      cell.formula("A1", cell.error("#N/A")),
      cell.boolean(true),
      cell.number(0.1 + 0.2),
      date("2024-01-02"),
      date("2024-01-02T03:04:05Z"),
      date("2024-01-02T03:04:05.678Z"),
      cell.blank(),
    ].map(displayText),
  ).toEqual([
    "25.6%",
    "50.0%",
    "",
    "TRUE",
    "#N/A",
    "TRUE",
    "0.3",
    "2024-01-02",
    "2024-01-02 03:04:05",
    "2024-01-02 03:04:05.678",
    "",
  ]);
});
