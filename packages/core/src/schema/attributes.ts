/**
 * Attributes attach to most document nodes. They carry the well-known facets
 * Pandoc models (`id`, `classes`) plus structured presentation `style` and an
 * open `data` map for arbitrary, format-specific custom attributes.
 *
 * Which facets a given profile permits is described by an {@link AttrPolicy};
 * poorer formats (Markdown, RTF) allow only `id`/`classes`, while richer ones
 * (HTML, OOXML) allow `style` and arbitrary key/values too.
 */

import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Array from "effect/Array";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type { AttrFeature } from "./feature.ts";

/**
 * A node field that may be absent: an `Option` on the node, left out of the
 * JSON when it is none, and `Option.none()` when the constructor isn't given it.
 */
export const optionField = <S extends Schema.Top>(schema: S) =>
  Schema.OptionFromOptional(schema).pipe(
    Schema.withConstructorDefault(Effect.succeed(Option.none<S["Type"]>())),
  );

// ============================================================================
// Attribute values (JSON-ish, for the open `data` map)
// ============================================================================

/** A JSON-compatible value usable as a custom attribute. */
export type AttrValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<AttrValue>
  | { readonly [key: string]: AttrValue };

export const AttrValue: Schema.Codec<AttrValue> = Schema.suspend(() =>
  Schema.Union([
    Schema.String,
    Schema.Finite,
    Schema.Boolean,
    Schema.Null,
    Schema.Array(AttrValue),
    Schema.Record(Schema.String, AttrValue),
  ]),
);

// ============================================================================
// Style (structured presentation properties)
// ============================================================================

/** Horizontal alignment of text in a paragraph or cell. */
export const HorizontalAlign = Schema.Literals(["left", "right", "center", "justify", "default"]);
export type HorizontalAlign = Schema.Schema.Type<typeof HorizontalAlign>;

/** Vertical alignment of content in a cell. */
export const VerticalAlign = Schema.Literals(["top", "middle", "bottom"]);
export type VerticalAlign = Schema.Schema.Type<typeof VerticalAlign>;

/** Character-level font properties. */
export const FontProps = Schema.Struct({
  family: optionField(Schema.String),
  /** Size in points. */
  size: optionField(Schema.Finite),
  bold: optionField(Schema.Boolean),
  italic: optionField(Schema.Boolean),
  underline: optionField(Schema.Boolean),
  strike: optionField(Schema.Boolean),
  /** Foreground color, as an ARGB/RGB hex string or CSS color. */
  color: optionField(Schema.String),
});
export type FontProps = Schema.Schema.Type<typeof FontProps>;

/** The kind of line a border is drawn in. */
export const BorderLine = Schema.Literals([
  "solid",
  "dashed",
  "dotted",
  "double",
  "dash-dot",
  "dash-dot-dot",
]);
export type BorderLine = Schema.Schema.Type<typeof BorderLine>;

/** The border on one side of a cell. */
export const Border = Schema.Struct({
  line: BorderLine,
  /** Width in points; a thin line's when left out. */
  width: optionField(Schema.Finite),
  /** Color, as an ARGB/RGB hex string or CSS color; the text's usual one when left out. */
  color: optionField(Schema.String),
});
export type Border = Schema.Schema.Type<typeof Border>;

/** The borders of a cell, by side. */
export const Borders = Schema.Struct({
  top: optionField(Border),
  right: optionField(Border),
  bottom: optionField(Border),
  left: optionField(Border),
});
export type Borders = Schema.Schema.Type<typeof Borders>;

/**
 * Structured visual styling. Kept deliberately small and orthogonal to content;
 * the open `data` map on {@link Attributes} carries anything not modelled here.
 */
export const Style = Schema.Struct({
  font: optionField(FontProps),
  /** Background color (ARGB/RGB hex or CSS color). */
  background: optionField(Schema.String),
  align: optionField(HorizontalAlign),
  verticalAlign: optionField(VerticalAlign),
  /** Whether text too wide for its cell continues on another line in it. */
  wrap: optionField(Schema.Boolean),
  borders: optionField(Borders),
  /** A number-format code (spreadsheet cells), e.g. "0.00" or "yyyy-mm-dd". */
  numberFormat: optionField(Schema.String),
});
export type Style = Schema.Schema.Type<typeof Style>;
/** The JSON (encoded) form of {@link Style}. */
export type StyleEncoded = Schema.Codec.Encoded<typeof Style>;

// ============================================================================
// Attributes
// ============================================================================

/**
 * The attribute bundle carried by document nodes, each facet an `Option`:
 * `Attributes.make({ id: Option.some("intro") })` leaves the others none.
 */
export const Attributes = Schema.Struct({
  /** A unique identifier (Pandoc `Attr` id, HTML `id`, ...). */
  id: optionField(Schema.String),
  /** Class names (Pandoc `Attr` classes, HTML `class`, ...). */
  classes: optionField(Schema.Array(Schema.String)),
  /** Structured visual styling. */
  style: optionField(Style),
  /** Arbitrary, format-specific custom attributes (Pandoc key/value pairs, ...). */
  data: optionField(Schema.Record(Schema.String, AttrValue)),
});
export type Attributes = Schema.Schema.Type<typeof Attributes>;
/** The JSON (encoded) form of {@link Attributes}. */
export type AttributesEncoded = Schema.Codec.Encoded<typeof Attributes>;

/** An optional `attr` field for a node schema. */
export const attrField = optionField(Attributes);
export type attrField = typeof attrField.Type;

/** The empty attribute bundle. */
export const noAttr: Attributes = Attributes.make({});

// ============================================================================
// Attribute policy (per-profile)
// ============================================================================

/** Declares which attribute facets a profile permits. */
export interface AttrPolicy {
  readonly id: boolean;
  readonly classes: boolean;
  /** The open `data` key/value map. */
  readonly keyValue: boolean;
  readonly style: boolean;
}

/** Ready-made attribute policies for common format families. */
export const AttrPolicy = {
  /** No attributes at all (CSV, plain text). */
  none: { id: false, classes: false, keyValue: false, style: false },
  /** Ids and classes only (Markdown, Wikitext). */
  basic: { id: true, classes: true, keyValue: false, style: false },
  /** Everything (HTML, OOXML, ODF). */
  rich: { id: true, classes: true, keyValue: true, style: true },
} as const satisfies Record<string, AttrPolicy>;

/** The attribute facets actually populated on an `Attributes` value. */
export const usedAttrFeatures = (attr: Option.Option<Attributes>): AttrFeature[] => {
  if (Option.isNone(attr)) return [];
  const value = attr.value;
  const out: AttrFeature[] = [];
  if (Option.isSome(value.id)) out.push("attr.id");
  if (Option.exists(value.classes, Array.isReadonlyArrayNonEmpty)) out.push("attr.classes");
  if (Option.exists(value.data, (data) => !Record.isEmptyRecord(data))) out.push("attr.keyValue");
  if (Option.isSome(value.style)) out.push("attr.style");
  return out;
};

/** The attribute facets a policy permits, as features. */
export const policyFeatures = (attrPolicy: AttrPolicy): AttrFeature[] => {
  const out: AttrFeature[] = [];
  if (attrPolicy.id) out.push("attr.id");
  if (attrPolicy.classes) out.push("attr.classes");
  if (attrPolicy.keyValue) out.push("attr.keyValue");
  if (attrPolicy.style) out.push("attr.style");
  return out;
};
