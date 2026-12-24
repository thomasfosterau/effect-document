/**
 * Mapping between schema spreadsheet cells and SpreadsheetML cell representations.
 * A date is a number in a cell styled as one (`dates.ts`).
 */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { cell, type CellFormula, cellToText, type FontProps, type SheetCell } from "../../index.ts";
import { cellOfText, decodeXstring, type SharedString } from "./cellText.ts";
import { serialOf } from "./dates.ts";
import { renameSheetReferences, type SheetRenames } from "./formula.ts";
import { richTextRunsXml } from "./richText.ts";
import { runFontXml } from "./styleSheet.ts";
import { type CellStyles, lookOf, NO_STYLES } from "./styles.ts";
import { escapeXml, findChild, type XmlElement } from "../shared/xml.ts";

// ============================================================================
// Writing: SheetCell -> SpreadsheetML <c> fragment
// ============================================================================

/**
 * Encode a string as SpreadsheetML ST_Xstring: characters XML 1.0 can't carry
 * (C0 controls other than tab, LF and CR, lone surrogates, U+FFFE/U+FFFF)
 * become `_xHHHH_`, and the underscore of a literal `_xHHHH_` is escaped as
 * `_x005F_` so it survives decoding. The inverse of {@link decodeXstring}.
 */
export const encodeXstring = (s: string): string =>
  s.replace(
    // oxlint-disable-next-line eslint/no-control-regex -- the C0 controls are among the characters to encode
    /_(?=x[0-9A-Fa-f]{4}_)|[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    (ch) => `_x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}_`,
  );

/** Escape and ST_Xstring-encode text for a SpreadsheetML element. */
export const escapeXstring = (s: string): string => escapeXml(encodeXstring(s));

/** Accumulates the shared strings table while rendering cells. */
/** A rich entry of the writer's shared-string table: its `<si>` content, ready to write. */
export interface RichEntry {
  readonly runsXml: string;
}

export class SharedStrings {
  private readonly indices = new Map<string, number>();
  private readonly richIndices = new Map<string, number>();
  private readonly entries: Array<string | RichEntry> = [];
  private references = 0;

  intern(value: string): number {
    this.references++;
    const existing = this.indices.get(value);
    if (existing !== undefined) return existing;
    const index = this.entries.length;
    this.indices.set(value, index);
    this.entries.push(value);
    return index;
  }

  /** Intern a rich string by its runs' XML (`<r>`…), shared with any cell whose runs read the same. */
  internRich(runsXml: string): number {
    this.references++;
    const existing = this.richIndices.get(runsXml);
    if (existing !== undefined) return existing;
    const index = this.entries.length;
    this.richIndices.set(runsXml, index);
    this.entries.push({ runsXml });
    return index;
  }

  /** The table's entries in index order: each a plain string, or a rich one's runs. */
  get strings(): ReadonlyArray<string | RichEntry> {
    return this.entries;
  }

  /** The number of cells referring to the table (`sst@count`). */
  get count(): number {
    return this.references;
  }
}

/** A cell as SpreadsheetML: its `t` attribute (`none` for the default, a number) and its inner XML. */
export interface RenderedCell {
  readonly type: Option.Option<string>;
  readonly inner: string;
}

/**
 * What {@link cellToSpreadsheetMl} renders a `NaN` or `±Infinity` number as:
 * the `#NUM!` error cell, as one shared object so the writer can spot it by
 * identity (and report it) without a per-cell check.
 */
export const NON_FINITE_CELL: RenderedCell = {
  type: Option.some("e"),
  inner: "<v>#NUM!</v>",
};

/** A cell with an explicit type. */
const rendered = (type: string, inner: string): Option.Option<RenderedCell> =>
  Option.some({ type: Option.some(type), inner });

/** A formula's `<f>` with its cached result after it, the cell typed by that result. */
const resultXml = (f: string, result: CellFormula["result"]): RenderedCell => {
  const typed = (type: string, value: string): RenderedCell => ({
    type: Option.some(type),
    inner: `${f}<v>${value}</v>`,
  });
  return Option.match(result, {
    onNone: () => ({ type: Option.none(), inner: f }),
    onSome: (value) =>
      Predicate.isNumber(value)
        ? { type: Option.none(), inner: `${f}<v>${value}</v>` }
        : Predicate.isBoolean(value)
          ? typed("b", value ? "1" : "0")
          : Predicate.isString(value)
            ? typed("str", escapeXstring(value))
            : typed("e", escapeXstring(value.value)),
  });
};

/** A formula's cached result, from the cell its `<v>` would be without the formula. */
const resultOf = (c: SheetCell): CellFormula["result"] =>
  Match.value(c).pipe(
    Match.tag("CellNumber", "CellBoolean", "CellText", (n) => Option.some(n.value)),
    Match.tag("CellError", (n) => Option.some(n)),
    Match.tag("CellBlank", () => Option.none()),
    Match.orElse((n) => Option.some(cellToText(n))),
  );

/**
 * Render a cell as a SpreadsheetML `<c>` element body: none for a blank cell, which
 * holds nothing. `renames` are the sheets written under another name, and
 * `font` is the document's.
 */
export const cellToSpreadsheetMl = (
  c: SheetCell,
  sharedStrings: SharedStrings,
  renames: SheetRenames,
  font: Option.Option<FontProps> = Option.none(),
): Option.Option<RenderedCell> => {
  // a branch per cell type; `Match.valueTags` keeps the mapping exhaustive
  const shared = (text: string) => rendered("s", `<v>${sharedStrings.intern(text)}</v>`);
  return Match.valueTags(c, {
    CellBlank: () => Option.none(),
    // SpreadsheetML numbers are finite; NaN and ±Infinity become #NUM!.
    CellNumber: (n) =>
      Number.isFinite(n.value)
        ? Option.some({ type: Option.none(), inner: `<v>${String(n.value)}</v>` })
        : Option.some(NON_FINITE_CELL),
    CellBoolean: (n) => rendered("b", `<v>${n.value ? "1" : "0"}</v>`),
    CellError: (n) => rendered("e", `<v>${escapeXstring(n.value)}</v>`),
    // SpreadsheetML stores formulas without the leading "=".
    CellFormula: (n) =>
      Option.some(
        resultXml(
          `<f>${escapeXstring(renameSheetReferences(n.formula.replace(/^=/, ""), renames))}</f>`,
          n.result,
        ),
      ),
    CellText: (n) => shared(n.value),
    CellDate: (n) =>
      Option.match(serialOf(n.value), {
        onNone: () => shared(n.value.toISOString()),
        onSome: (serial) => Option.some({ type: Option.none(), inner: `<v>${serial}</v>` }),
      }),
    CellRichText: (n) =>
      rendered(
        "s",
        `<v>${sharedStrings.internRich(richTextRunsXml(n.runs, escapeXstring, runFontXml(n.style, font)))}</v>`,
      ),
  });
};

// ============================================================================
// Reading: SpreadsheetML <c> element -> SheetCell
// ============================================================================

export { decodeXstring } from "./cellText.ts";

/**
 * Concatenate all `<t>` descendants of an element (handles rich-text runs),
 * skipping phonetic guides (`<rPh>`), which annotate the base text rather
 * than belong to it.
 */
export const collectText = (element: XmlElement): string => {
  let result = "";
  const visit = (el: XmlElement): void => {
    if (el.name === "t") {
      result += el.text;
      return;
    }
    if (el.name === "rPh") return;
    for (const child of el.children) visit(child);
  };
  visit(element);
  return decodeXstring(result);
};

/** A cell's style index, or -1 without one. */
const styleOf = (c: XmlElement): number => {
  const s = c.attrs["s"] ?? "";
  return /^\d{1,15}$/.test(s) ? Number(s) : -1;
};

/**
 * Convert a parsed SpreadsheetML `<c>` element into a typed cell.
 *
 * `formula` overrides the `<f>` text; the reader passes it for the dependent
 * cells of a shared formula, whose `<f>` is empty. A formula's result has no
 * type for a date, so one stays a number.
 */
export const spreadsheetMlToCell = (
  c: XmlElement,
  sharedStrings: ReadonlyArray<SharedString>,
  formula?: string,
  styles: CellStyles = NO_STYLES,
): SheetCell => {
  const v = findChild(c, "v");

  // A formula cell carries an <f> element; round-trip it as a CellFormula
  // (with its cached <v> result) rather than flattening to the result text.
  const f = findChild(c, "f");
  const is = findChild(c, "is");
  const value = cellOfText(
    c.attrs["t"] ?? "n",
    Option.fromUndefinedOr(v?.text),
    Option.map(Option.fromUndefinedOr(is), collectText),
    sharedStrings,
  );
  return lookOf<SheetCell>(
    styles,
    styleOf(c),
    f === undefined
      ? value
      : cell.formula(formula ?? decodeXstring(f.text), Option.getOrUndefined(resultOf(value))),
  );
};
