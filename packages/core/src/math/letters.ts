/** Letters that Unicode has in a style of their own, as the letter and its style. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import { type MathStyle, type MathSymbol, symbol } from "./ast.ts";

/** The alphabets from U+1D400, of 52 letters each. */
const LATIN: ReadonlyArray<MathStyle> = [
  "bold",
  "normal",
  "boldItalic",
  "script",
  "script",
  "fraktur",
  "double",
  "fraktur",
  "sans",
  "sans",
  "sans",
  "sans",
  "mono",
];

/** The Greek ones from U+1D6A8, of 58. */
const GREEK: ReadonlyArray<MathStyle> = ["bold", "normal", "boldItalic", "sans", "sans"];

/** The digits from U+1D7CE, of 10. */
const DIGITS: ReadonlyArray<MathStyle> = ["bold", "double", "sans", "sans", "mono"];

/** The last of each Greek alphabet, whose own compatibility forms are other letters. */
const GREEK_VARIANTS = "∂ϵϑϰϕϱϖ";

const older = (
  characters: string,
  letters: string,
  style: MathStyle,
): ReadonlyArray<readonly [string, MathSymbol]> =>
  Array.zipWith(
    Array.fromIterable(characters),
    Array.fromIterable(letters),
    (character, letter) => [character, symbol(letter, style)] as const,
  );

/** Letters that Unicode had before the alphabets, and that are missing in them. */
const OLDER = HashMap.fromIterable<string, MathSymbol>(
  Array.flatten([
    older("ℝℂℕℙℚℤℍ", "RCNPQZH", "double"),
    older("ℬℰℱℋℐℒℳℛℊℴ", "BEFHILMRgo", "script"),
    older("ℭℌℨ", "CHZ", "fraktur"),
    older("ℎ𝚤𝚥", "hıȷ", "normal"),
  ]),
);

/** The letter or digit that a character is in a style of its own, where it is one. */
export const plainLetter = (char: string): Option.Option<MathSymbol> => {
  const known = HashMap.get(OLDER, char);
  if (Option.isSome(known)) return known;
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x1d400 || code > 0x1d7ff) return Option.none();
  const text = char.normalize("NFKC");
  if (code < 0x1d6a8)
    return Option.some(symbol(text, LATIN[Math.floor((code - 0x1d400) / 52)] ?? "normal"));
  if (code >= 0x1d7ce)
    return Option.some(symbol(text, DIGITS[Math.floor((code - 0x1d7ce) / 10)] ?? "normal"));
  const place = code - 0x1d6a8;
  const variant = (place % 58) - 51;
  return Option.some(
    symbol(
      variant < 0 ? text : (GREEK_VARIANTS[variant] ?? text),
      GREEK[Math.floor(place / 58)] ?? "normal",
    ),
  );
};
