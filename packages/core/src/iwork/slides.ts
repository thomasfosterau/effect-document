/**
 * Keynote slides: a `KN.SlideArchive`'s drawables, in the order they are
 * stacked, as shapes, and its presenter notes.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import {
  Attributes,
  type Block,
  inlinesToText,
  Picture,
  Placeholder,
  type Shape,
  Slide,
  TableShape,
  TextBox,
} from "../index.ts";
import { type BodyReader, imageData, shapeStorage } from "./body.ts";
import { embedded, type Objects, payloadOf, referenced } from "./objects.ts";
import { decodeUtf8, type Field, getBytes, getFloat, getVarint, parseMessage } from "./protobuf.ts";
import { KN_PLACEHOLDER_ARCHIVE, KN_SLIDE_ARCHIVE, TSWP_SHAPE_INFO_ARCHIVE } from "./registry.ts";
import { referenceAt, referencesAt } from "./resolver.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "./schema.generated.ts";

const SLIDE = FIELDS["KN.SlideArchive"];
const HOLDER = FIELDS["KN.PlaceholderArchive"];
const KIND = ENUMS["KN.PlaceholderArchive.Kind"];
const DRAWABLE = FIELDS["TSD.DrawableArchive"];
const SIZE = FIELDS["TSP.Size"];

const NOTE: ReadonlySet<number> = new Set(TYPE_IDS["KN.NoteArchive"]);
const GROUP: ReadonlySet<number> = new Set(TYPE_IDS["TSD.GroupArchive"]);
const IMAGE: ReadonlySet<number> = new Set(TYPE_IDS["TSD.ImageArchive"]);
const SHAPE: ReadonlySet<number> = new Set([TSWP_SHAPE_INFO_ARCHIVE]);

/** The message types {@link makeSlideReader} looks up, those of text and tables aside. */
export const SLIDE_TYPES: ReadonlySet<number> = new Set([
  ...KN_SLIDE_ARCHIVE,
  ...KN_PLACEHOLDER_ARCHIVE,
  ...NOTE,
  ...GROUP,
  ...IMAGE,
]);

/** Whether the object with this identifier is a slide. */
export const isSlide = (objects: Objects, id: bigint): boolean =>
  Option.isSome(payloadOf(objects, Option.some(id), KN_SLIDE_ARCHIVE));

const slideFields = (objects: Objects, id: bigint): ReadonlyArray<Field> =>
  Option.match(payloadOf(objects, Option.some(id), KN_SLIDE_ARCHIVE), {
    onNone: () => [],
    onSome: parseMessage,
  });

/** How deeply groups may be nested: far deeper than any real slide's. */
const MAX_GROUPS = 32;

/** An object on a slide, or those in it when it is a group. */
const ungrouped = (objects: Objects, id: bigint, depth = 0): ReadonlyArray<bigint> => {
  const group = payloadOf(objects, Option.some(id), GROUP);
  if (Option.isNone(group)) return [id];
  return depth === MAX_GROUPS
    ? []
    : referencesAt(parseMessage(group.value), FIELDS["TSD.GroupArchive"].children).flatMap(
        (child) => ungrouped(objects, child, depth + 1),
      );
};

/** The objects on a slide from back to front, those of a group in its place. */
const drawablesOf = (objects: Objects, slide: ReadonlyArray<Field>): ReadonlyArray<bigint> =>
  Arr.dedupe([
    ...referencesAt(slide, SLIDE.drawables_z_order),
    ...referencesAt(slide, SLIDE.owned_drawables),
  ]).flatMap((id) => ungrouped(objects, id));

/** The data files of the images on slides, so that they can be read before the slides are. */
export const slideImages = (
  objects: Objects,
  slides: ReadonlyArray<bigint>,
): ReadonlyArray<bigint> =>
  slides
    .flatMap((id) => drawablesOf(objects, slideFields(objects, id)))
    .flatMap((id) =>
      Option.toArray(
        Option.flatMap(payloadOf(objects, Option.some(id), IMAGE), (payload) =>
          imageData(parseMessage(payload)),
        ),
      ),
    );

/** A drawable's width and height in points, as attributes. */
const sizeOf = (drawable: ReadonlyArray<Field>): Option.Option<Attributes> => {
  const size = embedded(embedded(drawable, DRAWABLE.geometry), FIELDS["TSD.GeometryArchive"].size);
  return Option.all([getFloat(size, SIZE.width), getFloat(size, SIZE.height)]).pipe(
    Option.filter((sides) => sides.every((side) => side > 0)),
    Option.map(([width, height]) =>
      Attributes.make({ data: Option.some({ width: points(width), height: points(height) }) }),
    ),
  );
};

/** A length, to a hundredth of a point. */
const points = (length: number): string => `${Math.round(length * 100) / 100}pt`;

/** A shape's text, if it has any. */
const textOf = (
  shape: ReadonlyArray<Field>,
  read: (id: bigint) => ReadonlyArray<Block>,
): Option.Option<ReadonlyArray<Block>> =>
  Option.filter(Option.map(shapeStorage(shape), read), Arr.isReadonlyArrayNonEmpty);

/** The names of the placeholder kinds that hold a slide's own text, as PowerPoint has them. */
const PLACEHOLDERS: ReadonlyMap<number, string> = new Map([
  [KIND.kKindTitlePlaceholder, "title"],
  [KIND.kKindBodyPlaceholder, "body"],
  [KIND.kKindObjectPlaceholder, "obj"],
]);

/** Reads slides, counting what it leaves out. */
export interface SlideReader {
  readonly slide: (id: bigint) => Slide;
  /** How many objects on slides were left out. */
  readonly skipped: () => number;
}

/** A reader of the slides in `objects`; `body` reads what they hold. */
export const makeSlideReader = (objects: Objects, body: BodyReader): SlideReader => {
  let skipped = 0;

  /** A placeholder; none for one still empty, or the slide's number. */
  const placeholder = (fields: ReadonlyArray<Field>): Option.Option<Shape> => {
    const kind = Option.getOrElse(getVarint(fields, HOLDER.kind), () => KIND.kKindPlaceholder);
    if (kind === KIND.kKindSlideNumberPlaceholder) return Option.none();
    const held = embedded(fields, HOLDER.super);
    const isTitle = kind === KIND.kKindTitlePlaceholder;
    return Option.map(textOf(held, isTitle ? body.title : body.blocks), (content) =>
      Option.match(Option.fromUndefinedOr(PLACEHOLDERS.get(kind)), {
        onNone: (): Shape => new TextBox({ content }),
        onSome: (placeholderType) => new Placeholder({ placeholderType, content }),
      }),
    );
  };

  const picture = (image: ReadonlyArray<Field>): Option.Option<Shape> =>
    Option.map(
      body.image(image),
      ({ alt, target }) =>
        new Picture({
          src: target.url,
          alt: Option.liftPredicate(inlinesToText(alt), (text) => text !== ""),
          attr: sizeOf(embedded(image, FIELDS["TSD.ImageArchive"].super)),
        }),
    );

  const found = (id: bigint, types: ReadonlySet<number>) =>
    Option.map(payloadOf(objects, Option.some(id), types), parseMessage);

  const shape = (id: bigint): ReadonlyArray<Shape> => {
    const held = found(id, KN_PLACEHOLDER_ARCHIVE);
    if (Option.isSome(held)) return Option.toArray(placeholder(held.value));
    const read = Option.firstSomeOf([
      Option.flatMap(found(id, IMAGE), picture),
      Option.map(body.table(id), (table): Shape => new TableShape({ table })),
      Option.map(
        Option.flatMap(found(id, SHAPE), (fields) => textOf(fields, body.blocks)),
        (content): Shape => new TextBox({ content }),
      ),
    ]);
    if (Option.isNone(read)) skipped += 1;
    return Option.toArray(read);
  };

  return {
    slide: (id) => {
      const fields = slideFields(objects, id);
      const note = referenced(objects, fields, SLIDE.note, NOTE);
      const template = referenced(objects, fields, SLIDE.template_slide, KN_SLIDE_ARCHIVE);
      return new Slide({
        shapes: drawablesOf(objects, fields).flatMap(shape),
        layout: Option.map(getBytes(template, SLIDE.name), decodeUtf8),
        notes: Option.filter(
          Option.map(referenceAt(note, FIELDS["KN.NoteArchive"].containedStorage), body.blocks),
          Arr.isReadonlyArrayNonEmpty,
        ),
      });
    },
    skipped: () => skipped,
  };
};
