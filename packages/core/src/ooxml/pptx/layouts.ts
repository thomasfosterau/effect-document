/**
 * The slide layouts the writer gives a deck, and which of a slide's shapes go
 * in a layout's placeholders. Such a shape states no place of its own, so it
 * moves with the layout, and when another template is applied.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { escapeAttr } from "../shared/index.ts";
import type { Placeholder, Shape } from "../../schema/index.ts";
import { type Box, upright, xfrmXml } from "./boxes.ts";
import type { Frame } from "./frame.ts";
import { TITLE_PLACEHOLDER_TYPES } from "./profile.ts";

/** A placeholder of a layout. */
export interface Slot {
  readonly type: "title" | "ctrTitle" | "subTitle" | "body";
  readonly idx: Option.Option<number>;
  readonly box: Box;
}

/** A slide layout. */
export interface DeckLayout {
  /** The number of its part. */
  readonly part: number;
  readonly name: string;
  /** Its `ST_SlideLayoutType`. */
  readonly type: string;
  readonly slots: ReadonlyArray<Slot>;
}

/** The layouts of a deck, in the order PowerPoint lists them. */
export interface DeckLayouts {
  readonly titleSlide: DeckLayout;
  readonly titleAndText: DeckLayout;
  readonly titleOnly: DeckLayout;
  readonly blank: DeckLayout;
}

/** The layouts for slides of a size, their text in the middle on a title slide and below the title on others. */
export const layoutsOf = (frame: Frame): DeckLayouts => {
  const { left, top, textWidth, titleHeight, height, gap } = frame;
  const across = (yValue: number, tall: number): Box => upright(left, yValue, textWidth, tall);
  const title: Slot = { type: "title", idx: Option.none(), box: across(top, titleHeight) };
  const middle = Math.round(height / 2);
  const below = top + titleHeight + gap;
  return {
    titleSlide: {
      part: 2,
      name: "Title Slide",
      type: "title",
      slots: [
        { type: "ctrTitle", idx: Option.none(), box: across(middle - titleHeight, titleHeight) },
        {
          type: "subTitle",
          idx: Option.some(1),
          box: across(middle + gap, height - top - middle - gap),
        },
      ],
    },
    titleAndText: {
      part: 3,
      name: "Title and Text",
      type: "tx",
      slots: [
        title,
        { type: "body", idx: Option.some(1), box: across(below, height - top - below) },
      ],
    },
    titleOnly: { part: 4, name: "Title Only", type: "titleOnly", slots: [title] },
    blank: { part: 1, name: "Blank", type: "blank", slots: [] },
  };
};

/** The layouts as a list. */
export const layoutList = (layouts: DeckLayouts): ReadonlyArray<DeckLayout> => [
  layouts.titleSlide,
  layouts.titleAndText,
  layouts.titleOnly,
  layouts.blank,
];

const isPlaceholder = (shape: Shape): shape is Placeholder =>
  Predicate.isTagged(shape, "Placeholder");

/** Whether a shape is a slide's title. */
export const isTitle = (shape: Shape): boolean =>
  isPlaceholder(shape) && TITLE_PLACEHOLDER_TYPES.includes(shape.placeholderType);

/** The layout a slide of `shapes` is on, by the placeholders it has. */
export const layoutFor = (shapes: ReadonlyArray<Shape>, layouts: DeckLayouts): DeckLayout => {
  const has = (...types: ReadonlyArray<string>) =>
    shapes.some((shape) => isPlaceholder(shape) && types.includes(shape.placeholderType));
  if (has("ctrTitle", "subTitle")) return layouts.titleSlide;
  if (has("body")) return layouts.titleAndText;
  return has("title") ? layouts.titleOnly : layouts.blank;
};

const NO_SLOT = Option.none<Slot>();

/**
 * The slot of each of a slide's shapes that takes its place from the layout.
 * Where other shapes need room as well, only a title does: the rest go below
 * it, each at its own height.
 */
export const slotsFor = (
  shapes: ReadonlyArray<Shape>,
  layout: DeckLayout,
): ReadonlyArray<Option.Option<Slot>> => {
  const free = [...layout.slots];
  const slots = shapes.map((shape) => {
    if (Option.isSome(shape.geometry) || !isPlaceholder(shape)) return NO_SLOT;
    const at = free.findIndex(({ type }) => type === shape.placeholderType);
    return Option.fromUndefinedOr(at < 0 ? undefined : free.splice(at, 1)[0]);
  });
  const titled = shapes.some(isTitle);
  const full = Array.zipWith(
    shapes,
    slots,
    (shape, slot) => Option.isSome(shape.geometry) || Option.isSome(slot),
  ).every((placed) => placed);
  return titled && full ? slots : slots.map(Option.filter(({ type }) => type === "title"));
};

/** Whether a slide's placeholder finds its place through the slot: PowerPoint matches the two by `idx`. */
export const inherits = (shape: Placeholder, slot: Slot): boolean =>
  Option.getOrElse(shape.idx, () => 0) === Option.getOrElse(slot.idx, () => 0);

/** What a layout's placeholders say until they are filled. */
const PROMPTS = {
  title: "Click to edit the title",
  ctrTitle: "Click to edit the title",
  subTitle: "Click to edit the subtitle",
  body: "Click to edit the text",
} as const;

/** How the text of a slot sits in its box. */
const ANCHORS = { title: "ctr", ctrTitle: "b", subTitle: "t", body: "t" } as const;

/** The placeholders of a layout or of the master, as shapes. */
export const slotShapes = (slots: ReadonlyArray<Slot>): string =>
  slots
    .map(({ type, idx, box }, position) => {
      const centred = type === "ctrTitle" || type === "subTitle";
      const index = Option.match(idx, { onNone: () => "", onSome: (count) => ` idx="${count}"` });
      return (
        `<p:sp><p:nvSpPr><p:cNvPr id="${position + 2}" name="${escapeAttr(`${type} ${position + 2}`)}"/>` +
        `<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${type}"${index}/></p:nvPr></p:nvSpPr>` +
        `<p:spPr>${xfrmXml("a:xfrm", box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
        `<p:txBody><a:bodyPr anchor="${ANCHORS[type]}"><a:normAutofit/></a:bodyPr>` +
        (centred
          ? `<a:lstStyle><a:lvl1pPr algn="ctr"><a:defRPr/></a:lvl1pPr></a:lstStyle>`
          : "<a:lstStyle/>") +
        `<a:p><a:r><a:rPr/><a:t>${PROMPTS[type]}</a:t></a:r></a:p></p:txBody></p:sp>`
      );
    })
    .join("");
