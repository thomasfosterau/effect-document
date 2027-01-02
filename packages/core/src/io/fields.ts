/** The instructions of Word's fields, which DOCX and RTF share. */

import * as Option from "effect/Option";
import type { Target } from "../schema/index.ts";

/** A quoted argument (one left open goes on to the end), a switch, or a bare argument. */
const PART = /"([^"\\]*(?:\\[^][^"\\]*)*)(?:"|\\?$)|\\([a-z])|[^\s"]+/gi;

/** An argument's text: in quotes, `\"` and `\\` stand for the second character. */
const unescaped = (text: string): string => text.replace(/\\(["\\])/g, "$1");

/** The switches of a `HYPERLINK` field that have an argument: a bookmark, a screen tip, a frame. */
const WITH_ARGUMENT = ["l", "o", "t"];

/** A field's arguments by the switch they are for, the first of each; "" is for those without one. */
const argumentsOf = (source: string): ReadonlyMap<string, string> => {
  const values = new Map<string, string>();
  let name = "";
  for (const [part, quoted, letter] of source.matchAll(PART)) {
    if (letter !== undefined) {
      const lower = letter.toLowerCase();
      name = WITH_ARGUMENT.includes(lower) ? lower : "";
      continue;
    }
    if (!values.has(name)) values.set(name, quoted === undefined ? part : unescaped(quoted));
    name = "";
  }
  return values;
};

/** Where a `HYPERLINK` field goes: its address, a bookmark there or in this document (`\l`), and its tip (`\o`). */
export const hyperlinkField = (instruction: string): Option.Option<Target> =>
  Option.flatMap(Option.fromNullOr(/^\s*HYPERLINK\b([^]*)$/i.exec(instruction)), ([, source]) => {
    const values = argumentsOf(source ?? "");
    const bookmark = values.get("l") ?? "";
    const url = `${values.get("") ?? ""}${bookmark === "" ? "" : `#${bookmark}`}`;
    const title = Option.filter(Option.fromUndefinedOr(values.get("o")), (tip) => tip !== "");
    return url === "" ? Option.none() : Option.some({ url, title });
  });

/** The address of the picture an `INCLUDEPICTURE` field shows. */
export const pictureField = (instruction: string): Option.Option<string> =>
  Option.flatMap(
    Option.fromNullOr(/^\s*INCLUDEPICTURE\b([^]*)$/i.exec(instruction)),
    ([, source]) =>
      Option.filter(Option.fromUndefinedOr(argumentsOf(source ?? "").get("")), (url) => url !== ""),
  );

/** What a `SYMBOL` field shows: the character with a code, in a font. */
export interface SymbolField {
  readonly code: number;
  /** Its font (`\f`), if it says one. */
  readonly font: Option.Option<string>;
  /** Whether the code is Unicode's (`\u`). */
  readonly isUnicode: boolean;
}

export const symbolField = (instruction: string): Option.Option<SymbolField> =>
  Option.map(
    Option.fromNullOr(/^\s*SYMBOL\s+(0x[0-9a-f]{1,4}|\d{1,5})\b([^]*)$/i.exec(instruction)),
    ([, code, switches = ""]) => ({
      code: Number(code),
      font: Option.fromUndefinedOr(/\\f\s+"?([^"\\]+)/i.exec(switches)?.[1]),
      isUnicode: /\\u\b/i.test(switches),
    }),
  );
