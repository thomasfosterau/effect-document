/** The classes of character that Markdown distinguishes, by code unit or code point. */

export const Tab = 0x09;
export const Newline = 0x0a;
export const Return = 0x0d;
export const Space = 0x20;
export const Bang = 0x21;
export const Hash = 0x23;
export const Dollar = 0x24;
export const Ampersand = 0x26;
export const ParenOpen = 0x28;
export const ParenClose = 0x29;
export const Star = 0x2a;
export const Plus = 0x2b;
export const Minus = 0x2d;
export const Dot = 0x2e;
export const Slash = 0x2f;
const Colon = 0x3a;
export const Semicolon = 0x3b;
export const Less = 0x3c;
export const Equals = 0x3d;
export const Greater = 0x3e;
export const At = 0x40;
export const BracketOpen = 0x5b;
export const Backslash = 0x5c;
export const BracketClose = 0x5d;
export const Caret = 0x5e;
export const Underscore = 0x5f;
export const Backtick = 0x60;
export const Pipe = 0x7c;
export const Tilde = 0x7e;

export const isAsciiPunctuation = (code: number): boolean =>
  (code >= 0x21 && code <= 0x2f) ||
  (code >= 0x3a && code <= 0x40) ||
  (code >= 0x5b && code <= 0x60) ||
  (code >= 0x7b && code <= 0x7e);

export const isDigit = (code: number): boolean => code >= 0x30 && code <= 0x39;

export const isAlpha = (code: number): boolean =>
  (code >= 0x61 && code <= 0x7a) || (code >= 0x41 && code <= 0x5a);

export const isAlphanumeric = (code: number): boolean => isAlpha(code) || isDigit(code);

const otherPunctuation = /^[\p{P}\p{S}]$/u;
const otherWhitespace = /^\p{Zs}$/u;

export const isPunctuation = (code: number): boolean =>
  code < 0x80 ? isAsciiPunctuation(code) : otherPunctuation.test(String.fromCodePoint(code));

export const isWhitespace = (code: number): boolean =>
  code < 0x80
    ? code === Space || (code >= Tab && code <= Return && code !== 0x0b)
    : otherWhitespace.test(String.fromCodePoint(code));

/** The code point that ends at `offset`; a newline at the start of the text. */
export const codePointBefore = (text: string, offset: number): number => {
  if (offset === 0) return Newline;
  const unit = text.charCodeAt(offset - 1);
  if (unit < 0xdc00 || unit > 0xdfff || offset === 1) return unit;
  const point = text.codePointAt(offset - 2);
  return point !== undefined && point > 0xffff ? point : unit;
};

/** The code point at `offset`; a newline at the end of the text. */
export const codePointAfter = (text: string, offset: number): number =>
  text.codePointAt(offset) ?? Newline;

/** Where the next `$$` that isn't escaped starts, before `end`; -1 if there is none. */
export const findDollars = (text: string, start: number, end: number): number => {
  for (let pos = start; pos < end - 1; pos++) {
    const code = text.charCodeAt(pos);
    if (code === Backslash) pos++;
    else if (code === Dollar && text.charCodeAt(pos + 1) === Dollar) return pos;
  }
  return -1;
};

/** Whether the character at `offset` follows an odd number of backslashes, none of them before `start`. */
export const isEscaped = (text: string, start: number, offset: number): boolean => {
  let pos = offset;
  while (pos > start && text.charCodeAt(pos - 1) === Backslash) pos--;
  return (offset - pos) % 2 === 1;
};

/** A space or a tab. */
export const isBlank = (code: number): boolean => code === Space || code === Tab;

export const isLineEnding = (code: number): boolean => code === Newline || code === Return;

/** Whether a list item may start with `code`. */
export const isListMarker = (code: number): boolean =>
  code === Minus || code === Plus || code === Star || isDigit(code);

/** Whether a table's delimiter row may start with `code`. */
export const isDelimiterRow = (code: number): boolean =>
  code === Pipe || code === Colon || code === Minus;
