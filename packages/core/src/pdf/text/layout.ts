/**
 * Layout analysis: positioned glyphs -> lines -> prose blocks.
 *
 * PDF has no paragraphs, only glyphs at coordinates, so structure is inferred
 * the way a reader's eye does it:
 *
 * - glyphs on one baseline form a line; a gap wider than a fraction of the
 *   font size is a space;
 * - the most common font size is the body size; larger lines are headings,
 *   ranked by size into levels 1-6;
 * - lines separated by more than the usual leading start a new paragraph;
 * - lines that open with a bullet or a number are list items (deeper markers
 *   nest), and runs of monospaced lines are code blocks;
 * - bold, italic and monospaced fonts become `Strong`, `Emph` and `Code`, and
 *   text under a link annotation becomes a `Link`.
 *
 * Text is taken in content-stream order, which is reading order for the vast
 * majority of generators; text that is not upright (rotated) is skipped.
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Arr from "effect/Array";
import * as HashSet from "effect/HashSet";
import * as Order from "effect/Order";
import {
  type Block,
  BlockQuote,
  BulletList,
  Code,
  CodeBlock,
  Emph,
  Header,
  type Inline,
  Link,
  OrderedList,
  Para,
  Plain,
  SoftBreak,
  str,
  Strong,
} from "../../index.ts";
import { hasCjk, meetUnspaced } from "./cjk.ts";
import type { PageLink, PageText, TextGlyph } from "./extract.ts";
import type { MarkedContent, StructElement } from "./structure.ts";
import { type OutlineItem, outlineTitle } from "./outline.ts";

/** The C0 control characters other than tab and line feed, which a PDF's decoded text can carry. */
// oxlint-disable-next-line eslint/no-control-regex -- matching control characters is the pattern's purpose
const C0_CONTROLS = /[\u0000-\u0008\u000b-\u001f]/g;

/** A run of identically styled text within a line. */
interface Run {
  text: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  url: string | undefined;
}

/** A line of text. */
interface Line {
  readonly page: number;
  /** Baseline. */
  y: number;
  x0: number;
  x1: number;
  /** Dominant font size (by character count). */
  size: number;
  runs: Run[];
  text: string;
  /** Whether every visible character is monospaced. */
  mono: boolean;
  /**
   * Width of a monospaced character, for recovering indentation in code; 0
   * when the line has only wide ones (Chinese, Japanese), which don't show it.
   */
  charWidth: number;
}

const SPACE_GAP = 0.15; // of the font size

const BULLETS = "•◦▪▫‣⁃●○■□∙·–-*";
const BULLET_RE = new RegExp(`^([${BULLETS.replace("-", "\\-")}])\\s+`);
const ORDERED_RE = /^(\(?)(\d{1,3}|[a-z]|[ivxlcdm]{1,5}|[A-Z])([.)])\s+/;

// ============================================================================
// Glyphs -> lines
// ============================================================================

const urlAt = (links: ReadonlyArray<PageLink>, g: TextGlyph): string | undefined => {
  const cx = g.x + g.width / 2;
  const cy = g.y + g.size * 0.3;
  for (const l of links) {
    const [x0, y0, x1, y1] = l.rect;
    if (cx >= x0 - 1 && cx <= x1 + 1 && cy >= y0 - 1 && cy <= y1 + 1) return l.url;
  }
  return undefined;
};

const sameStyle = (a: Run, b: Omit<Run, "text">): boolean =>
  a.bold === b.bold && a.italic === b.italic && a.mono === b.mono && a.url === b.url;

const buildLines = (page: PageText, pageIndex: number): Line[] => {
  const lines: Line[] = [];
  let line: Line | undefined;
  let lastEnd = 0;
  let lastText = "";
  let sizes = new Map<number, number>();
  let monoChars = 0;
  let visibleChars = 0;
  let narrowChars = 0;
  let narrowWidth = 0;

  const finish = (): void => {
    if (line === undefined) return;
    let best = line.size;
    let bestCount = -1;
    for (const [s, c] of sizes) {
      if (c > bestCount) {
        best = s;
        bestCount = c;
      }
    }
    line.size = best;
    line.mono = visibleChars > 0 && monoChars === visibleChars;
    line.charWidth = narrowChars > 0 ? narrowWidth / narrowChars : 0;
    // trim, and drop lines with nothing visible
    const first = line.runs[0];
    if (first !== undefined) first.text = first.text.replace(/^\s+/, "");
    const last = line.runs[line.runs.length - 1];
    if (last !== undefined) last.text = last.text.replace(/\s+$/, "");
    line.runs = line.runs.filter((r) => r.text !== "");
    line.text = line.runs.map((r) => r.text).join("");
    if (line.text !== "") lines.push(line);
    line = undefined;
  };

  const recent: TextGlyph[] = [];
  for (const g of page.glyphs) {
    if (!g.upright || g.size <= 0) continue;
    // fake bold: the same glyph painted again a hair's breadth away
    if (
      g.text.trim() !== "" &&
      recent.some(
        (r) =>
          r.text === g.text &&
          Math.abs(r.x - g.x) < g.size * 0.1 &&
          Math.abs(r.y - g.y) < g.size * 0.1,
      )
    )
      continue;
    recent.push(g);
    if (recent.length > 8) recent.shift();

    const tolerance = Math.max(g.size, line?.size ?? 0) * 0.5;
    const continues =
      line !== undefined &&
      Math.abs(g.y - line.y) <= tolerance &&
      g.x >= lastEnd - Math.max(g.size, line.size) * 2;
    if (!continues) {
      finish();
      line = {
        page: pageIndex,
        y: g.y,
        x0: g.x,
        x1: g.x,
        size: g.size,
        runs: [],
        text: "",
        mono: false,
        charWidth: 0,
      };
      sizes = new Map();
      monoChars = 0;
      visibleChars = 0;
      narrowChars = 0;
      narrowWidth = 0;
      lastText = "";
    }
    const l = line!;
    const printable = isPrintableAscii(g.text);
    let text = glyphText(g.text, printable);
    if (text === "") continue;
    if (continues && g.x - lastEnd > SPACE_GAP * Math.min(g.size, l.size))
      text = spaced(lastText, text, printable);

    const style = { bold: g.bold, italic: g.italic, mono: g.monospace, url: urlAt(page.links, g) };
    const lastRun = l.runs[l.runs.length - 1];
    if (lastRun !== undefined && sameStyle(lastRun, style)) lastRun.text += text;
    else if (lastRun !== undefined && isBlank(text, printable)) lastRun.text += text; // spaces don't start a new style
    else {
      // a leading space at a style boundary stays with the plainer side
      if (lastRun !== undefined && text.startsWith(" ")) {
        lastRun.text += " ";
        text = text.slice(1);
      }
      l.runs.push({ text, ...style });
    }

    const visible = visibleLength(text, printable);
    if (visible > 0 && visibleChars === 0) l.x0 = g.x; // indentation is where the ink starts
    if (visible > 0) {
      const key = Math.round(g.size * 2) / 2;
      sizes.set(key, (sizes.get(key) ?? 0) + visible);
      visibleChars += visible;
      if (g.monospace) {
        monoChars += visible;
        if (printable || !hasCjk(text)) {
          narrowChars += visible;
          narrowWidth += g.width;
        }
      }
    }
    if (g.y < l.y && Math.abs(g.size - l.size) < 0.01) l.y = g.y;
    l.x1 = Math.max(l.x1, g.x + g.width);
    lastEnd = g.x + g.width;
    lastText = text;
  }
  finish();
  return lines;
};

// ============================================================================
// Lines -> inlines
// ============================================================================

const styled = (run: Run, text: string): Inline => {
  let node: Inline = run.mono ? new Code({ text }) : str(text);
  if (run.italic) node = new Emph({ content: [node] });
  if (run.bold) node = new Strong({ content: [node] });
  return node;
};

/** Inlines for a sequence of runs: styling, links, and merged neighbours. */
const runsToInlines = (runs: ReadonlyArray<Run>, inCode = false): Inline[] => {
  // merge neighbouring runs that render identically
  const merged: Run[] = [];
  for (const r of runs) {
    const run = inCode ? { ...r, mono: false } : r;
    const prev = merged[merged.length - 1];
    if (prev !== undefined && sameStyle(prev, run)) prev.text += run.text;
    else merged.push({ ...run });
  }
  const out: Inline[] = [];
  let i = 0;
  while (i < merged.length) {
    const url = merged[i]!.url;
    if (url !== undefined) {
      const content: Inline[] = [];
      while (i < merged.length && merged[i]!.url === url) {
        content.push(styled(merged[i]!, merged[i]!.text));
        i++;
      }
      out.push(new Link({ content, target: { url } }));
      continue;
    }
    const r = merged[i++]!;
    // keep spaces at the edges of a styled run outside it
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text)!;
    const plain = !r.bold && !r.italic && !r.mono;
    if (plain || m[2] === "") out.push(str(r.text));
    else {
      if (m[1] !== "") out.push(str(m[1]!));
      out.push(styled(r, m[2]!));
      if (m[3] !== "") out.push(str(m[3]!));
    }
  }
  // merge adjacent Strs
  const result: Inline[] = [];
  for (const n of out) {
    const prev = result[result.length - 1];
    if (Predicate.isTagged(n, "Str") && prev?._tag === "Str")
      result[result.length - 1] = str(prev.text + n.text);
    else result.push(n);
  }
  return result;
};

/**
 * How a line that ends in a hyphen joins the next: `"layout"` takes a letter
 * and a hyphen before a lowercase letter for a word broken across lines (the
 * guess untagged text needs); `"tagged"` follows Tagged PDF, where a hyphen
 * the line breaking added is a soft hyphen (U+00AD), so only that one joins
 * and a plain hyphen (U+002D) at a line end is part of the text.
 */
type Hyphenation = "layout" | "tagged";

/**
 * Whether the line `prev` ends in a word that `next` continues, by
 * {@link Hyphenation}, or both are in a script written without spaces.
 */
const continuesWord = (prev: string, next: string, hyphenation: Hyphenation): boolean =>
  /\p{L}\u00AD$/u.test(prev) ||
  meetUnspaced(prev, next) ||
  (hyphenation === "layout" && /\p{L}-$/u.test(prev) && /^\p{Ll}/u.test(next));

/** Inlines for several lines, joined by soft breaks (or nothing, after a hyphen). */
const linesToInlines = (
  lines: ReadonlyArray<{ runs: ReadonlyArray<Run>; text: string }>,
  hyphenation: Hyphenation = "layout",
): Inline[] => {
  const out: Inline[] = [];
  lines.forEach((l, i) => {
    const prev = lines[i - 1];
    // a word broken with a hyphen at the end of the line continues directly
    if (prev !== undefined && !continuesWord(prev.text, l.text, hyphenation))
      out.push(new SoftBreak());
    out.push(...runsToInlines(l.runs));
  });
  return out;
};

// ============================================================================
// Lines -> blocks
// ============================================================================

const median = (xs: number[]): Option.Option<number> =>
  Arr.get(Arr.sort(xs, Order.Number), Math.floor(xs.length / 2));

interface Marker {
  readonly ordered: boolean;
  /** Whether it can begin a list: a lone letter or roman numeral only counts in one already going. */
  readonly begins: boolean;
  /** An ordered marker's number (1 when it is a letter or roman numeral). */
  readonly start: number;
  /** The marker's text length, to strip from the line. */
  readonly length: number;
}

const markerOf = (line: { readonly text: string }): Option.Option<Marker> => {
  const b = BULLET_RE.exec(line.text);
  if (b !== null)
    return Option.some({ ordered: false, begins: true, start: 1, length: b[0].length });
  const o = ORDERED_RE.exec(line.text);
  if (o !== null && (o[1] === "" || o[3] === ")")) {
    const n = Number(o[2]);
    const begins = Number.isFinite(n);
    return Option.some({ ordered: true, begins, start: begins ? n : 1, length: o[0].length });
  }
  return Option.none();
};

/** Remove the first `n` characters from a line's runs. */
const dropChars = (runs: ReadonlyArray<Run>, n: number): Run[] => {
  const out: Run[] = [];
  let left = n;
  for (const r of runs) {
    if (left >= r.text.length) {
      left -= r.text.length;
      continue;
    }
    out.push({ ...r, text: r.text.slice(left) });
    left = 0;
  }
  return out;
};

interface Item {
  readonly markerX: number;
  readonly marker: Marker;
  readonly lines: Array<{ runs: Run[]; text: string }>;
}

/** Turn list items into (possibly nested) lists. */
const buildList = (items: ReadonlyArray<Item>, size: number): Block[] => {
  const out: Block[] = [];
  let i = 0;
  while (i < items.length) {
    const first = items[i]!;
    const level = first.markerX;
    const entries: Block[][] = [];
    const ordered = first.marker.ordered;
    while (i < items.length) {
      const it = items[i]!;
      if (it.markerX > level + size * 0.8) {
        // deeper: a nested list inside the previous item
        const nested: Item[] = [];
        while (i < items.length && items[i]!.markerX > level + size * 0.8) nested.push(items[i++]!);
        const target = entries[entries.length - 1];
        if (target !== undefined) target.push(...buildList(nested, size));
        else entries.push(buildList(nested, size));
        continue;
      }
      if (it.markerX < level - size * 0.8 || it.marker.ordered !== ordered) break;
      entries.push([new Plain({ content: linesToInlines(it.lines) })]);
      i++;
    }
    if (Arr.isReadonlyArrayEmpty(entries)) {
      // a shallower item than the list started with: start a new list there
      entries.push([new Plain({ content: linesToInlines(items[i]!.lines) })]);
      i++;
    }
    out.push(
      ordered
        ? new OrderedList({
            start: Option.some(first.marker.start),
            numberStyle: Option.some("decimal"),
            numberDelim: Option.some("period"),
            items: entries,
          })
        : new BulletList({ items: entries }),
    );
  }
  return out;
};

/** A code block's text from its lines: indentation from where each line's ink starts, blank lines from the gaps. */
const codeText = (group: ReadonlyArray<Line>): string => {
  const first = group[0];
  if (first === undefined) return "";
  const left = group.reduce((m, l) => Math.min(m, l.x0), Number.POSITIVE_INFINITY);
  const column = group.find((l) => l.charWidth > 0)?.charWidth ?? first.size * 0.6;
  const step = Math.abs(
    Option.getOrElse(
      median(
        group
          .slice(1)
          .map((l, k) => group[k]!.y - l.y)
          .filter((d) => d > 0),
      ),
      () => first.size * 1.2,
    ),
  );
  const text: string[] = [];
  group.forEach((l, k) => {
    if (k > 0) {
      const blank = Math.round((group[k - 1]!.y - l.y) / step) - 1;
      for (let b = 0; b < blank && b < 20; b++) text.push("");
    }
    const indent = Math.max(
      0,
      Math.round((l.x0 - left) / (l.charWidth > 0 ? l.charWidth : column)),
    );
    text.push(" ".repeat(indent) + l.text);
  });
  return text.join("\n");
};

/** Whether a line ends a sentence (or a clause): a stop, maybe before a closing quote or bracket. */
const endsSentence = (l: Line): boolean => /[.!?:;]["'”’)]?$/.test(l.text);

/**
 * Infer prose blocks from the text of a document's pages. A heading whose
 * text is an `outline` item's title takes its level from the item's depth;
 * the rest are ranked by size.
 */
export const layoutBlocks = (
  pages: ReadonlyArray<PageText>,
  outline: ReadonlyArray<OutlineItem> = [],
): Block[] => {
  const lines = pages.flatMap((p, i) => buildLines(p, i));
  if (Arr.isReadonlyArrayEmpty(lines)) return [];

  // the body size: the size most characters of prose are set in (code is often smaller)
  const bySize = new Map<number, number>();
  const prose = lines.some((l) => !l.mono) ? lines.filter((l) => !l.mono) : lines;
  for (const l of prose) bySize.set(l.size, (bySize.get(l.size) ?? 0) + l.text.length);
  const body = Arr.sort(
    Array.from(bySize),
    Order.combine(
      Order.mapInput(Order.flip(Order.Number), ([, chars]: readonly [number, number]) => chars),
      Order.mapInput(Order.Number, ([size]: readonly [number, number]) => size),
    ),
  )[0]![0];
  const isHeading = (l: Line): boolean => l.size >= body * 1.12 && l.text.length <= 200 && !l.mono;
  const headingSizes = Arr.sort(
    Arr.dedupe(lines.filter(isHeading).map((l) => l.size)),
    Order.flip(Order.Number),
  );
  const levelOf = (size: number): number => Math.min(6, headingSizes.indexOf(size) + 1);

  // each page's right text edge, to tell a full line from a paragraph's last line
  const rightEdge = new Map<number, number>();
  for (const l of lines)
    if (l.size === body && !l.mono)
      rightEdge.set(l.page, Math.max(rightEdge.get(l.page) ?? 0, l.x1));
  const isFull = (l: Line): boolean =>
    l.x1 >= (rightEdge.get(l.page) ?? Number.POSITIVE_INFINITY) - body * 2;
  /** Ends at a sentence boundary, as a paragraph's last line usually does. */

  // the usual distance between consecutive lines of one paragraph: the small
  // end of the gaps between body lines (paragraph breaks are the larger ones).
  // When every gap is large the page is either double-spaced or a run of
  // one-line paragraphs; lines above the gaps that are full and stop
  // mid-sentence (wrapped) mean the former, otherwise it's the latter, whose
  // line spacing is then the typical 1.2.
  const gaps: Array<{ readonly d: number; readonly wrapped: boolean }> = [];
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1]!;
    const b = lines[i]!;
    const d = a.y - b.y;
    if (a.page === b.page && a.size === body && b.size === body && d > 0 && d < body * 3)
      gaps.push({ d, wrapped: isFull(a) && !endsSentence(a) });
  }
  const sorted = Arr.sort(
    gaps.map((g) => g.d),
    Order.Number,
  );
  const low = sorted[Math.floor((sorted.length - 1) / 10)];
  const doubleSpaced = gaps.filter((g) => g.wrapped).length * 2 > gaps.length;
  const leading =
    low === undefined
      ? body * 1.2
      : low <= body * 1.6 || doubleSpaced
        ? Math.min(low, body * 2)
        : body * 1.2;
  const breakGap = leading * 1.3 + 0.5;

  const blocks: Block[] = [];
  let i = 0;
  const gapBefore = (k: number): number => {
    const a = lines[k - 1];
    const b = lines[k]!;
    if (a !== undefined && b.page === a.page + 1 && continuesOnNextPage(a, b)) return leading;
    return a === undefined || a.page !== b.page || b.y > a.y ? Number.POSITIVE_INFINITY : a.y - b.y;
  };
  /** A paragraph runs over a page break when its line there is full and unfinished. */
  const continuesOnNextPage = (a: Line, b: Line): boolean =>
    a.size === body &&
    b.size === body &&
    !a.mono &&
    !b.mono &&
    isFull(a) &&
    !endsSentence(a) &&
    Option.isNone(markerOf(b));

  while (i < lines.length) {
    const line = lines[i]!;

    if (isHeading(line)) {
      const group = [line];
      i++;
      while (
        i < lines.length &&
        lines[i]!.size === line.size &&
        isHeading(lines[i]!) &&
        gapBefore(i) <= line.size * 1.45
      )
        group.push(lines[i++]!);
      // headings are usually set bold throughout; that's the heading's look, not emphasis
      const allBold = group.every((l) => l.runs.every((r) => r.bold));
      const unbolded = allBold
        ? group.map((l) => ({ ...l, runs: l.runs.map((r) => ({ ...r, bold: false })) }))
        : group;
      const title = outlineTitle(group.map((l) => l.text).join(" "));
      const item = outline.find((o) => o.title === title);
      const level = item === undefined ? levelOf(line.size) : Math.min(6, item.depth);
      blocks.push(new Header({ level, content: linesToInlines(unbolded) }));
      continue;
    }

    if (line.mono) {
      const group = [line];
      i++;
      while (
        i < lines.length &&
        lines[i]!.mono &&
        !isHeading(lines[i]!) &&
        gapBefore(i) <= leading * 3
      )
        group.push(lines[i++]!);
      blocks.push(new CodeBlock({ text: codeText(group) }));
      continue;
    }

    if (Option.exists(markerOf(line), (m) => m.begins)) {
      const items: Item[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = markerOf(l);
        if (Option.isNone(m) || isHeading(l) || l.mono) break;
        if (Arr.isReadonlyArrayNonEmpty(items) && gapBefore(i) > breakGap * 1.25) break;
        const item: Item = {
          markerX: l.x0,
          marker: m.value,
          lines: [{ runs: dropChars(l.runs, m.value.length), text: l.text.slice(m.value.length) }],
        };
        items.push(item);
        i++;
        // continuation lines: indented past the marker, no marker of their own
        while (i < lines.length) {
          const c = lines[i]!;
          if (
            Option.isSome(markerOf(c)) ||
            isHeading(c) ||
            c.mono ||
            gapBefore(i) > breakGap ||
            c.x0 <= l.x0 + c.size * 0.5
          )
            break;
          item.lines.push({ runs: c.runs, text: c.text });
          i++;
        }
      }
      blocks.push(...buildList(items, body));
      continue;
    }

    const group = [line];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (isHeading(l) || l.mono || gapBefore(i) > breakGap || Math.abs(l.size - line.size) > 0.75)
        break;
      if (Option.exists(markerOf(l), (m) => m.begins)) break;
      // a first-line indent starts a new paragraph
      if (l.x0 > group[group.length - 1]!.x0 + l.size * 1.5 && group.length > 1) break;
      group.push(l);
      i++;
    }
    blocks.push(new Para({ content: linesToInlines(group) }));
  }
  return blocks;
};

// Almost every glyph is one printable ASCII character, which none of the
// replacements or whitespace checks below change, so each takes `printable`
// and skips its regular expression for such a glyph (they run once per glyph).

/** A glyph's text with control characters dropped and tabs, line breaks and no-break spaces as spaces. */
const glyphText = (text: string, printable: boolean): string =>
  printable ? text : text.replace(C0_CONTROLS, "").replace(/[\t\n\r\u00a0 ]/g, " ");

/** `text` after a gap from `lastText`: with a space between them unless one is already there. */
const spaced = (lastText: string, text: string, printable: boolean): string => {
  const endsInSpace = !isPrintableAscii(lastText.slice(-1)) && /\s$/.test(lastText);
  return endsInSpace || (!printable && /^\s/.test(text)) ? text : " " + text;
};

/** Whether `text` is all whitespace. */
const isBlank = (text: string, printable: boolean): boolean => !printable && /^\s+$/.test(text);

/** The characters of `text` that are not whitespace. */
const visibleLength = (text: string, printable: boolean): number =>
  printable ? 1 : text.replace(/\s/g, "").length;

/** Whether `s` is one printable ASCII character (no control, no whitespace). */
const isPrintableAscii = (s: string): boolean => {
  if (s.length !== 1) return false;
  const c = s.charCodeAt(0);
  return c > 0x20 && c < 0x7f;
};

// ============================================================================
// Tagged PDF: blocks from the structure tree
// ============================================================================

/** Structure types whose content runs inline, within the paragraph around them. */
const INLINE_TYPES: ReadonlyArray<string> = [
  "Span",
  "Link",
  "Quote",
  "Code",
  "Reference",
  "BibEntry",
  "Note",
  "Annot",
  "Ruby",
  "Warichu",
  "Em",
  "Strong",
  "Sub",
  "Formula",
];

/** `/ListNumbering` values of an ordered list, and of a bulleted one. */
const ORDERED_NUMBERING: ReadonlyArray<string> = [
  "Decimal",
  "UpperRoman",
  "LowerRoman",
  "UpperAlpha",
  "LowerAlpha",
];
const BULLET_NUMBERING: ReadonlyArray<string> = ["Disc", "Circle", "Square"];

/** The share of a document's visible text the tree must own for the reader to trust it. */
const TREE_COVERAGE = 0.98;

type StructNode = StructElement | MarkedContent;

const isElement = (n: StructNode): n is StructElement => Predicate.isTagged(n, "Element");

const contentKey = (page: number, mcid: number): string => `${page}:${mcid}`;

/** The marked content under a node, in reading order. */
const contentOf = (node: StructNode): MarkedContent[] =>
  isElement(node) ? node.kids.flatMap(contentOf) : [node];

/**
 * Blocks from a tagged PDF's structure tree: headings at their tagged level,
 * paragraphs, lists (ordered or not by their `/ListNumbering`), block code
 * and block quotes, each made of the text its marked content shows (styled
 * and linked as the layout reader does). None when the tree owns too
 * little of the visible text to trust (an inconsistent or partial tree), so
 * the caller falls back to {@link layoutBlocks}.
 */
export const structureBlocks = (
  pages: ReadonlyArray<PageText>,
  root: StructElement,
): Option.Option<Block[]> => {
  // Each page's glyphs by MCID, in content order, and how much of the
  // visible text the tree owns: one pass over the glyphs, which go by in runs
  // of one MCID, so a key is built (and looked up) once per run, not per
  // glyph.
  const byContent: Record<string, Array<TextGlyph>> = {};
  const owned = HashSet.fromIterable(contentOf(root).map((c) => contentKey(c.page, c.mcid)));
  let visible = 0;
  let covered = 0;
  pages.forEach((page, p) => {
    // MCIDs are non-negative, so -1 is no run yet
    let runMcid = -1;
    let run: Array<TextGlyph> = [];
    let runOwned = false;
    page.glyphs.forEach((g) => {
      if (Option.isSome(g.mcid) && g.mcid.value !== runMcid) {
        runMcid = g.mcid.value;
        const key = contentKey(p, runMcid);
        run = byContent[key] ??= [];
        runOwned = HashSet.has(owned, key);
      }
      if (g.artifact) return;
      if (Option.isSome(g.mcid)) run.push(g);
      if (!g.upright || (!isPrintableAscii(g.text) && g.text.trim() === "")) return;
      visible++;
      if (Option.isSome(g.mcid) && runOwned) covered++;
    });
  });
  if (visible === 0 || covered < visible * TREE_COVERAGE) return Option.none();

  /** The lines the marked content shows: its glyphs, laid out page by page. */
  const linesOf = (content: ReadonlyArray<MarkedContent>): Line[] =>
    // consecutive content on one page is laid out together, so a line made of
    // several sequences (a paragraph's text and a link in it) stays one line
    (Arr.isReadonlyArrayNonEmpty(content)
      ? Arr.groupWith(content, (a, b) => a.page === b.page)
      : []
    ).flatMap((run) => {
      const page = run[0].page;
      const pageText = pages[page];
      const glyphs = run.flatMap((c) => byContent[contentKey(c.page, c.mcid)] ?? []);
      return pageText === undefined ? [] : buildLines({ ...pageText, glyphs }, page);
    });

  /** The blocks of a container: inline content between its block elements becomes paragraphs. */
  const blocksOf = (elem: StructElement): Block[] => {
    const out: Block[] = [];
    let pending: MarkedContent[] = [];
    const flush = (): void => {
      const lines = linesOf(pending);
      if (Arr.isReadonlyArrayNonEmpty(lines))
        out.push(new Para({ content: linesToInlines(lines, "tagged") }));
      pending = [];
    };
    elem.kids.forEach((kid) => {
      if (!isElement(kid)) pending.push(kid);
      else if (INLINE_TYPES.includes(kid.type) && !Option.contains(kid.placement, "Block"))
        pending.push(...contentOf(kid));
      else {
        flush();
        out.push(...blockOf(kid));
      }
    });
    flush();
    return out;
  };

  const heading = (elem: StructElement, level: number): Block[] => {
    const lines = linesOf(contentOf(elem));
    if (Arr.isReadonlyArrayEmpty(lines)) return [];
    // a heading is set bold throughout as its look, not as emphasis
    const allBold = lines.every((l) => l.runs.every((r) => r.bold));
    const content = linesToInlines(
      allBold
        ? lines.map((l) => ({ ...l, runs: l.runs.map((r) => ({ ...r, bold: false })) }))
        : lines,
      "tagged",
    );
    return [new Header({ level, content })];
  };

  const list = (elem: StructElement): Block[] => {
    const items: Block[][] = [];
    const labels: string[] = [];
    elem.kids.forEach((kid) => {
      if (!isElement(kid)) return;
      if (kid.type === "LI") {
        const label = kid.kids.find((k) => isElement(k) && k.type === "Lbl");
        labels.push(
          label === undefined
            ? ""
            : linesOf(contentOf(label))
                .map((l) => l.text)
                .join(" "),
        );
        const body = blocksOf({ ...kid, kids: kid.kids.filter((k) => k !== label) });
        // an item's first paragraph is a tight one, as the layout reader reads it
        const [first, ...rest] = body;
        items.push(
          first !== undefined && Predicate.isTagged(first, "Para")
            ? [new Plain({ content: first.content }), ...rest]
            : body,
        );
      } else {
        // a nested list (or other block) beside the items belongs to the item before it
        const blocks = blockOf(kid);
        const last = items[items.length - 1];
        if (last === undefined) items.push(blocks);
        else last.push(...blocks);
      }
    });
    if (Arr.isReadonlyArrayEmpty(items)) return [];
    const numbering = elem.listNumbering;
    const firstLabel = labels[0] ?? "";
    const marker = markerOf({ text: `${firstLabel} x` });
    const ordered = Option.exists(numbering, (n) => ORDERED_NUMBERING.includes(n))
      ? true
      : Option.exists(numbering, (n) => BULLET_NUMBERING.includes(n))
        ? false
        : Option.exists(marker, (m) => m.ordered);
    if (!ordered) return [new BulletList({ items })];
    const start = Number(/\d+/.exec(firstLabel)?.[0] ?? "1");
    return [
      new OrderedList({
        start: Option.some(Number.isFinite(start) ? start : 1),
        numberStyle: Option.some("decimal"),
        numberDelim: Option.some("period"),
        items,
      }),
    ];
  };

  const blockOf = (elem: StructElement): Block[] => {
    const h = /^H([1-6])?$/.exec(elem.type);
    if (h !== null) return heading(elem, h[1] === undefined ? 1 : Number(h[1]));
    // a custom "Heading 1" type is a heading, even when the role map makes it a
    // plain `P` (as LibreOffice's does)
    const named = /^heading\s*([1-6])$/i.exec(elem.ownType);
    if (named !== null) return heading(elem, Number(named[1]));
    if (elem.type === "L") return list(elem);
    if (elem.type === "Code") {
      const lines = linesOf(contentOf(elem));
      return Arr.isReadonlyArrayEmpty(lines) ? [] : [new CodeBlock({ text: codeText(lines) })];
    }
    if (elem.type === "BlockQuote") {
      const content = blocksOf(elem);
      return Arr.isReadonlyArrayEmpty(content) ? [] : [new BlockQuote({ content })];
    }
    // P, and the grouping elements (Document, Part, Sect, Div, Art, tables, …)
    return blocksOf(elem);
  };

  return Option.some(blocksOf(root));
};
