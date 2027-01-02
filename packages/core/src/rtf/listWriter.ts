/** Lists as RTF: the two list tables, and what an item's paragraph says of its list. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { BulletList, ListNumberStyle, OrderedList } from "../schema/index.ts";

/** The deepest level of a list. */
const LAST_LEVEL = 8;

/** How far each level is indented past the one around it, and its number before its text, in twips. */
const STEP = 720;
const HANGING = 360;

const indentAt = (level: number): number => STEP * (level + 1);

/** What the items of a list have on their paragraphs. */
export interface ListParagraphs {
  /** The left indent of the items, which the other blocks in them share. */
  readonly indent: number;
  /** What comes before the item at `index`: its number as text, for readers without lists. */
  readonly label: (index: number) => string;
  /** The words that make a paragraph an item. */
  readonly words: string;
}

const ROMAN = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
] as const;

const roman = (value: number): string =>
  ROMAN.reduce(
    ({ out, rest }, [worth, letters]) => ({
      out: out + letters.repeat(Math.floor(rest / worth)),
      rest: rest % worth,
    }),
    { out: "", rest: value },
  ).out;

/** As Word counts past `z`: the letter again, twice. */
const alphabetic = (value: number): string =>
  value < 1
    ? `${value}`
    : String.fromCharCode(97 + ((value - 1) % 26)).repeat(Math.ceil(value / 26));

interface NumberFormat {
  /** Its `\levelnfc`. */
  readonly code: number;
  readonly format: (value: number) => string;
}

const DECIMAL: NumberFormat = { code: 0, format: String };

const NUMBER_FORMATS: ReadonlyMap<ListNumberStyle, NumberFormat> = new Map([
  ["upper-roman", { code: 1, format: (value) => roman(value).toUpperCase() }],
  ["lower-roman", { code: 2, format: roman }],
  ["upper-alpha", { code: 3, format: (value) => alphabetic(value).toUpperCase() }],
  ["lower-alpha", { code: 4, format: alphabetic }],
]);

/** What is before and after a list's numbers. */
const delimiters = (list: OrderedList): readonly [before: string, after: string] => {
  const delim = Option.getOrElse(list.numberDelim, () => "default" as const);
  return [delim === "two-parens" ? "(" : "", delim === "default" || delim === "period" ? "." : ")"];
};

const numberFormat = (list: OrderedList): NumberFormat =>
  Option.getOrElse(
    Option.flatMapNullishOr(list.numberStyle, (style) => NUMBER_FORMATS.get(style)),
    () => DECIMAL,
  );

const startOf = (list: OrderedList): number =>
  Math.max(0, Math.round(Option.getOrElse(list.start, () => 1)));

/** The nine levels of a definition, each with the format `code` and the text `text` gives. */
const levels = (code: number, text: (level: number) => string): string =>
  Array.from(
    { length: LAST_LEVEL + 1 },
    (_, level) =>
      `{\\listlevel\\levelnfc${code}\\levelnfcn${code}\\leveljc0\\leveljcn0\\levelfollow0\\levelstartat1` +
      `${text(level)}\\fi-${HANGING}\\li${indentAt(level)}}`,
  ).join("");

const BULLETS = levels(23, () => "{\\leveltext\\'01\\u8226 ?;}{\\levelnumbers;}");

/** A definition whose levels have only their own numbers, as the lists here do. */
const numbers = (list: OrderedList): string => {
  const [before, after] = delimiters(list);
  const length = before.length + 1 + after.length;
  return levels(
    numberFormat(list).code,
    (level) =>
      `{\\leveltext\\'0${length}${before}\\'0${level}${after};}{\\levelnumbers\\'0${before.length + 1};}`,
  );
};

/** The lists of a document, gathered as its blocks are written: the header has the tables. */
export class ListTablesWriter {
  /** Each definition's levels, and its id. */
  private readonly definitions = new Map<string, number>();
  private readonly instances: Array<string> = [];

  /** Add a list whose items are at `level`, deeper ones being taken as the deepest there is. */
  add(list: BulletList | OrderedList, level: number): ListParagraphs {
    const ilvl = Math.min(level, LAST_LEVEL);
    const ordered = Predicate.isTagged(list, "OrderedList") ? Option.some(list) : Option.none();
    const definition = Option.match(ordered, { onNone: () => BULLETS, onSome: numbers });
    const id = this.definitions.get(definition) ?? this.definitions.size + 1;
    this.definitions.set(definition, id);
    // each list starts its own level over, which the definition would go on counting
    const starts = Option.match(ordered, {
      onNone: () => "\\listoverridecount0",
      onSome: (found) =>
        `\\listoverridecount${ilvl === 0 ? 1 : LAST_LEVEL + 1}${"{\\lfolevel}".repeat(ilvl)}` +
        `{\\lfolevel\\listoverridestartat\\levelstartat${startOf(found)}}` +
        (ilvl === 0 ? "" : "{\\lfolevel}".repeat(LAST_LEVEL - ilvl)),
    });
    const number = this.instances.length + 1;
    this.instances.push(`{\\listoverride\\listid${id}${starts}\\ls${number}}`);
    return {
      indent: indentAt(ilvl),
      label: (index) =>
        Option.match(ordered, {
          onNone: () => "\\u8226 ?",
          onSome: (found) => {
            const [before, after] = delimiters(found);
            return before + numberFormat(found).format(startOf(found) + index) + after;
          },
        }),
      words: `\\fi-${HANGING}\\li${indentAt(ilvl)}\\ls${number}${ilvl === 0 ? "" : `\\ilvl${ilvl}`}`,
    };
  }

  /** The tables, for the header; empty without any list. */
  render(eol: string): string {
    if (this.definitions.size === 0) return "";
    const lists = Array.from(
      this.definitions,
      ([definition, id]) =>
        `{\\list\\listtemplateid${id}\\listhybrid${definition}{\\listname ;}\\listid${id}}`,
    );
    return (
      `{\\*\\listtable${lists.join(eol)}}${eol}` +
      `{\\*\\listoverridetable${this.instances.join("")}}${eol}`
    );
  }
}
