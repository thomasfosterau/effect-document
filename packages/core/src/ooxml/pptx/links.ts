/**
 * Links in slides and notes: `a:hlinkClick`, whose relationship names an
 * address or, with a slide jump's action, another slide. A link to slide `n`
 * of the deck, counted from 1, is `#slide-n`.
 */

import * as Option from "effect/Option";
import type { Target } from "../../schema/index.ts";
import {
  escapeAttr,
  getAttr,
  NS_REL_DOC,
  type Relationship,
  type XmlElement,
} from "../shared/index.ts";
import { NS_A14, NS_MCE } from "../shared/xml.ts";
import { NS_MATH } from "../shared/mathXml.ts";
import { REL_SLIDE } from "./parts.ts";

const REL_HYPERLINK = NS_REL_DOC + "/hyperlink";

const SLIDE_JUMP = "ppaction://hlinksldjump";
/** The actions that only open their relationship's target: another deck, or a file. */
const OPENS = ["ppaction://hlinkpres", "ppaction://hlinkfile"];
/** What a shape is given to do nothing when clicked. */
const NO_ACTION = "ppaction://noaction";

const NO_LINK = Option.none<Target>();

/** Reads the links of one part, and what else its relationships name. */
export class LinkReader {
  /** What the links left out do: run a program or a macro, move to the next slide, or go to a part that is missing. */
  readonly skipped: Array<string> = [];
  private readonly rels: ReadonlyMap<string, Relationship>;
  private readonly slides: ReadonlyMap<string, number>;

  /** `slides` gives each slide's place in the deck, from 1, by its part. */
  constructor(rels: ReadonlyArray<Relationship>, slides: ReadonlyMap<string, number>) {
    this.rels = new Map(rels.map((rel) => [rel.id, rel]));
    this.slides = slides;
  }

  /** A reader for another part of the deck, with the relationships `rels`. */
  of(rels: ReadonlyArray<Relationship>): LinkReader {
    return new LinkReader(rels, this.slides);
  }

  /** The relationship `id`, if the part has it. */
  relationship(id: string): Option.Option<Relationship> {
    return Option.fromUndefinedOr(this.rels.get(id));
  }

  private url(click: XmlElement): Option.Option<string> {
    const action = getAttr(click, "action") ?? "";
    const rel = this.relationship(getAttr(click, "r:id") ?? "");
    if (action.startsWith(SLIDE_JUMP))
      return Option.flatMap(rel, ({ target }) =>
        Option.map(Option.fromUndefinedOr(this.slides.get(target)), (count) => `#slide-${count}`),
      );
    return action === "" || OPENS.some((opens) => action.startsWith(opens))
      ? Option.map(
          Option.filter(rel, ({ external, target }) => external && target !== ""),
          ({ target }) => target,
        )
      : Option.none();
  }

  /** Where an `a:hlinkClick` goes; `None` without one, or for one that is left out. */
  target(click?: XmlElement): Option.Option<Target> {
    if (click === undefined || getAttr(click, "action") === NO_ACTION) return NO_LINK;
    const url = this.url(click);
    if (Option.isNone(url)) {
      this.skipped.push("links that are actions or lead nowhere");
      return NO_LINK;
    }
    const title = getAttr(click, "tooltip") ?? "";
    return Option.some({
      url: url.value,
      title: title === "" ? Option.none() : Option.some(title),
    });
  }
}

/** Collects the relationships of one part as it is written, those of its links and pictures, and gives its language. */
export class PartRels {
  /** The equations written in the part, with the text that an app that knows none shows. */
  private readonly equations = new Map<string, string>();
  private readonly rels: Array<string> = [];
  private readonly slideCount: number;
  private readonly slides: string;
  /** The `lang` attribute of the part's text, none when its language isn't known. */
  readonly lang: string;

  /** `slides` is the path from the part's folder to the slides': none from a slide, as LibreOffice takes any other for a file. */
  constructor(slideCount: number, slides: string, lang: string) {
    this.slideCount = slideCount;
    this.slides = slides;
    this.lang = lang;
  }

  /** Adds a relationship, giving its id. */
  add(type: string, target: string, external: boolean): string {
    const id = `rIdPart${this.rels.length + 1}`;
    this.rels.push(
      `<Relationship Id="${id}" Type="${type}" Target="${escapeAttr(target)}"${external ? ` TargetMode="External"` : ""}/>`,
    );
    return id;
  }

  /** The `a:hlinkClick` of the runs that link to `target`; none for an empty address. */
  click({ url, title }: Target): string {
    if (url === "") return "";
    const slide = Number(/^#slide-([1-9]\d*)$/.exec(url)?.[1] ?? 0);
    const jumps = slide > 0 && slide <= this.slideCount;
    const id = jumps
      ? this.add(REL_SLIDE, `${this.slides}slide${slide}.xml`, false)
      : this.add(REL_HYPERLINK, url, true);
    const tooltip = Option.match(title, {
      onNone: () => "",
      onSome: (text) => ` tooltip="${escapeAttr(text)}"`,
    });
    return `<a:hlinkClick r:id="${id}"${jumps ? ` action="${SLIDE_JUMP}"` : ""}${tooltip}/>`;
  }

  /** An equation among a paragraph's runs, for which `text` stands in an app that knows none. */
  equation(xml: string, text: string): string {
    if (xml === "") return "";
    const equation = `<a14:m>${xml}</a14:m>`;
    this.equations.set(equation, text);
    return equation;
  }

  /** A shape, both as it is and without its equations where it has any: they came after the format. */
  withFallback(shape: string): string {
    if (!shape.includes("<a14:m>")) return shape;
    const plain = shape.replaceAll(
      /<a14:m>.*?<\/a14:m>/gs,
      (equation) => this.equations.get(equation) ?? "",
    );
    return (
      `<mc:AlternateContent xmlns:mc="${NS_MCE}"><mc:Choice xmlns:a14="${NS_A14}" xmlns:m="${NS_MATH}" Requires="a14">${shape}</mc:Choice>` +
      `<mc:Fallback>${plain}</mc:Fallback></mc:AlternateContent>`
    );
  }

  /** The `Relationship` elements written so far. */
  get relationships(): string {
    return this.rels.join("");
  }
}
