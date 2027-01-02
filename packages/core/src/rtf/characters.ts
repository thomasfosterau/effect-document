/** The character formatting of RTF text: its control words, and the inlines it is. */

import * as Record from "effect/Record";
import {
  Emph,
  type Inline,
  SmallCaps,
  str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Underline,
} from "../schema/index.ts";

/** What text looks like, as far as the schema has nodes for it. */
export interface Look {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  smallCaps: boolean;
  /** 1 for superscript (`\super`), -1 for subscript (`\sub`). */
  script: -1 | 0 | 1;
}

/** The formatting control words have set, from which the look of text follows. */
export interface CharacterFormat extends Look {
  /** How far the text is above the line (`\upN`, `\dnN`), and its size (`\fsN`), in half-points. */
  raise: number;
  size: number;
}

export const plainLook: Look = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  smallCaps: false,
  script: 0,
};

export const plainFormat: CharacterFormat = { ...plainLook, raise: 0, size: 24 };

/** The least part of its size that raised or lowered text is moved by to be a superscript or subscript: less only adjusts where it is. */
const LEAST_RAISE = 0.2;

/** The look of text with `format`, without what the heading style `style` it is in gives it. */
export const lookOf = (format: CharacterFormat, style: Look): Look => {
  const isMoved = Math.abs(format.raise) >= format.size * LEAST_RAISE;
  return {
    bold: format.bold && !style.bold,
    italic: format.italic && !style.italic,
    underline: format.underline && !style.underline,
    strike: format.strike,
    smallCaps: format.smallCaps && !style.smallCaps,
    script:
      format.script === 0 && isMoved && format.raise !== 0
        ? format.raise > 0
          ? 1
          : -1
        : format.script,
  };
};

export const sameLook = (left: Look, right: Look): boolean =>
  left.bold === right.bold &&
  left.italic === right.italic &&
  left.underline === right.underline &&
  left.strike === right.strike &&
  left.smallCaps === right.smallCaps &&
  left.script === right.script;

export const styledText = (text: string, look: Look): Inline => {
  // a lone surrogate from an unpaired `\uN` becomes U+FFFD
  let node: Inline = str(text.toWellFormed());
  if (look.smallCaps) node = new SmallCaps({ content: [node] });
  if (look.script > 0) node = new Superscript({ content: [node] });
  if (look.script < 0) node = new Subscript({ content: [node] });
  if (look.italic) node = new Emph({ content: [node] });
  if (look.bold) node = new Strong({ content: [node] });
  if (look.underline) node = new Underline({ content: [node] });
  if (look.strike) node = new Strikeout({ content: [node] });
  return node;
};

type CharacterWord = (format: CharacterFormat, on: boolean, count?: number) => void;

/** The kinds of underline: a line, two, thick, dashed, dotted, waves, or under words only. */
const UNDERLINES = [
  "ul",
  "uld",
  "uldash",
  "uldashd",
  "uldashdd",
  "uldb",
  "ulhwave",
  "ulldash",
  "ulth",
  "ulthd",
  "ulthdash",
  "ulthdashd",
  "ulthdashdd",
  "ulthldash",
  "ululdbwave",
  "ulw",
  "ulwave",
] as const;

const underline: CharacterWord = (format, on) => {
  format.underline = on;
};
const strike: CharacterWord = (format, on) => {
  format.strike = on;
};

/** What `\up` and `\dn` move text by without a number. */
const DEFAULT_RAISE = 6;

/** The control words of character formatting, in the text or a style. */
export const CHARACTER_WORDS: Readonly<Record<string, CharacterWord>> = {
  ...Record.fromIterableWith(UNDERLINES, (word) => [word, underline]),
  ulnone: (format) => {
    format.underline = false;
  },
  b: (format, on) => {
    format.bold = on;
  },
  i: (format, on) => {
    format.italic = on;
  },
  strike,
  striked: strike,
  scaps: (format, on) => {
    format.smallCaps = on;
  },
  super: (format, on) => {
    format.script = on ? 1 : 0;
  },
  sub: (format, on) => {
    format.script = on ? -1 : 0;
  },
  nosupersub: (format) => {
    format.script = 0;
  },
  up: (format, _, count = DEFAULT_RAISE) => {
    format.raise = count;
  },
  dn: (format, _, count = DEFAULT_RAISE) => {
    format.raise = -count;
  },
  fs: (format, _, count = plainFormat.size) => {
    format.size = count;
  },
};
