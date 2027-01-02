/**
 * What a paragraph's style says it is: a heading of some level, an item of a
 * list, a quote or code. A style's id is in the language Word was in when it was made
 * (`berschrift1`, `Titre1`), so headings are found by outline level and by
 * name, which Word keeps in English.
 */

import * as Option from "effect/Option";
import { findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";
import { childVal } from "./numbering.ts";
import { propAttr } from "./tables.ts";

/** The list a style puts its paragraphs in. */
interface StyleNumbering {
  readonly numId: string;
  /** The level the style gives, if it does. */
  readonly ilvl: Option.Option<number>;
  /** The id of the style that has the numbering, which a level of the list may name. */
  readonly styleId: string;
  /** How many levels deeper than its list's the style is (`List Bullet 2` has a list of its own, of one level). */
  readonly depth: number;
}

/** The text a style is for. */
type Role = "quote" | "code";

interface ParagraphStyle {
  readonly role: Option.Option<Role>;
  readonly heading: Option.Option<number>;
  readonly numbering: Option.Option<StyleNumbering>;
}

/** The outline level Word gives text that is in no outline. */
const BODY_TEXT = 9;

/** The level an element's `w:pPr` gives it in the outline: none when it says nothing, 0 for body text. */
export const outlineLevel = (el: XmlElement): Option.Option<number> =>
  propAttr(el, "pPr", "outlineLvl").pipe(
    Option.map(Number),
    Option.filter((level) => Number.isInteger(level) && level >= 0 && level <= BODY_TEXT),
    Option.map((level) => (level === BODY_TEXT ? 0 : level + 1)),
  );

/** The number in a name of Word's: `heading 1`, `List Bullet 2`. */
const numberIn = (name: string, pattern: RegExp): Option.Option<number> =>
  Option.map(Option.fromNullOr(pattern.exec(name)), (match) => Number(match[1] ?? 1));

const nameOf = (style: XmlElement): string => Option.getOrElse(childVal(style, "name"), () => "");

/** The level a style alone makes a heading of: 0 when it says it makes none. */
const styleLevel = (id: string, style: XmlElement): Option.Option<number> =>
  outlineLevel(style).pipe(
    Option.orElse(() => numberIn(nameOf(style), /^heading ([1-9])$/i)),
    Option.orElse(() => numberIn(id, /^Heading([1-9])$/)),
  );

/** The names of the styles for quotes and for code: Word's, and those of LibreOffice and Pandoc. */
const ROLES: ReadonlyMap<string, Role> = new Map([
  ["quote", "quote"],
  ["intense quote", "quote"],
  ["quotations", "quote"],
  ["block text", "quote"],
  ["code", "code"],
  ["source code", "code"],
  ["html preformatted", "code"],
  ["preformatted text", "code"],
]);

/** The ids of the writer's own, for a document that doesn't define them. */
const OWN_ROLES: ReadonlyMap<string, Role> = new Map([
  ["Quote", "quote"],
  ["Code", "code"],
]);

const styleNumbering = (styleId: string, style: XmlElement): Option.Option<StyleNumbering> => {
  const pPr = findChild(style, "pPr");
  const numPr = pPr === undefined ? undefined : findChild(pPr, "numPr");
  if (numPr === undefined) return Option.none();
  return Option.map(childVal(numPr, "numId"), (numId) => ({
    numId,
    ilvl: Option.map(childVal(numPr, "ilvl"), Number),
    styleId,
    depth:
      Option.getOrElse(numberIn(nameOf(style), /^List (?:Bullet|Number) ([2-5])$/i), () => 1) - 1,
  }));
};

/** The paragraph styles of a document. */
export class ParagraphStyles {
  private readonly byId: ReadonlyMap<string, XmlElement>;
  private readonly known = new Map<string, ParagraphStyle>();

  constructor(styles: Option.Option<XmlElement>) {
    this.byId = new Map(
      Option.toArray(styles)
        .flatMap((root) => findChildren(root, "style"))
        .filter((style) => (getAttr(style, "type") ?? "paragraph") === "paragraph")
        .map((style) => [getAttr(style, "styleId") ?? "", style]),
    );
  }

  /** What the style with this id says, itself or through those it is based on, the nearest first. */
  of(id: string): ParagraphStyle {
    const known = this.known.get(id);
    if (known !== undefined) return known;
    let heading = Option.none<number>();
    let numbering = Option.none<StyleNumbering>();
    let role = Option.none<Role>();
    // a style based on itself ends the chain
    const seen = new Set<string>();
    let at = id;
    for (
      let style = this.byId.get(at);
      style !== undefined && !seen.has(at);
      style = this.byId.get(at)
    ) {
      const [styleId, el] = [at, style];
      seen.add(at);
      heading = Option.orElse(heading, () => styleLevel(styleId, el));
      numbering = Option.orElse(numbering, () => styleNumbering(styleId, el));
      role = Option.orElse(role, () =>
        Option.fromUndefinedOr(ROLES.get(nameOf(el).toLowerCase()) ?? OWN_ROLES.get(styleId)),
      );
      at = Option.getOrElse(childVal(el, "basedOn"), () => "");
    }
    // a document may use Word's own styles without defining them
    if (seen.size === 0) {
      heading = numberIn(id, /^Heading([1-9])$/);
      role = Option.fromUndefinedOr(OWN_ROLES.get(id));
    }
    const style: ParagraphStyle = {
      role,
      heading: Option.filter(heading, (level) => level > 0),
      numbering: Option.filter(numbering, ({ numId }) => numId !== "0"),
    };
    this.known.set(id, style);
    return style;
  }
}
