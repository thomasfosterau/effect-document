/**
 * Rich shared strings: an `<si>` of formatted runs (`<r><rPr>…</rPr><t>…</t></r>`)
 * read as a `CellRichText`, and a `CellRichText` written back as one. The marks
 * kept are the ones SpreadsheetML's run properties and the schema share: bold
 * (`b`), italic (`i`), underline (`u`), strikethrough (`strike`) and
 * superscript or subscript (`vertAlign`); font, size and colour are not read.
 */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import {
  CellRichText,
  Emph,
  type Inline,
  softBreak,
  space,
  Strikeout,
  str,
  Strong,
  Subscript,
  Superscript,
  Underline,
} from "../../schema/index.ts";
import { decodeXstring } from "./cellText.ts";
import { findChild, findChildren, type XmlElement } from "../shared/xml.ts";

/** A run's marks: what its `<rPr>` sets that the schema has a mark for. */
interface Marks {
  readonly b: boolean;
  readonly i: boolean;
  readonly u: boolean;
  readonly strike: boolean;
  readonly vertAlign: "superscript" | "subscript" | "baseline";
}

const NO_MARKS: Marks = { b: false, i: false, u: false, strike: false, vertAlign: "baseline" };

/** Whether a run has any mark. */
const isMarked = (marks: Marks): boolean =>
  marks.b || marks.i || marks.u || marks.strike || marks.vertAlign !== "baseline";

/** Whether two runs' marks are the same. */
const sameMarks = (left: Marks, right: Marks): boolean =>
  left.b === right.b &&
  left.i === right.i &&
  left.u === right.u &&
  left.strike === right.strike &&
  left.vertAlign === right.vertAlign;

/** A boolean run property (`<b/>`, `<i val="0"/>`): on unless its `val` says off. */
const toggle = (rPr: XmlElement, name: string): boolean => {
  const el = findChild(rPr, name);
  if (el === undefined) return false;
  const val = el.attrs["val"];
  return val !== "0" && val !== "false";
};

/** A run's marks, from its `<rPr>` (none without one). */
const marksOf = (xmlElement: XmlElement): Marks => {
  const rPr = findChild(xmlElement, "rPr");
  if (rPr === undefined) return NO_MARKS;
  const val = findChild(rPr, "u")?.attrs["val"];
  const vert = findChild(rPr, "vertAlign")?.attrs["val"];
  return {
    b: toggle(rPr, "b"),
    i: toggle(rPr, "i"),
    u: findChild(rPr, "u") !== undefined && val !== "none",
    strike: toggle(rPr, "strike"),
    vertAlign: vert === "superscript" || vert === "subscript" ? vert : "baseline",
  };
};

/** A run's text: its `<t>`s, escapes decoded (a phonetic guide is not text). */
const textOf = (xmlElement: XmlElement): string =>
  decodeXstring(
    findChildren(xmlElement, "t")
      .map((child) => child.text)
      .join(""),
  );

/** Words and whitespace, a whitespace run with a line break in it being one break. */
const TOKENS = /(\s*\n\s*)|(\s+)|(\S+)/g;

/**
 * A run's text as inlines, keeping its edge whitespace (unlike `textInlines`,
 * which trims): `"Hello "` before a bold `"World"` keeps its space.
 */
export const inlinesOfText = (text: string): ReadonlyArray<Inline> =>
  globalThis.Array.from(text.matchAll(TOKENS), ([, newline, , word]): Inline =>
    word !== undefined ? str(word) : newline !== undefined ? softBreak() : space(),
  );

/** `content` inside the marks `m` sets, innermost first: the reader's one canonical nesting. */
const wrap = (content: ReadonlyArray<Inline>, marks: Marks): ReadonlyArray<Inline> => {
  const vert =
    marks.vertAlign === "superscript"
      ? [new Superscript({ content })]
      : marks.vertAlign === "subscript"
        ? [new Subscript({ content })]
        : content;
  const strike = marks.strike ? [new Strikeout({ content: vert })] : vert;
  const under = marks.u ? [new Underline({ content: strike })] : strike;
  const em = marks.i ? [new Emph({ content: under })] : under;
  return marks.b ? [new Strong({ content: em })] : em;
};

/**
 * A shared string from its `<si>`: its text (`<t>`, or runs none of which is
 * marked), or a `CellRichText` of its runs when any run carries a mark.
 */
export const sharedStringOf = (si: XmlElement): string | CellRichText => {
  const runs = findChildren(si, "r").map((child) => ({
    text: textOf(child),
    marks: marksOf(child),
  }));
  if (!runs.some((run) => isMarked(run.marks))) {
    const plain = findChild(si, "t");
    return Array.isReadonlyArrayNonEmpty(runs)
      ? runs.map((run) => run.text).join("")
      : decodeXstring(plain?.text ?? "");
  }
  return new CellRichText({
    runs: runs.flatMap((run) => wrap(inlinesOfText(run.text), run.marks)),
  });
};

/** Line terminators in a run's text: SpreadsheetML stores a line break as a newline in a `<t>`. */
const LINE_BREAKS = /\r\n|\r|\n/;

/**
 * A rich text element's (a comment's `<text>`) text as lines of inlines,
 * one line per line break in its runs, a line's runs under their marks as
 * {@link sharedStringOf} nests them. A bare `<t>` is one unmarked run.
 * Whitespace at the edges of a line is kept, and a blank line is an empty one.
 */
export const linesOfRichText = (el: XmlElement): ReadonlyArray<ReadonlyArray<Inline>> => {
  const runs = findChildren(el, "r");
  const marked = Array.isReadonlyArrayNonEmpty(runs)
    ? runs.map((run) => ({ text: textOf(run), marks: marksOf(run) }))
    : [{ text: decodeXstring(findChild(el, "t")?.text ?? ""), marks: NO_MARKS }];
  return marked.reduce<Array<Array<Inline>>>(
    (lines, { text, marks }) => {
      text.split(LINE_BREAKS).forEach((segment, index) => {
        if (index > 0) lines.push([]);
        lines.at(-1)?.push(...wrap(inlinesOfText(segment), marks));
      });
      return lines;
    },
    [[]],
  );
};

/** A piece of a rich string's text under the marks around it. */
interface Piece {
  readonly text: string;
  readonly marks: Marks;
}

/** `inlines` as text pieces under their marks; anything without a run property reads as its text. */
const piecesOf = (inlines: ReadonlyArray<Inline>, marks: Marks): ReadonlyArray<Piece> =>
  inlines.flatMap((inline): ReadonlyArray<Piece> =>
    Match.value(inline).pipe(
      Match.tag("Str", (state) => [{ text: state.text, marks }]),
      Match.tag("Space", () => [{ text: " ", marks }]),
      Match.tag("SoftBreak", "LineBreak", () => [{ text: "\n", marks }]),
      Match.tag("Strong", (strong) => piecesOf(strong.content, { ...marks, b: true })),
      Match.tag("Emph", (emph) => piecesOf(emph.content, { ...marks, i: true })),
      Match.tag("Underline", (underline) => piecesOf(underline.content, { ...marks, u: true })),
      Match.tag("Strikeout", (strikeout) =>
        piecesOf(strikeout.content, { ...marks, strike: true }),
      ),
      Match.tag("Superscript", (superscript) =>
        piecesOf(superscript.content, { ...marks, vertAlign: "superscript" }),
      ),
      Match.tag("Subscript", (subscript) =>
        piecesOf(subscript.content, { ...marks, vertAlign: "subscript" }),
      ),
      // a link's text is the cell's: the link itself is the worksheet's <hyperlinks>
      Match.tag("Link", (link) => piecesOf(link.content, marks)),
      // anything else is outside the XLSX profile, and narrow replaces it before a write
      Match.orElse(() => []),
    ),
  );

/** Adjacent pieces with the same marks as one. */
const merged = (pieces: ReadonlyArray<Piece>): ReadonlyArray<Piece> =>
  pieces.reduce<Array<Piece>>((acc, piece) => {
    const last = acc.at(-1);
    if (last !== undefined && sameMarks(last.marks, piece.marks))
      acc[acc.length - 1] = { text: last.text + piece.text, marks: piece.marks };
    else acc.push(piece);
    return acc;
  }, []);

/** A run's `<rPr>` with `font` in it, or nothing for an unmarked run. */
const rPrXml = (marks: Marks, font: string): string =>
  isMarked(marks)
    ? `<rPr>${marks.b ? "<b/>" : ""}${marks.i ? "<i/>" : ""}${marks.strike ? "<strike/>" : ""}${marks.u ? "<u/>" : ""}${font}${marks.vertAlign === "baseline" ? "" : `<vertAlign val="${marks.vertAlign}"/>`}</rPr>`
    : "";

/**
 * The runs of a rich shared string (an `<si>`'s content): one `<r>` per
 * stretch of text under the same marks, its text escaped with `escape` (the
 * writer's `escapeXstring`). `font` is the XML of the size, colour and family
 * a marked run has.
 */
export const richTextRunsXml = (
  runs: ReadonlyArray<Inline>,
  escape: (text: string) => string,
  font = "",
): string =>
  merged(piecesOf(runs, NO_MARKS))
    .map(
      (piece) =>
        `<r>${rPrXml(piece.marks, font)}<t xml:space="preserve">${escape(piece.text)}</t></r>`,
    )
    .join("");
