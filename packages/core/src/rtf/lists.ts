/**
 * The lists of an RTF source. Word 97 and later keep them in two tables
 * (`\listtable`, `\listoverridetable`) that a paragraph refers to by `\lsN`
 * and `\ilvlN`; Word 6 and RichEdit describe the numbering in each paragraph
 * (`\pn`).
 */

import * as Option from "effect/Option";
import type { ListNumberDelim, ListNumberStyle } from "../schema/index.ts";
import { ListCounters, type ListEntry } from "../io/lists.ts";

/** The number formats (`\levelnfcN`) a list can say it has; any other ordered one is left unsaid, as decimal is. */
const NUMBER_STYLES: ReadonlyMap<number, ListNumberStyle> = new Map([
  [1, "upper-roman"],
  [2, "lower-roman"],
  [3, "upper-alpha"],
  [4, "lower-alpha"],
]);

/** The formats without a number: bullets, and nothing at all, whose paragraphs are no items. */
const BULLET = 23;
const NOTHING = 255;

/** The punctuation around the number of a level: none for a full stop, the usual one. */
const delimOf = (before: string, after: string): Option.Option<ListNumberDelim> =>
  after.startsWith(")")
    ? Option.some(before.endsWith("(") ? "two-parens" : "one-paren")
    : Option.none();

/** An indent in twips, as a list and the blocks that continue its items share it; none for none. */
export const indentOf = (twips: number): Option.Option<number> =>
  twips > 0 ? Option.some(twips) : Option.none();

/** A level of a list, from its `\listlevel`. */
interface Level {
  format: number;
  start: number;
  indent: number;
  /** Its `\leveltext`: a length, then that many characters, a level's number being the character of its index. */
  text: string;
}

const newLevel = (): Level => ({ format: 0, start: 1, indent: 0, text: "" });

const levelDelim = ({ text }: Level): Option.Option<ListNumberDelim> => {
  const shown = text.slice(1, 1 + text.charCodeAt(0));
  const at = Array.from(shown).findLastIndex((char) => char.charCodeAt(0) < 9);
  return at === -1 ? Option.none() : delimOf(shown.slice(0, at), shown.slice(at + 1));
};

/** A list a paragraph can be in (`\listoverride`): its definition, and the levels it changes or starts at another number. */
interface Instance {
  definition: number;
  readonly levels: Map<number, Level>;
  readonly starts: Map<number, number>;
}

/** The two list tables, filled in as their control words are read. */
export class ListTables {
  private readonly definitions = new Map<number, ReadonlyArray<Level>>();
  private readonly instances = new Map<number, Instance>();
  private readonly counters = new ListCounters();

  // the definition, or the instance, being read
  private levels: Array<Level> = [];
  private instance = Option.none<Instance>();
  /** The level being read, its index where it is an instance's, and whether that one starts at a number of its own. */
  private level = newLevel();
  private index = -1;
  private startsOver = false;

  /** A control word of either table. */
  word(word: string, count: number): void {
    if (word === "list") {
      this.levels = [];
      this.instance = Option.none();
    } else if (word === "listoverride") {
      this.instance = Option.some({ definition: 0, levels: new Map(), starts: new Map() });
      this.index = -1;
    } else if (word === "lfolevel") {
      this.index += 1;
      this.startsOver = false;
    } else if (word === "listoverridestartat") this.startsOver = true;
    else if (word === "listid") {
      if (Option.isSome(this.instance)) this.instance.value.definition = count;
      else this.definitions.set(count, this.levels);
    } else if (word === "ls" && Option.isSome(this.instance))
      this.instances.set(count, this.instance.value);
    else this.levelWord(word, count);
  }

  /** A character of a level's text, by its code. */
  character(code: number): void {
    this.level.text += String.fromCharCode(code);
  }

  private levelWord(word: string, count: number): void {
    if (word === "listlevel") {
      this.level = newLevel();
      if (Option.isSome(this.instance)) this.instance.value.levels.set(this.index, this.level);
      else this.levels.push(this.level);
    } else if (word === "levelnfc" || word === "levelnfcn") this.level.format = count;
    else if (word === "li") this.level.indent = count;
    else if (word === "levelstartat") {
      if (Option.isNone(this.instance)) this.level.start = count;
      else if (this.startsOver) this.instance.value.starts.set(this.index, count);
    }
  }

  /**
   * The place in its list of the next item at level `ilvl` of the list `ls`,
   * indented by `indent`, or as its level is if that is 0; none if no table
   * defines it, or it shows nothing. Call it once an item, in order, as it counts them.
   */
  next(ls: number, ilvl: number, indent: number): Option.Option<ListEntry> {
    const instance = this.instances.get(ls);
    const level =
      instance?.levels.get(ilvl) ?? this.definitions.get(instance?.definition ?? 0)?.[ilvl];
    if (instance === undefined || level === undefined || level.format === NOTHING)
      return Option.none();
    const start = this.counters.next({
      definition: `${instance.definition}`,
      list: `${ls}`,
      level: ilvl,
      start: level.start,
      override: Option.fromUndefinedOr(instance.starts.get(ilvl)),
    });
    return Option.some({
      kind: level.format === BULLET ? "bullet" : "ordered",
      level: ilvl,
      key: `${ls}`,
      restart: false,
      start,
      indent: indentOf(indent === 0 ? level.indent : indent),
      numberStyle: Option.fromUndefinedOr(NUMBER_STYLES.get(level.format)),
      numberDelim: levelDelim(level),
    });
  }
}

/** The formats of Word 6, as the numbers of the later ones. */
const WORD6_FORMATS: ReadonlyMap<string, number> = new Map([
  ["pndec", 0],
  ["pnucrm", 1],
  ["pnlcrm", 2],
  ["pnucltr", 3],
  ["pnlcltr", 4],
]);

/** A paragraph's own numbering (`\pn`). */
export class ParagraphNumbering {
  /** Whether the paragraph is numbered: `\pnlvlcont` says it is not. */
  private isItem = false;
  /** Its level (`\pnlvlN`); the simple kinds have only their indent. */
  private level = Option.none<number>();
  private format = 0;
  private start = 1;
  private before = "";
  private after = "";

  /** A control word of the `\pn` group. */
  word(word: string, count: number): void {
    if (word === "pnlvlblt") {
      this.isItem = true;
      this.format = BULLET;
    } else if (word === "pnlvlbody") this.isItem = true;
    else if (word === "pnlvl") {
      this.isItem = true;
      this.level = Option.some(Math.max(0, count - 1));
    } else if (word === "pnstart") this.start = count;
    else this.format = WORD6_FORMATS.get(word) ?? this.format;
  }

  /** Text shown before the number (`\pntxtb`) or after it (`\pntxta`). */
  text(text: string, place: "before" | "after"): void {
    this[place] += text;
  }

  /** The paragraph's place in its list, if it is an item. */
  entry(indent: number): Option.Option<ListEntry> {
    if (!this.isItem) return Option.none();
    return Option.some({
      kind: this.format === BULLET ? "bullet" : "ordered",
      // the deeper of two lists is the one indented further
      level: Option.getOrElse(this.level, () => indent),
      key: "pn",
      restart: false,
      start: this.start,
      indent: indentOf(indent),
      numberStyle: Option.fromUndefinedOr(NUMBER_STYLES.get(this.format)),
      numberDelim: delimOf(this.before, this.after),
    });
  }
}
