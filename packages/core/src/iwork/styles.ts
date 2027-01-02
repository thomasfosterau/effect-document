/**
 * Paragraph, character and list styles of a text storage. A style keeps only
 * what differs from its parent, so each property is looked up through the
 * chain. Colours, fonts, sizes and spacing are not read.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import type { ListNumberDelim, ListNumberStyle } from "../schema/index.ts";
import { embedded, type Objects, payloadOf } from "./objects.ts";
import { decodeUtf8, type Field, getAllVarints, getBytes, getVarint } from "./protobuf.ts";
import { parseMessage } from "./protobuf.ts";
import { referenceAt } from "./resolver.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "./schema.generated.ts";

const STYLE = FIELDS["TSS.StyleArchive"];
const PROPERTIES = FIELDS["TSWP.CharacterStylePropertiesArchive"];
const LIST = FIELDS["TSWP.ListStyleArchive"];
const LABEL = ENUMS["TSWP.ListStyleArchive.LabelType"];
const NUMBER = ENUMS["TSWP.ListStyleArchive.NumberType"];

/** The message types {@link makeStyles} looks up. */
export const STYLE_TYPES: ReadonlySet<number> = new Set([
  ...TYPE_IDS["TSWP.ParagraphStyleArchive"],
  ...TYPE_IDS["TSWP.CharacterStyleArchive"],
  ...TYPE_IDS["TSWP.ListStyleArchive"],
]);

/** The character properties read, by their stored values (0 is off). */
export interface TextStyle {
  readonly bold: Option.Option<number>;
  readonly italic: Option.Option<number>;
  readonly underline: Option.Option<number>;
  readonly strikethru: Option.Option<number>;
  readonly superscript: Option.Option<number>;
  readonly capitalization: Option.Option<number>;
}

/** A style that sets nothing. */
export const PLAIN: TextStyle = {
  bold: Option.none(),
  italic: Option.none(),
  underline: Option.none(),
  strikethru: Option.none(),
  superscript: Option.none(),
  capitalization: Option.none(),
};

/** `style` with what it doesn't set taken from `base`. */
export const over = (style: TextStyle, base: TextStyle): TextStyle => ({
  bold: Option.orElse(style.bold, () => base.bold),
  italic: Option.orElse(style.italic, () => base.italic),
  underline: Option.orElse(style.underline, () => base.underline),
  strikethru: Option.orElse(style.strikethru, () => base.strikethru),
  superscript: Option.orElse(style.superscript, () => base.superscript),
  capitalization: Option.orElse(style.capitalization, () => base.capitalization),
});

/** What a list style says about the paragraphs of one level. */
export interface ListLabel {
  readonly kind: "bullet" | "ordered";
  readonly numberStyle: Option.Option<ListNumberStyle>;
  readonly numberDelim: Option.Option<ListNumberDelim>;
}

/** The styles of a document, by identifier. */
export interface Styles {
  /** A paragraph or character style's character properties. */
  readonly text: (id: bigint) => TextStyle;
  /** The heading level a paragraph style stands for. */
  readonly heading: (id: bigint) => Option.Option<number>;
  /** The label a list style gives paragraphs at `level` (0 the outermost). */
  readonly label: (id: bigint, level: number) => Option.Option<ListLabel>;
}

const NUMBER_STYLES = {
  Numeric: "decimal",
  RomanUpper: "upper-roman",
  RomanLower: "lower-roman",
  AlphaUpper: "upper-alpha",
  AlphaLower: "lower-alpha",
} as const satisfies Record<string, ListNumberStyle>;

const NUMBER_DELIMS = {
  Decimal: "period",
  DoubleParen: "two-parens",
  RightParen: "one-paren",
} as const satisfies Record<string, ListNumberDelim>;

/** The numberings the document model has a name for, by `NumberType`; the rest are other scripts'. */
const NUMBERINGS: ReadonlyMap<number, readonly [ListNumberStyle, ListNumberDelim]> = new Map(
  Object.entries(NUMBER_STYLES).flatMap(([styleName, style]) =>
    Object.entries(NUMBER_DELIMS).flatMap(([delimName, delim]) =>
      Object.entries(NUMBER)
        .filter(([name]) => name === `k${styleName}${delimName}`)
        .map(([, value]) => [value, [style, delim] as const] as const),
    ),
  ),
);

/** A label by its `LabelType` and `NumberType`. */
const labelOf = (type: number, number: Option.Option<number>): Option.Option<ListLabel> => {
  if (type === LABEL.kNone) return Option.none();
  const numbering =
    type === LABEL.kNumber
      ? Option.flatMap(number, (count) => Option.fromUndefinedOr(NUMBERINGS.get(count)))
      : Option.none();
  return Option.some({
    kind: type === LABEL.kNumber ? "ordered" : "bullet",
    numberStyle: Option.map(numbering, ([style]) => style),
    numberDelim: Option.map(numbering, ([, delim]) => delim),
  });
};

/**
 * The built-in heading styles, by the end of their identifier
 * (`text-11-paragraphstyle-Heading 1`), which is the same in every language,
 * or by the name of a style without one. Level 1 is named just `Heading`.
 */
const HEADING = /(?:^|paragraphstyle-)(?:Title|Heading(?: ([1-9]))?)$/;

const headingOf = (style: string): Option.Option<number> =>
  Option.map(Option.fromNullOr(HEADING.exec(style)), (match) =>
    match[1] === undefined ? 1 : Math.min(Number(match[1]), 6),
  );

const text = (fields: ReadonlyArray<Field>, count: number): Option.Option<string> =>
  Option.map(getBytes(fields, count), decodeUtf8);

/** Longer than any real chain of styles, so only a cycle reaches it. */
const MAX_PARENTS = 64;

/** The nearest of the list styles' values for `field`, one per level. */
const levels = (styles: ReadonlyArray<ReadonlyArray<Field>>, field: number) =>
  Option.getOrElse(
    Array.findFirst(
      styles.map((fields) => getAllVarints(fields, field)),
      Array.isReadonlyArrayNonEmpty,
    ),
    (): ReadonlyArray<number> => [],
  );

/** Look styles up in `objects`, each read once. */
export const makeStyles = (objects: Objects): Styles => {
  /** The style and its parents, nearest first. */
  const chain = (id: bigint): ReadonlyArray<ReadonlyArray<Field>> => {
    const out: Array<ReadonlyArray<Field>> = [];
    let next = Option.some(id);
    while (Option.isSome(next) && out.length < MAX_PARENTS) {
      const payload = payloadOf(objects, next, STYLE_TYPES);
      if (Option.isNone(payload)) break;
      const fields = parseMessage(payload.value);
      out.push(fields);
      next = referenceAt(
        embedded(fields, FIELDS["TSWP.ParagraphStyleArchive"].super),
        STYLE.parent,
      );
    }
    return out;
  };

  const memo = <A>(read: (styles: ReadonlyArray<ReadonlyArray<Field>>) => A) => {
    const known = new Map<bigint, A>();
    return (id: bigint): A => {
      const cached = known.get(id);
      if (cached !== undefined) return cached;
      const value = read(chain(id));
      known.set(id, value);
      return value;
    };
  };

  const textStyle = memo((styles) =>
    styles.reduce<TextStyle>((style, fields) => {
      const own = embedded(fields, FIELDS["TSWP.ParagraphStyleArchive"].char_properties);
      return over(style, {
        bold: getVarint(own, PROPERTIES.bold),
        italic: getVarint(own, PROPERTIES.italic),
        underline: getVarint(own, PROPERTIES.underline),
        strikethru: getVarint(own, PROPERTIES.strikethru),
        superscript: getVarint(own, PROPERTIES.superscript),
        capitalization: getVarint(own, PROPERTIES.capitalization),
      });
    }, PLAIN),
  );

  // an edited style is an unnamed variation of the one it was made from
  const heading = memo((styles) =>
    Array.findFirst(styles, (fields) => {
      const base = embedded(fields, FIELDS["TSWP.ParagraphStyleArchive"].super);
      return Option.orElse(text(base, STYLE.style_identifier), () => text(base, STYLE.name));
    }).pipe(Option.flatMap(headingOf)),
  );

  const labels = memo((styles) => {
    const numbers = levels(styles, LIST.number_types);
    return levels(styles, LIST.label_types).map((type, level) =>
      labelOf(type, Array.get(numbers, level)),
    );
  });

  return {
    text: textStyle,
    heading,
    label: (id, level) => Option.flatten(Array.get(labels(id), level)),
  };
};
