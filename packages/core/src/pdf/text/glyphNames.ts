/** Glyph names the Adobe Glyph List doesn't have: ZapfDingbats', and the numbered ones some subsetters make up. */

import * as Option from "effect/Option";
import { baseEncoding, glyphToUnicode } from "./encodings.ts";

/** Runs of ZapfDingbats codes and their first character. An earlier run wins over a later one. */
const DINGBAT_RUNS: ReadonlyArray<readonly [first: number, last: number, character: number]> = [
  [0x25, 0x25, 0x260e],
  [0x2a, 0x2a, 0x261b],
  [0x2b, 0x2b, 0x261e],
  [0x48, 0x48, 0x2605],
  [0x6c, 0x6c, 0x25cf],
  [0x6e, 0x6e, 0x25a0],
  [0x73, 0x73, 0x25b2],
  [0x74, 0x74, 0x25bc],
  [0x75, 0x75, 0x25c6],
  [0x77, 0x77, 0x25d7],
  [0xa8, 0xa8, 0x2663],
  [0xa9, 0xa9, 0x2666],
  [0xaa, 0xaa, 0x2665],
  [0xab, 0xab, 0x2660],
  [0xac, 0xb5, 0x2460],
  [0xd5, 0xd5, 0x2192],
  [0xd6, 0xd7, 0x2194],
  [0x21, 0x7e, 0x2701],
  [0x80, 0x8d, 0x2768],
  [0xa1, 0xfe, 0x2761],
];

/** The character of a ZapfDingbats glyph name (`a71`), or of any name {@link glyphToUnicode} knows. */
export const dingbatToUnicode = (name: string): Option.Option<string> => {
  const code = baseEncoding("ZapfDingbatsEncoding").indexOf(name);
  return Option.fromUndefinedOr(
    DINGBAT_RUNS.find(([first, last]) => code >= first && code <= last),
  ).pipe(
    Option.map(([first, , character]) => String.fromCodePoint(character + code - first)),
    Option.orElse(() => glyphToUnicode(name)),
  );
};

const HEXADECIMAL = /^G([0-9A-F]{2})$/;
const DECIMAL = /^[A-Za-z]{1,2}(\d{2,3})$/;
const NUMBERED = /^[A-Za-z]+?(\d[\dA-Fa-f]*|[A-Fa-f][\dA-Fa-f])$/;

/** A code's character in the Windows encoding, a superset of Latin-1. */
const characterAt = (code: number): Option.Option<string> =>
  Option.flatMap(Option.fromUndefinedOr(baseEncoding("WinAnsiEncoding")[code]), glyphToUnicode);

/**
 * The characters of a simple font's glyph names that are only letters and a
 * number, such as `G41`, `C65` or `g12`. The number is a character code if it
 * is the name's own code, or if the numbers of all the font's names can be.
 * Otherwise the names count the glyphs and say nothing, and nor do their codes: `""`.
 * None for a font with other names, whose codes may yet say something.
 */
export const numberedNames = (
  names: ReadonlyArray<string>,
): ((name: string, code: number) => Option.Option<string>) => {
  const unknown = names.filter((name) => name !== ".notdef" && Option.isNone(glyphToUnicode(name)));
  const read = [
    { pattern: HEXADECIMAL, radix: 16 },
    { pattern: DECIMAL, radix: 10 },
  ]
    .map(
      ({ pattern, radix }) =>
        (name = "") =>
          Number.parseInt(pattern.exec(name)?.[1] ?? "", radix),
    )
    .find((codeOf) => unknown.every((name) => codeOf(name) >= 0x20 && codeOf(name) <= 0xff));
  const counted = unknown.every((name) => NUMBERED.test(name));
  return (name, code) => {
    const digits = NUMBERED.exec(name)?.[1] ?? "";
    if (Number.parseInt(digits, 16) === code || Number(digits || Number.NaN) === code)
      return characterAt(code);
    if (read !== undefined) return characterAt(read(name));
    return counted ? Option.some("") : Option.none();
  };
};
