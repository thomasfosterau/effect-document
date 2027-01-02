/**
 * The lists of `word/numbering.xml`: what each level of each list looks like,
 * and the number that each item of them has. Word numbers a whole document:
 * an item goes on from the last one of the same definition, whatever is
 * between them, unless its list starts over.
 */

import * as Option from "effect/Option";
import type { ListNumberDelim, ListNumberStyle } from "../../schema/index.ts";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";

const intAttr = (el: XmlElement, name: string): Option.Option<number> =>
  Option.liftPredicate(Number.parseInt(getAttr(el, name) ?? "", 10), Number.isFinite);

/** An attribute of an element's child `child` (`val`, if no other). */
export const childVal = (el: XmlElement, child: string, name = "val"): Option.Option<string> =>
  Option.flatMapNullishOr(Option.fromUndefinedOr(findChild(el, child)), (xmlElement) =>
    getAttr(xmlElement, name),
  );

/** An integer attribute of an element's child `child`. */
export const childInt = (el: XmlElement, child: string, name: string): Option.Option<number> =>
  Option.flatMap(Option.fromUndefinedOr(findChild(el, child)), (xmlElement) =>
    intAttr(xmlElement, name),
  );

/** The left indent `el`'s `w:pPr` sets (`w:left`, or `w:start` as Strict and newer Word write it). */
export const leftIndent = (el: XmlElement): Option.Option<number> => {
  const pPr = findChild(el, "pPr");
  if (pPr === undefined) return Option.none();
  return Option.orElse(childInt(pPr, "ind", "left"), () => childInt(pPr, "ind", "start"));
};

/** The number formats (`w:numFmt`) a list can say it has; any other ordered one is left unsaid, as decimal is. */
const NUMBER_STYLES: ReadonlyMap<string, ListNumberStyle> = new Map([
  ["lowerRoman", "lower-roman"],
  ["upperRoman", "upper-roman"],
  ["lowerLetter", "lower-alpha"],
  ["upperLetter", "upper-alpha"],
]);

/** The punctuation around the last number of a level's text: none for a full stop, the usual one. */
const delimOf = (text: string): Option.Option<ListNumberDelim> =>
  /\(%\d\)$/.test(text)
    ? Option.some("two-parens")
    : /%\d\)$/.test(text)
      ? Option.some("one-paren")
      : Option.none();

interface Level {
  readonly fmt: string;
  readonly start: number;
  readonly indent: Option.Option<number>;
  readonly numberDelim: Option.Option<ListNumberDelim>;
  /** The paragraph style this is the level of. */
  readonly styleId: Option.Option<string>;
}

type Levels = ReadonlyMap<number, Level>;

const levelsOf = (el: XmlElement): Levels =>
  new Map(
    findChildren(el, "lvl").map((lvl) => [
      Option.getOrElse(intAttr(lvl, "ilvl"), () => 0),
      {
        fmt: Option.getOrElse(childVal(lvl, "numFmt"), () => ""),
        start: Option.getOrElse(childInt(lvl, "start", "val"), () => 1),
        indent: leftIndent(lvl),
        numberDelim: delimOf(Option.getOrElse(childVal(lvl, "lvlText"), () => "")),
        styleId: childVal(lvl, "pStyle"),
      },
    ]),
  );

/** A list (`w:num`): its definition, and the levels it changes or starts at another number. */
interface Instance {
  readonly abstractId: string;
  readonly levels: Levels;
  readonly starts: ReadonlyMap<number, number>;
}

const instanceOf = (num: XmlElement): Instance => {
  const overrides = findChildren(num, "lvlOverride");
  return {
    abstractId: Option.getOrElse(childVal(num, "abstractNumId"), () => ""),
    levels: new Map(overrides.flatMap((override) => Array.from(levelsOf(override)))),
    starts: new Map(
      overrides.flatMap((override) =>
        Option.toArray(
          Option.map(
            childInt(override, "startOverride", "val"),
            (start) => [Option.getOrElse(intAttr(override, "ilvl"), () => 0), start] as const,
          ),
        ),
      ),
    ),
  };
};

const parts = (part: Option.Option<XmlElement>, name: string): ReadonlyArray<XmlElement> =>
  Option.match(part, { onNone: () => [], onSome: (root) => findChildren(root, name) });

/** The lists of a document, by `w:numId` and `w:ilvl`. */
export class Numbering {
  private readonly isDefined: boolean;
  private readonly definitions: ReadonlyMap<string, Levels>;
  private readonly instances: ReadonlyMap<string, Instance>;
  /** The last number given at each level of each definition. */
  private readonly counters = new Map<string, Map<number, number>>();
  /** The levels of the lists that have started, which start over only once. */
  private readonly started = new Set<string>();

  constructor(part: Option.Option<XmlElement>) {
    this.isDefined = Option.isSome(part);
    const definitions = parts(part, "abstractNum");
    // a definition may be that of a list style, which another holds
    const styled = new Map(
      definitions.flatMap((el) =>
        Option.toArray(Option.map(childVal(el, "styleLink"), (style) => [style, el] as const)),
      ),
    );
    this.definitions = new Map(
      definitions.map((el) => [
        getAttr(el, "abstractNumId") ?? "",
        levelsOf(
          Option.getOrElse(
            Option.flatMapNullishOr(childVal(el, "numStyleLink"), (style) => styled.get(style)),
            () => el,
          ),
        ),
      ]),
    );
    this.instances = new Map(
      parts(part, "num").map((num) => [getAttr(num, "numId") ?? "", instanceOf(num)]),
    );
  }

  private level(numId: string, ilvl: number): Option.Option<Level> {
    const instance = this.instances.get(numId);
    return Option.fromUndefinedOr(
      instance?.levels.get(ilvl) ?? this.definitions.get(instance?.abstractId ?? "")?.get(ilvl),
    );
  }

  /** Whether the items of a level are numbered; an unknown one is a bullet. */
  kind(numId: string, ilvl: number): "bullet" | "ordered" {
    return Option.match(this.level(numId, ilvl), {
      // without a numbering part, this writer's old convention: 1 is bullets, 2 is numbers
      onNone: () => (!this.isDefined && numId === "2" ? "ordered" : "bullet"),
      onSome: ({ fmt }) => (fmt === "bullet" || fmt === "none" ? "bullet" : "ordered"),
    });
  }

  /** The level's left indent in twentieths of a point (720 per level when the part gives none). */
  indent(numId: string, ilvl: number): number {
    return Option.getOrElse(
      Option.flatMap(this.level(numId, ilvl), (level) => level.indent),
      () => 720 * (ilvl + 1),
    );
  }

  numberStyle(numId: string, ilvl: number): Option.Option<ListNumberStyle> {
    return Option.flatMapNullishOr(this.level(numId, ilvl), ({ fmt }) => NUMBER_STYLES.get(fmt));
  }

  numberDelim(numId: string, ilvl: number): Option.Option<ListNumberDelim> {
    return Option.flatMap(this.level(numId, ilvl), (level) => level.numberDelim);
  }

  /** The level whose paragraphs are in the style `styleId`. */
  levelOfStyle(numId: string, styleId: string): Option.Option<number> {
    const levels = this.definitions.get(this.instances.get(numId)?.abstractId ?? "");
    return Option.map(
      Option.fromUndefinedOr(
        Array.from(levels ?? []).find(([, level]) => Option.contains(level.styleId, styleId)),
      ),
      ([ilvl]) => ilvl,
    );
  }

  /** The number of the next item at a level, which is then the last: call it once an item, in order. */
  next(numId: string, ilvl: number): number {
    const instance = this.instances.get(numId);
    // lists of one definition go on counting together
    const key = instance?.abstractId ?? `num ${numId}`;
    const counters = this.counters.get(key) ?? new Map<number, number>();
    this.counters.set(key, counters);
    const level = `${numId} ${ilvl}`;
    const override = instance?.starts.get(ilvl);
    const last = counters.get(ilvl);
    const startsOver = last === undefined || (override !== undefined && !this.started.has(level));
    const value = startsOver
      ? (override ??
        Option.match(this.level(numId, ilvl), { onNone: () => 1, onSome: (known) => known.start }))
      : last + 1;
    this.started.add(level);
    counters.set(ilvl, value);
    // the levels under it start over
    Array.from(counters.keys())
      .filter((other) => other > ilvl)
      .forEach((other) => counters.delete(other));
    return value;
  }
}
