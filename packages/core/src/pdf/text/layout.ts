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
 * majority of generators. Text that runs in another direction than the rest of
 * its page makes paragraphs of its own, never headings.
 */

import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Array from "effect/Array";
import * as HashSet from "effect/HashSet";
import * as Order from "effect/Order";
import {
  Attributes,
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
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Underline,
} from "../../schema/index.ts";
import { hasCjk, meetUnspaced } from "./cjk.ts";
import { inReadingOrder } from "./bidi.ts";
import { inColumns } from "./columns.ts";
import { centreOf, type LaidGlyph, type LaidPage, type TaggedLook, turned } from "./direction.ts";
import { isAnnotationMcid } from "./annotations.ts";
import type { PageLink, PageText } from "./extract.ts";
import type { Anchor } from "./linkTargets.ts";
import {
  anchorSpans,
  edgeOfGlyph,
  meets,
  type Part,
  type Picture,
  pictureBlocks,
  picturePart,
  placePictures,
} from "./pictures.ts";
import { isLevel, type Place, withScripts } from "./scripts.ts";
import type { MarkedContent, StructElement } from "./structure.ts";
import { tableBlocks } from "./table.ts";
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
  /** The targets of links that begin where it does. */
  anchors: ReadonlyArray<Anchor> | undefined;
  /** The size of its first character, and the height of that one's baseline. */
  readonly size: number;
  readonly up: number;
  underline: boolean;
  strike: boolean;
  /** Whether it is a superscript or a subscript. */
  readonly place: Place;
}

/** A line of text. */
interface Line {
  readonly page: number;
  /** The direction it runs in, which its coordinates are turned to. */
  readonly angle: number;
  /** Whether that is the direction most of its page runs in. */
  readonly main: boolean;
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

/** How many bands across a page its links are sorted into: a page can have thousands. */
const LINK_BANDS = 64;

/** What finds the link over a glyph: the first of the page's links that covers its middle. */
const linkFinder = ({ links, height }: LaidPage): ((glyph: LaidGlyph) => string | undefined) => {
  if (Array.isReadonlyArrayEmpty(links)) return () => undefined;
  const bandOf = (up: number): number =>
    Math.max(0, Math.min(LINK_BANDS - 1, Math.floor((up / height) * LINK_BANDS) || 0));
  const bands = Array.makeBy(LINK_BANDS, (): PageLink[] => []);
  for (const link of links) {
    const last = bandOf(link.rect[3] + 1);
    for (let band = bandOf(link.rect[1] - 1); band <= last; band++) bands[band]?.push(link);
  }
  return (glyph) => {
    const [cx, cy] = centreOf(glyph);
    for (const { rect, url } of bands[bandOf(cy)] ?? [])
      if (cx >= rect[0] - 1 && cx <= rect[2] + 1 && cy >= rect[1] - 1 && cy <= rect[3] + 1)
        return url;
    return undefined;
  };
};

const sameStyle = (run: Run, second: Omit<Run, "text" | "anchors" | "size" | "up">): boolean =>
  run.bold === second.bold &&
  run.italic === second.italic &&
  run.mono === second.mono &&
  run.url === second.url &&
  run.underline === second.underline &&
  run.strike === second.strike &&
  run.place === second.place;

/** A page whose text all runs from left to right, line by line. */
const laidOut = (page: PageText): LaidPage => inReadingOrder(turned(page));

/** A page's lines. With `wide`, a gap of that many times the font size ends a line: another column may follow. */
const buildLines = (page: LaidPage, pageIndex: number, wide = Number.POSITIVE_INFINITY): Line[] => {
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
    for (const [start, code] of sizes) {
      if (code > bestCount) {
        best = start;
        bestCount = code;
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
    line.runs = [...withScripts(line.runs.filter((run) => run.text !== ""))];
    line.text = line.runs.map((run) => run.text).join("");
    if (line.text !== "") lines.push(line);
    line = undefined;
  };

  const urlOf = linkFinder(page);
  const recent: LaidGlyph[] = [];
  for (const glyph of page.glyphs) {
    if (glyph.size <= 0) continue;
    // fake bold: the same glyph painted again a hair's breadth away
    if (
      glyph.text.trim() !== "" &&
      recent.some(
        (textGlyph) =>
          textGlyph.text === glyph.text &&
          Math.abs(textGlyph.x - glyph.x) < glyph.size * 0.1 &&
          Math.abs(textGlyph.y - glyph.y) < glyph.size * 0.1,
      )
    )
      continue;
    recent.push(glyph);
    if (recent.length > 8) recent.shift();

    const tolerance = Math.max(glyph.size, line?.size ?? 0) * 0.5;
    const continues =
      line !== undefined &&
      glyph.angle === line.angle &&
      Math.abs(glyph.y - line.y) <= tolerance &&
      glyph.x >= lastEnd - Math.max(glyph.size, line.size) * 2 &&
      glyph.x <= lastEnd + Math.max(glyph.size, line.size) * wide;
    if (!continues) {
      finish();
      line = {
        page: pageIndex,
        angle: glyph.angle,
        main: glyph.upright,
        y: glyph.y,
        x0: glyph.x,
        x1: glyph.x,
        size: glyph.size,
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
    const currentLine = line!;
    const printable = isPrintableAscii(glyph.text);
    let text = glyphText(glyph.text, printable);
    if (text === "") continue;
    if (continues && glyph.x - lastEnd > SPACE_GAP * Math.min(glyph.size, currentLine.size))
      text = spaced(lastText, text, printable);

    const url = urlOf(glyph);
    const style = {
      bold: glyph.bold,
      italic: glyph.italic,
      mono: glyph.monospace,
      url,
      // a line under a link is the look of links
      underline:
        glyph.tagged?.underline === true || (glyph.lines?.underline === true && url === undefined),
      strike: glyph.tagged?.strike === true || glyph.lines?.strike === true,
      size: glyph.size,
      up: glyph.y,
      place: glyph.tagged?.script ?? ("Baseline" as const),
    };
    const { anchors } = glyph;
    const lastRun = currentLine.runs[currentLine.runs.length - 1];
    if (
      lastRun !== undefined &&
      anchors === undefined &&
      sameStyle(lastRun, style) &&
      isLevel(lastRun, style)
    )
      lastRun.text += text;
    else if (lastRun !== undefined && isBlank(text, printable)) lastRun.text += text; // spaces don't start a new style
    else {
      // a leading space at a style boundary stays with the plainer side
      if (lastRun !== undefined && text.startsWith(" ")) {
        lastRun.text += " ";
        text = text.slice(1);
      }
      currentLine.runs.push({ text, ...style, anchors });
    }

    const visible = visibleLength(text, printable);
    if (visible > 0 && visibleChars === 0) currentLine.x0 = glyph.x; // indentation is where the ink starts
    if (visible > 0) {
      const key = Math.round(glyph.size * 2) / 2;
      sizes.set(key, (sizes.get(key) ?? 0) + visible);
      visibleChars += visible;
      if (glyph.monospace) {
        monoChars += visible;
        if (printable || !hasCjk(text)) {
          narrowChars += visible;
          narrowWidth += glyph.width;
        }
      }
    }
    if (glyph.y < currentLine.y && Math.abs(glyph.size - currentLine.size) < 0.01)
      currentLine.y = glyph.y;
    currentLine.x1 = Math.max(currentLine.x1, glyph.x + glyph.width);
    lastEnd = glyph.x + glyph.width;
    lastText = text;
  }
  finish();
  return lines;
};

/** The order text is read in: that of the file's content, or the lines' places on the page. */
export const ReadingOrder = Schema.Literals(["content", "layout"]);
export type ReadingOrder = typeof ReadingOrder.Type;

/** The gap that may be between two columns, in the size of the text. */
const WIDE_GAP = 1;

/** One line of several that are beside each other. */
const joinLines = (parts: Array.NonEmptyReadonlyArray<Line>): Line => {
  const line = { ...parts[0], runs: [...parts[0].runs] };
  let longest = line.text.length;
  for (const part of parts.slice(1)) {
    const last = line.runs.pop();
    if (last !== undefined) line.runs.push({ ...last, text: `${last.text} ` });
    line.runs.push(...part.runs);
    line.text += ` ${part.text}`;
    line.x1 = Math.max(line.x1, part.x1);
    line.mono &&= part.mono;
    // the one with the most text is the line's own: another may be a footnote mark beside it
    if (part.text.length <= longest) continue;
    longest = part.text.length;
    line.y = part.y;
    line.size = part.size;
    line.charWidth = part.charWidth;
  }
  return line;
};

/** A page's lines by their places on it, and then the ones that run in other directions. */
const linesInPlace = (page: LaidPage, pageIndex: number): ReadonlyArray<Line> => {
  const lines = buildLines(page, pageIndex, WIDE_GAP);
  return [
    ...inColumns(
      lines.filter((line) => line.main),
      joinLines,
    ),
    ...lines.filter((line) => !line.main),
  ];
};

// ============================================================================
// Lines -> inlines
// ============================================================================

const styled = (run: Run, text: string): Inline => {
  let node: Inline = run.mono ? new Code({ text }) : str(text);
  if (run.italic) node = new Emph({ content: [node] });
  if (run.bold) node = new Strong({ content: [node] });
  if (run.underline) node = new Underline({ content: [node] });
  if (run.strike) node = new Strikeout({ content: [node] });
  if (run.place === "Superscript") node = new Superscript({ content: [node] });
  if (run.place === "Subscript") node = new Subscript({ content: [node] });
  return node;
};

/** Runs with the neighbours that render identically as one, and only the anchors that links lead to. */
const mergeRuns = (runs: ReadonlyArray<Run>, inCode: boolean): ReadonlyArray<Run> => {
  const merged: Run[] = [];
  for (const value of runs) {
    const anchors = value.anchors?.filter(({ isLinked }) => isLinked);
    const run = { ...value, mono: value.mono && !inCode, anchors: anchors?.[0] && anchors };
    const prev = merged[merged.length - 1];
    if (prev !== undefined && run.anchors === undefined && sameStyle(prev, run))
      prev.text += run.text;
    else merged.push(run);
  }
  return merged;
};

/** Inlines with text that is side by side as one. */
const mergeText = (inlines: ReadonlyArray<Inline>): Inline[] => {
  const result: Inline[] = [];
  for (const inline of inlines) {
    const prev = result[result.length - 1];
    if (Predicate.isTagged(inline, "Str") && prev?._tag === "Str")
      result[result.length - 1] = str(prev.text + inline.text);
    else result.push(inline);
  }
  return result;
};

/** Inlines for a sequence of runs: styling, links, and merged neighbours. */
const runsToInlines = (runs: ReadonlyArray<Run>, inCode = false): Inline[] => {
  const merged = mergeRuns(runs, inCode);
  const out: Inline[] = [];
  let index = 0;
  while (index < merged.length) {
    const { url, anchors } = merged[index]!;
    out.push(...anchorSpans(anchors));
    if (url !== undefined) {
      const content: Inline[] = [];
      while (
        index < merged.length &&
        merged[index]!.url === url &&
        (Array.isReadonlyArrayEmpty(content) || merged[index]!.anchors === undefined)
      ) {
        content.push(styled(merged[index]!, merged[index]!.text));
        index++;
      }
      out.push(new Link({ content, target: { url } }));
      continue;
    }
    const mergedEntry = merged[index++]!;
    // keep spaces at the edges of a styled run outside it
    const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(mergedEntry.text)!;
    const plain =
      !mergedEntry.bold &&
      !mergedEntry.italic &&
      !mergedEntry.mono &&
      !mergedEntry.underline &&
      !mergedEntry.strike &&
      mergedEntry.place === "Baseline";
    if (plain || match[2] === "") out.push(str(mergedEntry.text));
    else {
      if (match[1] !== "") out.push(str(match[1]!));
      out.push(styled(mergedEntry, match[2]!));
      if (match[3] !== "") out.push(str(match[3]!));
    }
  }
  return mergeText(out);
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
  lines.forEach((line, index) => {
    const prev = lines[index - 1];
    // a word broken with a hyphen at the end of the line continues directly
    if (prev !== undefined && !continuesWord(prev.text, line.text, hyphenation))
      out.push(new SoftBreak());
    out.push(...runsToInlines(line.runs));
  });
  return out;
};

/** What a heading is made of: its id, the first of the targets at its start, and its lines without it. */
interface TitleLines {
  readonly id: Option.Option<string>;
  readonly lines: ReadonlyArray<Line>;
}

const titleLines = (lines: ReadonlyArray<Line>): TitleLines => {
  const [line, ...rest] = lines;
  const [run, ...runs] = line?.runs ?? [];
  const anchors = run?.anchors ?? [];
  // those that links lead to come first
  const [first] = anchors;
  if (line === undefined || run === undefined || first === undefined)
    return { id: Option.none(), lines };
  return {
    id: Option.some(first.id),
    lines: [{ ...line, runs: [{ ...run, anchors: anchors.slice(1) }, ...runs] }, ...rest],
  };
};

const idOf = (id: Option.Option<string>): Option.Option<Attributes> =>
  Option.map(id, () => Attributes.make({ id }));

/** Lines without what makes them bold. */
const unbolded = (lines: ReadonlyArray<Line>): ReadonlyArray<Line> =>
  lines.map((line) => ({ ...line, runs: line.runs.map((run) => ({ ...run, bold: false })) }));

// ============================================================================
// Lines -> blocks
// ============================================================================

const median = (xs: number[]): Option.Option<number> =>
  Array.get(Array.sort(xs, Order.Number), Math.floor(xs.length / 2));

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
  const firstMatch = BULLET_RE.exec(line.text);
  if (firstMatch !== null)
    return Option.some({ ordered: false, begins: true, start: 1, length: firstMatch[0].length });
  const secondMatch = ORDERED_RE.exec(line.text);
  if (secondMatch !== null && (secondMatch[1] === "" || secondMatch[3] === ")")) {
    const count = Number(secondMatch[2]);
    const begins = Number.isFinite(count);
    return Option.some({
      ordered: true,
      begins,
      start: begins ? count : 1,
      length: secondMatch[0].length,
    });
  }
  return Option.none();
};

/** Remove the first `count` characters from a line's runs. */
const dropChars = (runs: ReadonlyArray<Run>, count: number): Run[] => {
  const out: Run[] = [];
  let left = count;
  // a target that begins at the dropped characters begins at the text after them
  let anchors: Array<Anchor> = [];
  for (const run of runs) {
    anchors.push(...(run.anchors ?? []));
    if (left >= run.text.length) {
      left -= run.text.length;
      continue;
    }
    out.push({ ...run, text: run.text.slice(left), anchors: anchors[0] && anchors });
    left = 0;
    anchors = [];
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
  let index = 0;
  while (index < items.length) {
    const first = items[index]!;
    const level = first.markerX;
    const entries: Block[][] = [];
    const ordered = first.marker.ordered;
    while (index < items.length) {
      const it = items[index]!;
      if (it.markerX > level + size * 0.8) {
        // deeper: a nested list inside the previous item
        const nested: Item[] = [];
        while (index < items.length && items[index]!.markerX > level + size * 0.8)
          nested.push(items[index++]!);
        const target = entries[entries.length - 1];
        if (target !== undefined) target.push(...buildList(nested, size));
        else entries.push(buildList(nested, size));
        continue;
      }
      if (it.markerX < level - size * 0.8 || it.marker.ordered !== ordered) break;
      entries.push([new Plain({ content: linesToInlines(it.lines) })]);
      index++;
    }
    if (Array.isReadonlyArrayEmpty(entries)) {
      // a shallower item than the list started with: start a new list there
      entries.push([new Plain({ content: linesToInlines(items[index]!.lines) })]);
      index++;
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
  const left = group.reduce((total, line) => Math.min(total, line.x0), Number.POSITIVE_INFINITY);
  const column = group.find((line) => line.charWidth > 0)?.charWidth ?? first.size * 0.6;
  const step = Math.abs(
    Option.getOrElse(
      median(
        group
          .slice(1)
          .map((line, index) => group[index]!.y - line.y)
          .filter((delta) => delta > 0),
      ),
      () => first.size * 1.2,
    ),
  );
  const text: string[] = [];
  group.forEach((line, index) => {
    if (index > 0) {
      const blank = Math.round((group[index - 1]!.y - line.y) / step) - 1;
      for (let bound = 0; bound < blank && bound < 20; bound++) text.push("");
    }
    const indent = Math.max(
      0,
      Math.round((line.x0 - left) / (line.charWidth > 0 ? line.charWidth : column)),
    );
    text.push(" ".repeat(indent) + line.text);
  });
  return text.join("\n");
};

/** Whether a line ends a sentence (or a clause): a stop, maybe before a closing quote or bracket. */
const endsSentence = (line: Line): boolean => /[.!?:;]["'”’)]?$/.test(line.text);

/** Lines that make one block, or the lists that items of several kinds make. */
interface BlockRun {
  readonly lines: ReadonlyArray<Line>;
  readonly blocks: ReadonlyArray<Block>;
}

/** The blocks of `runs` with `pictures` between them, in paragraphs of their own. */
const withPictures = (runs: ReadonlyArray<BlockRun>, pictures: ReadonlyArray<Picture>): Block[] => {
  const placed = placePictures(
    runs.map(({ lines }) => lines),
    pictures,
  );
  const picturesAt = (index: number): ReadonlyArray<Block> =>
    pictureBlocks(placed.get(index) ?? []);
  return [
    ...runs.flatMap(({ blocks }, index) => [...picturesAt(index), ...blocks]),
    ...picturesAt(runs.length),
  ];
};

/**
 * Infer prose blocks from the text of a document's pages. A heading whose
 * text is an `outline` item's title takes its level from the item's depth;
 * the rest are ranked by size. `pictures` go between the blocks.
 */
export const layoutBlocks = (
  pages: ReadonlyArray<PageText>,
  outline: ReadonlyArray<OutlineItem> = [],
  order: ReadingOrder = "content",
  pictures: ReadonlyArray<Picture> = [],
): Block[] => {
  const linesOf = order === "layout" ? linesInPlace : buildLines;
  const lines = pages.flatMap((page, position) => linesOf(laidOut(page), position));
  if (Array.isReadonlyArrayEmpty(lines)) return withPictures([], pictures);

  // the body size: the size most characters of prose are set in (code is often smaller)
  const bySize = new Map<number, number>();
  const straight = lines.filter((line) => line.main);
  const prose = straight.some((line) => !line.mono)
    ? straight.filter((line) => !line.mono)
    : straight;
  for (const line of prose) bySize.set(line.size, (bySize.get(line.size) ?? 0) + line.text.length);
  const body = Array.sort(
    globalThis.Array.from(bySize),
    Order.combine(
      Order.mapInput(Order.flip(Order.Number), ([, chars]: readonly [number, number]) => chars),
      Order.mapInput(Order.Number, ([size]: readonly [number, number]) => size),
    ),
  )[0]![0];
  const isHeading = (line: Line): boolean =>
    (line.main || line.angle === 0) &&
    line.size >= body * 1.12 &&
    line.text.length <= 200 &&
    !line.mono;
  const headingSizes = Array.sort(
    Array.dedupe(lines.filter(isHeading).map((line) => line.size)),
    Order.flip(Order.Number),
  );
  const levelOf = (size: number): number => Math.min(6, headingSizes.indexOf(size) + 1);

  // each page's right text edge, to tell a full line from a paragraph's last line
  const rightEdge = new Map<number, number>();
  for (const line of lines)
    if (line.main && line.size === body && !line.mono)
      rightEdge.set(
        line.page,
        Math.max(rightEdge.get(line.page) ?? Number.NEGATIVE_INFINITY, line.x1),
      );
  const isFull = (line: Line): boolean =>
    line.main && line.x1 >= (rightEdge.get(line.page) ?? Number.POSITIVE_INFINITY) - body * 2;
  /** Ends at a sentence boundary, as a paragraph's last line usually does. */

  // the usual distance between consecutive lines of one paragraph: the small
  // end of the gaps between body lines (paragraph breaks are the larger ones).
  // When every gap is large the page is either double-spaced or a run of
  // one-line paragraphs; lines above the gaps that are full and stop
  // mid-sentence (wrapped) mean the former, otherwise it's the latter, whose
  // line spacing is then the typical 1.2.
  const gaps: Array<{ readonly d: number; readonly wrapped: boolean }> = [];
  for (let position = 1; position < lines.length; position++) {
    const firstLine = lines[position - 1]!;
    const secondLine = lines[position]!;
    const difference = firstLine.y - secondLine.y;
    if (
      firstLine.page === secondLine.page &&
      firstLine.angle === secondLine.angle &&
      firstLine.size === body &&
      secondLine.size === body &&
      difference > 0 &&
      difference < body * 3
    )
      gaps.push({ d: difference, wrapped: isFull(firstLine) && !endsSentence(firstLine) });
  }
  const sorted = Array.sort(
    gaps.map((gap) => gap.d),
    Order.Number,
  );
  const low = sorted[Math.floor((sorted.length - 1) / 10)];
  const doubleSpaced = gaps.filter((gap) => gap.wrapped).length * 2 > gaps.length;
  const leading =
    low === undefined
      ? body * 1.2
      : low <= body * 1.6 || doubleSpaced
        ? Math.min(low, body * 2)
        : body * 1.2;
  const breakGap = leading * 1.3 + 0.5;

  const runs: BlockRun[] = [];
  let index = 0;
  const gapBefore = (position: number): number => {
    const firstLine = lines[position - 1];
    const secondLine = lines[position]!;
    if (
      firstLine !== undefined &&
      secondLine.page === firstLine.page + 1 &&
      continuesOnNextPage(firstLine, secondLine)
    )
      return leading;
    return firstLine === undefined ||
      firstLine.page !== secondLine.page ||
      firstLine.angle !== secondLine.angle ||
      secondLine.y > firstLine.y
      ? Number.POSITIVE_INFINITY
      : firstLine.y - secondLine.y;
  };
  /** A paragraph runs over a page break when its line there is full and unfinished. */
  const continuesOnNextPage = (left: Line, right: Line): boolean =>
    left.angle === right.angle &&
    left.size === body &&
    right.size === body &&
    !left.mono &&
    !right.mono &&
    isFull(left) &&
    !endsSentence(left) &&
    Option.isNone(markerOf(right));

  while (index < lines.length) {
    const line = lines[index]!;

    if (isHeading(line)) {
      const group = [line];
      index++;
      while (
        index < lines.length &&
        lines[index]!.size === line.size &&
        isHeading(lines[index]!) &&
        gapBefore(index) <= line.size * 1.45
      )
        group.push(lines[index++]!);
      // headings are usually set bold throughout; that's the heading's look, not emphasis
      const allBold = group.every((left) => left.runs.every((run) => run.bold));
      const title = outlineTitle(group.map((left) => left.text).join(" "));
      const item = outline.find((outlineItem) => outlineItem.title === title);
      const level = item === undefined ? levelOf(line.size) : Math.min(6, item.depth);
      const { id, lines: own } = titleLines(allBold ? unbolded(group) : group);
      runs.push({
        lines: group,
        blocks: [new Header({ level, attr: idOf(id), content: linesToInlines(own) })],
      });
      continue;
    }

    if (line.mono) {
      const group = [line];
      index++;
      while (
        index < lines.length &&
        lines[index]!.mono &&
        !isHeading(lines[index]!) &&
        gapBefore(index) <= leading * 3
      )
        group.push(lines[index++]!);
      runs.push({ lines: group, blocks: [new CodeBlock({ text: codeText(group) })] });
      continue;
    }

    if (Option.exists(markerOf(line), (marker) => marker.begins)) {
      const items: Item[] = [];
      const start = index;
      while (index < lines.length) {
        const left = lines[index]!;
        const option = markerOf(left);
        if (Option.isNone(option) || isHeading(left) || left.mono) break;
        if (Array.isReadonlyArrayNonEmpty(items) && gapBefore(index) > breakGap * 1.25) break;
        const item: Item = {
          markerX: left.x0,
          marker: option.value,
          lines: [
            {
              runs: dropChars(left.runs, option.value.length),
              text: left.text.slice(option.value.length),
            },
          ],
        };
        items.push(item);
        index++;
        // continuation lines: indented past the marker, no marker of their own
        while (index < lines.length) {
          const current = lines[index]!;
          if (
            Option.isSome(markerOf(current)) ||
            isHeading(current) ||
            current.mono ||
            gapBefore(index) > breakGap ||
            current.x0 <= left.x0 + current.size * 0.5
          )
            break;
          item.lines.push({ runs: current.runs, text: current.text });
          index++;
        }
      }
      runs.push({ lines: lines.slice(start, index), blocks: buildList(items, body) });
      continue;
    }

    const group = [line];
    index++;
    while (index < lines.length) {
      const left = lines[index]!;
      if (
        isHeading(left) ||
        left.mono ||
        gapBefore(index) > breakGap ||
        Math.abs(left.size - line.size) > 0.75
      )
        break;
      if (Option.exists(markerOf(left), (marker) => marker.begins)) break;
      // a first-line indent starts a new paragraph
      if (left.x0 > group[group.length - 1]!.x0 + left.size * 1.5 && group.length > 1) break;
      group.push(left);
      index++;
    }
    runs.push({ lines: group, blocks: [new Para({ content: linesToInlines(group) })] });
  }
  return withPictures(runs, pictures);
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

/** Whether `text` is one printable ASCII character (no control, no whitespace). */
const isPrintableAscii = (text: string): boolean => {
  if (text.length !== 1) return false;
  const code = text.charCodeAt(0);
  return code > 0x20 && code < 0x7f;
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
  "Form",
];

/** Structure types that only group the blocks in them. */
const GROUPING_TYPES: ReadonlyArray<string> = [
  "Document",
  "Part",
  "Art",
  "Sect",
  "Div",
  "NonStruct",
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

const isElement = (structNode: StructNode): structNode is StructElement =>
  Predicate.isTagged(structNode, "Element");

const contentKey = (page: number, mcid: number): string => `${page}:${mcid}`;

/** The marked content under a node, in reading order. */
const contentOf = (node: StructNode): MarkedContent[] =>
  isElement(node) ? node.kids.flatMap(contentOf) : [node];

/** Whether an element goes on in the paragraph around it: one of inline text, or a picture in a paragraph. */
const isInline = (elem: StructElement, parent: StructElement): boolean =>
  (INLINE_TYPES.includes(elem.type) || (elem.type === "Figure" && parent.type === "P")) &&
  !Option.contains(elem.placement, "Block");

/** The alternate text of each piece of marked content, from the innermost element that has one. */
const altTexts = (tree: StructElement): ReadonlyMap<string, string> => {
  const alts = new Map<string, string>();
  const visit = (elem: StructElement): void => {
    if (Option.isSome(elem.alt)) {
      const alt = elem.alt.value;
      contentOf(elem).forEach(({ page, mcid }) => alts.set(contentKey(page, mcid), alt));
    }
    elem.kids.filter(isElement).forEach(visit);
  };
  visit(tree);
  return alts;
};

/** What an element says of the look of its text, if anything. That a link is underlined is the look of links. */
const lookOf = ({ type, baselineShift, decoration }: StructElement): Option.Option<TaggedLook> => {
  const look = Option.match(baselineShift, {
    onNone: (): TaggedLook => ({}),
    onSome: (shift): TaggedLook => ({ script: shift > 0 ? "Superscript" : "Subscript" }),
  });
  if (Option.contains(decoration, "Underline") && type !== "Link")
    return Option.some({ ...look, underline: true });
  if (Option.contains(decoration, "LineThrough")) return Option.some({ ...look, strike: true });
  return Option.as(baselineShift, look);
};

/** The look of each piece of marked content that the tags give one, from all of the elements around it. */
const taggedLooks = (tree: StructElement): ReadonlyMap<string, TaggedLook> => {
  const looks = new Map<string, TaggedLook>();
  const visit = (elem: StructElement): void => {
    const own = lookOf(elem);
    if (Option.isSome(own))
      contentOf(elem).forEach(({ page, mcid }) => {
        const key = contentKey(page, mcid);
        looks.set(key, { ...looks.get(key), ...own.value });
      });
    elem.kids.filter(isElement).forEach(visit);
  };
  visit(tree);
  return looks;
};

const withLook = (glyph: LaidGlyph, tagged: Option.Option<TaggedLook>): LaidGlyph =>
  Option.isNone(tagged) ? glyph : { ...glyph, tagged: tagged.value };

/** Pictures by the marked content they are in. */
interface ContentPictures {
  readonly pictures: ReadonlyMap<string, ReadonlyArray<Picture>>;
  /** What stands for the content of those that are in none the tree owns. */
  readonly loose: ReadonlyArray<MarkedContent>;
}

const picturesByContent = (
  pictures: ReadonlyArray<Picture>,
  owned: HashSet.HashSet<string>,
): ContentPictures => {
  const byContent = new Map<string, Array<Picture>>();
  const loose: Array<MarkedContent> = [];
  pictures.forEach((picture, index) => {
    const { page } = picture;
    const own = Option.filter(picture.mcid, (mcid) => HashSet.has(owned, contentKey(page, mcid)));
    // one the tree doesn't have gets an id that no other content does
    const mcid = Option.getOrElse(own, () => -0.5 - index);
    if (Option.isNone(own)) loose.push({ _tag: "Content", page, mcid });
    const key = contentKey(page, mcid);
    byContent.set(key, [...(byContent.get(key) ?? []), picture]);
  });
  return { pictures: byContent, loose };
};

/** A paragraph of some marked content. */
const paragraphOf = (content: MarkedContent): StructElement => ({
  _tag: "Element",
  type: "P",
  ownType: "P",
  kids: [content],
  listNumbering: Option.none(),
  placement: Option.none(),
  baselineShift: Option.none(),
  decoration: Option.none(),
  alt: Option.none(),
  cell: Option.none(),
});

/**
 * The tree with `loose` content in it, which it does not own: text that was put
 * on a page later, each after the last block that has anything on that page.
 */
const withLoose = (root: StructElement, loose: ReadonlyArray<MarkedContent>): StructElement => {
  if (Array.isReadonlyArrayEmpty(loose)) return root;
  const isGroup = (node: StructNode): node is StructElement =>
    isElement(node) && GROUPING_TYPES.includes(node.type);
  const lastOn = new Map<number, StructNode>();
  const visit = (elem: StructElement): void =>
    elem.kids.forEach((kid) => {
      if (isGroup(kid)) visit(kid);
      else contentOf(kid).forEach(({ page }) => lastOn.set(page, kid));
    });
  visit(root);
  const after = new Map<StructNode, Array<StructElement>>();
  const rest: Array<StructElement> = [];
  for (const content of loose) {
    const block = lastOn.get(content.page);
    if (block === undefined) rest.push(paragraphOf(content));
    else after.set(block, [...(after.get(block) ?? []), paragraphOf(content)]);
  }
  const rebuilt = (elem: StructElement): StructElement => ({
    ...elem,
    kids: elem.kids.flatMap((kid) =>
      isGroup(kid) ? [rebuilt(kid)] : [kid, ...(after.get(kid) ?? [])],
    ),
  });
  const whole = rebuilt(root);
  return { ...whole, kids: [...whole.kids, ...rest] };
};

/**
 * Blocks from a tagged PDF's structure tree: headings at their tagged level,
 * paragraphs, lists (ordered or not by their `/ListNumbering`), block code
 * and block quotes, each made of the text its marked content shows (styled
 * and linked as the layout reader does). None when the tree owns too
 * little of the visible text to trust (an inconsistent or partial tree), so
 * the caller falls back to {@link layoutBlocks}.
 */
export const structureBlocks = (
  source: ReadonlyArray<PageText>,
  tree: StructElement,
  pictures: ReadonlyArray<Picture> = [],
): Option.Option<Block[]> => {
  const pages = source.map(laidOut);
  // Each page's glyphs by MCID, in content order, and how much of the
  // visible text the tree owns: one pass over the glyphs, which go by in runs
  // of one MCID, so a key is built (and looked up) once per run, not per
  // glyph.
  const byContent: Record<string, Array<LaidGlyph>> = {};
  const owned = HashSet.fromIterable(
    contentOf(tree).map((markedContent) => contentKey(markedContent.page, markedContent.mcid)),
  );
  const looks = taggedLooks(tree);
  /** The annotations the tree has no place for, as those added to the file later. */
  const loose: Array<MarkedContent> = [];
  let visible = 0;
  let covered = 0;
  pages.forEach((page, index) => {
    // MCIDs are non-negative, so -1 is no run yet
    let runMcid = -1;
    let run: Array<LaidGlyph> = [];
    let runOwned = false;
    let look = Option.none<TaggedLook>();
    page.glyphs.forEach((glyph) => {
      if (Option.isSome(glyph.mcid) && glyph.mcid.value !== runMcid) {
        runMcid = glyph.mcid.value;
        const key = contentKey(index, runMcid);
        run = byContent[key] ??= [];
        runOwned = HashSet.has(owned, key);
        look = Option.fromUndefinedOr(looks.get(key));
        if (isAnnotationMcid(runMcid) && !runOwned && Array.isReadonlyArrayEmpty(run))
          loose.push({ _tag: "Content", page: index, mcid: runMcid });
      }
      if (glyph.artifact) return;
      if (Option.isSome(glyph.mcid)) run.push(withLook(glyph, look));
      if (!runOwned && Option.exists(glyph.mcid, isAnnotationMcid)) return;
      if (!glyph.upright || (!isPrintableAscii(glyph.text) && glyph.text.trim() === "")) return;
      visible++;
      if (Option.isSome(glyph.mcid) && runOwned) covered++;
    });
  });
  const shown = picturesByContent(pictures, owned);
  // pages of pictures alone are in order too, if the tree has them
  const hasContent = visible > 0 || shown.loose.length < pictures.length;
  if (!hasContent || covered < visible * TREE_COVERAGE) return Option.none();

  loose.push(...shown.loose);
  const alts = altTexts(tree);

  /** The lines the marked content shows: its glyphs, laid out page by page. */
  const linesOf = (content: ReadonlyArray<MarkedContent>): Line[] =>
    // consecutive content on one page is laid out together, so a line made of
    // several sequences (a paragraph's text and a link in it) stays one line
    (Array.isReadonlyArrayNonEmpty(content)
      ? Array.groupWith(content, (left, right) => left.page === right.page)
      : []
    ).flatMap((run) => {
      const page = run[0].page;
      const pageText = pages[page];
      const glyphs = run.flatMap(
        (markedContent) => byContent[contentKey(markedContent.page, markedContent.mcid)] ?? [],
      );
      return pageText === undefined ? [] : buildLines({ ...pageText, glyphs }, page);
    });

  /** What the marked content shows: its text, and its pictures after the text of the content they are in. */
  const inlinesOf = (
    content: ReadonlyArray<MarkedContent>,
    look: (lines: ReadonlyArray<Line>) => ReadonlyArray<Line> = (lines) => lines,
  ): ReadonlyArray<Inline> => {
    const parts: Array<Part> = [];
    let text: Array<MarkedContent> = [];
    const flush = (): void => {
      const inlines = linesToInlines(look(linesOf(text)), "tagged");
      const ink = text
        .flatMap(({ page, mcid }) => byContent[contentKey(page, mcid)] ?? [])
        .filter((glyph) => glyph.text.trim() !== "");
      const page = text[0]?.page ?? 0;
      text = [];
      const [first, last] = [ink[0], ink.at(-1)];
      if (Array.isReadonlyArrayEmpty(inlines) || first === undefined || last === undefined) return;
      parts.push({
        inlines,
        start: edgeOfGlyph(page, first, 0),
        end: edgeOfGlyph(page, last, last.width),
      });
    };
    content.forEach((marked) => {
      text.push(marked);
      const key = contentKey(marked.page, marked.mcid);
      const own = shown.pictures.get(key);
      if (own === undefined) return;
      flush();
      parts.push(...own.map((picture) => picturePart(picture, alts.get(key))));
    });
    flush();
    const out: Inline[] = [];
    parts.forEach(({ inlines, start }, index) => {
      const before = parts[index - 1];
      if (before !== undefined && !meets(before.end, start)) out.push(new SoftBreak());
      out.push(...inlines);
    });
    return out;
  };

  /** The blocks of a container: inline content between its block elements becomes paragraphs. */
  const blocksOf = (elem: StructElement): Block[] => {
    const out: Block[] = [];
    let pending: MarkedContent[] = [];
    const flush = (): void => {
      const content = inlinesOf(pending);
      if (Array.isReadonlyArrayNonEmpty(content)) out.push(new Para({ content }));
      pending = [];
    };
    elem.kids.forEach((kid) => {
      if (!isElement(kid)) pending.push(kid);
      else if (isInline(kid, elem)) pending.push(...contentOf(kid));
      else {
        flush();
        out.push(...blockOf(kid));
      }
    });
    flush();
    return out;
  };

  const heading = (elem: StructElement, level: number): Block[] => {
    const marked = contentOf(elem);
    // a heading is set bold throughout as its look, not as emphasis
    const allBold = linesOf(marked).every((line) => line.runs.every((run) => run.bold));
    const [start] = marked;
    // a heading that starts with a picture has the picture's id
    const [pictured] =
      start === undefined ? [] : (shown.pictures.get(contentKey(start.page, start.mcid)) ?? []);
    let id = Option.map(Option.fromUndefinedOr(pictured?.anchors?.[0]), (anchor) => anchor.id);
    let isFirst = pictured === undefined;
    const content = inlinesOf(marked, (lines) => {
      const own = allBold ? unbolded(lines) : lines;
      if (!isFirst) return own;
      isFirst = false;
      const title = titleLines(own);
      id = title.id;
      return title.lines;
    });
    const [first, ...rest] = content;
    const isOwnId =
      first !== undefined &&
      Predicate.isTagged(first, "Span") &&
      Option.isSome(id) &&
      Option.contains(
        Option.flatMap(first.attr, (attr) => attr.id),
        id.value,
      );
    return first === undefined
      ? []
      : [new Header({ level, attr: idOf(id), content: isOwnId ? rest : content })];
  };

  const list = (elem: StructElement): Block[] => {
    const items: Block[][] = [];
    const labels: string[] = [];
    elem.kids.forEach((kid) => {
      if (!isElement(kid)) return;
      if (kid.type === "LI") {
        const label = kid.kids.find((key) => isElement(key) && key.type === "Lbl");
        const labelLines = label === undefined ? [] : linesOf(contentOf(label));
        labels.push(labelLines.map((line) => line.text).join(" "));
        // a link to the label leads to the item
        const ids = labelLines.flatMap(({ runs }) =>
          runs.flatMap(({ anchors }) => anchorSpans(anchors)),
        );
        const body = blocksOf({ ...kid, kids: kid.kids.filter((key) => key !== label) });
        // an item's first paragraph is a tight one, as the layout reader reads it
        const [first, ...rest] = body;
        items.push(
          first !== undefined && Predicate.isTagged(first, "Para")
            ? [new Plain({ content: [...ids, ...first.content] }), ...rest]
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
    if (Array.isReadonlyArrayEmpty(items)) return [];
    const numbering = elem.listNumbering;
    const firstLabel = labels[0] ?? "";
    const marker = markerOf({ text: `${firstLabel} x` });
    const ordered = Option.exists(numbering, (name) => ORDERED_NUMBERING.includes(name))
      ? true
      : Option.exists(numbering, (name) => BULLET_NUMBERING.includes(name))
        ? false
        : Option.exists(marker, (match) => match.ordered);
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
    const match = /^H([1-6])?$/.exec(elem.type);
    if (match !== null) return heading(elem, match[1] === undefined ? 1 : Number(match[1]));
    // a custom "Heading 1" type is a heading, even when the role map makes it a
    // plain `P` (as LibreOffice's does)
    const named = /^heading\s*([1-6])$/i.exec(elem.ownType);
    if (named !== null) return heading(elem, Number(named[1]));
    if (elem.type === "L") return list(elem);
    if (elem.type === "Table") {
      return [
        ...tableBlocks(elem, { blocksOf, inlinesOf: (caption) => inlinesOf(contentOf(caption)) }),
      ];
    }
    if (elem.type === "Code") {
      const lines = linesOf(contentOf(elem));
      const own = contentOf(elem).flatMap(
        ({ page, mcid }) => shown.pictures.get(contentKey(page, mcid)) ?? [],
      );
      return [
        ...(Array.isReadonlyArrayEmpty(lines) ? [] : [new CodeBlock({ text: codeText(lines) })]),
        ...pictureBlocks(own),
      ];
    }
    if (elem.type === "BlockQuote") {
      const content = blocksOf(elem);
      return Array.isReadonlyArrayEmpty(content) ? [] : [new BlockQuote({ content })];
    }
    // P, and the grouping elements (Document, Part, Sect, Div, Art, …)
    return blocksOf(elem);
  };

  return Option.some(blocksOf(withLoose(tree, loose)));
};
