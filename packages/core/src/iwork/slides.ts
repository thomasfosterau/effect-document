/**
 * Keynote slides: a `KN.SlideArchive`'s drawables, in the order they are
 * stacked, as shapes, and its presenter notes.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import {
  Attributes,
  type Block,
  inlinesToText,
  Picture,
  Placeholder,
  ShapeGeometry,
  type Shape,
  Slide,
  TableShape,
  TextBox,
} from "../schema/index.ts";
import { type BodyReader, imageData, shapeStorage } from "./body.ts";
import { embedded, type Objects, payloadOf, referenced } from "./objects.ts";
import { decodeUtf8, type Field, getBytes, getFloat, getVarint, parseMessage } from "./protobuf.ts";
import { KN_PLACEHOLDER_ARCHIVE, KN_SLIDE_ARCHIVE, TSWP_SHAPE_INFO_ARCHIVE } from "./registry.ts";
import { referenceAt, referencesAt } from "./resolver.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "./schema.generated.ts";
import { pairAt, sizeAt } from "./show.ts";

const SLIDE = FIELDS["KN.SlideArchive"];
const HOLDER = FIELDS["KN.PlaceholderArchive"];
const KIND = ENUMS["KN.PlaceholderArchive.Kind"];
const GEOMETRY = FIELDS["TSD.GeometryArchive"];
const POINT = FIELDS["TSP.Point"];
const DRAWABLE = FIELDS["TSD.DrawableArchive"];

const NOTE: ReadonlySet<number> = new Set(TYPE_IDS["KN.NoteArchive"]);
const GROUP: ReadonlySet<number> = new Set(TYPE_IDS["TSD.GroupArchive"]);
const IMAGE: ReadonlySet<number> = new Set(TYPE_IDS["TSD.ImageArchive"]);
const TABLE: ReadonlySet<number> = new Set(TYPE_IDS["TST.TableInfoArchive"]);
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

/** An object on a slide. */
interface Placed {
  readonly id: bigint;
  /** Where the top left corner of its group is on the slide, or the slide's own. */
  readonly origin: readonly [x: number, y: number];
  /** Whether a group it is in is turned. */
  readonly turned: boolean;
}

/** A drawable's position. */
const positionOf = (geometry: ReadonlyArray<Field>) =>
  pairAt(geometry, GEOMETRY.position, [POINT.x, POINT.y]);

/** Whether a drawable is turned about its centre. */
const isTurned = (geometry: ReadonlyArray<Field>): boolean =>
  Option.exists(getFloat(geometry, GEOMETRY.angle), (angle) => angle !== 0);

/** An object on a slide, or those in it when it is a group, whose positions are from the group's corner. */
const ungrouped = (objects: Objects, placed: Placed, depth = 0): ReadonlyArray<Placed> => {
  const { id, origin, turned } = placed;
  const group = payloadOf(objects, Option.some(id), GROUP);
  if (Option.isNone(group)) return [placed];
  if (depth === MAX_GROUPS) return [];
  const fields = parseMessage(group.value);
  const geometry = embedded(embedded(fields, FIELDS["TSD.GroupArchive"].super), DRAWABLE.geometry);
  const [xValue, yValue] = Option.getOrElse(positionOf(geometry), () => [0, 0]);
  const within = {
    origin: [origin[0] + xValue, origin[1] + yValue] as const,
    turned: turned || isTurned(geometry),
  };
  return referencesAt(fields, FIELDS["TSD.GroupArchive"].children).flatMap((child) =>
    ungrouped(objects, { id: child, ...within }, depth + 1),
  );
};

/** The objects on a slide from back to front, those of a group in its place. */
const drawablesOf = (objects: Objects, slide: ReadonlyArray<Field>): ReadonlyArray<Placed> =>
  Array.dedupe([
    ...referencesAt(slide, SLIDE.drawables_z_order),
    ...referencesAt(slide, SLIDE.owned_drawables),
  ]).flatMap((id) => ungrouped(objects, { id, origin: [0, 0], turned: false }));

/** The data files of the images on slides, so that they can be read before the slides are. */
export const slideImages = (
  objects: Objects,
  slides: ReadonlyArray<bigint>,
): ReadonlyArray<bigint> =>
  slides
    .flatMap((id) => drawablesOf(objects, slideFields(objects, id)))
    .flatMap(({ id }) =>
      Option.toArray(
        Option.flatMap(payloadOf(objects, Option.some(id), IMAGE), (payload) =>
          imageData(parseMessage(payload)),
        ),
      ),
    );

/** A drawable's width and height in points, as attributes. */
const sizeOf = (drawable: ReadonlyArray<Field>): Option.Option<Attributes> => {
  const geometry = embedded(drawable, DRAWABLE.geometry);
  return Option.map(sizeAt(geometry, GEOMETRY.size), ([width, height]) =>
    Attributes.make({ data: Option.some({ width: points(width), height: points(height) }) }),
  );
};

/** A length, to a hundredth of a point. */
const hundredths = (length: number): number => Math.round(length * 100) / 100;
const points = (length: number): string => `${hundredths(length)}pt`;

/** The drawable that a shape of text is. */
const drawableOf = (shapeInfo: ReadonlyArray<Field>): ReadonlyArray<Field> =>
  embedded(
    embedded(shapeInfo, FIELDS["TSWP.ShapeInfoArchive"].super),
    FIELDS["TSD.ShapeArchive"].super,
  );

/** A shape's text, if it has any. */
const textOf = (
  shape: ReadonlyArray<Field>,
  read: (id: bigint) => ReadonlyArray<Block>,
): Option.Option<ReadonlyArray<Block>> =>
  Option.filter(Option.map(shapeStorage(shape), read), Array.isReadonlyArrayNonEmpty);

/** The names of the placeholder kinds that hold a slide's own text, as PowerPoint has them. */
const PLACEHOLDERS: ReadonlyMap<number, string> = new Map([
  [KIND.kKindTitlePlaceholder, "title"],
  [KIND.kKindBodyPlaceholder, "body"],
  [KIND.kKindObjectPlaceholder, "obj"],
]);

/** Reads slides, counting what it leaves out. */
export interface SlideReader {
  readonly slide: (id: bigint, hidden: boolean) => Slide;
  /** How many objects on slides were left out. */
  readonly skipped: () => number;
  /** How many shapes are turned, which is not read. */
  readonly turned: () => number;
}

/** A reader of the slides in `objects`; `body` reads what they hold. */
export const makeSlideReader = (objects: Objects, body: BodyReader): SlideReader => {
  let skipped = 0;
  let turns = 0;

  /** Where a drawable is on the slide. */
  const geometryOf = (
    drawable: ReadonlyArray<Field>,
    { origin, turned }: Placed,
  ): Shape["geometry"] => {
    const geometry = embedded(drawable, DRAWABLE.geometry);
    if (turned || isTurned(geometry)) turns += 1;
    return Option.map(
      Option.all([positionOf(geometry), sizeAt(geometry, GEOMETRY.size)]),
      ([[xValue, yValue], [width, height]]) =>
        new ShapeGeometry({
          x: hundredths(origin[0] + xValue),
          y: hundredths(origin[1] + yValue),
          width: hundredths(width),
          height: hundredths(height),
        }),
    );
  };

  /** A placeholder; none for one still empty, or the slide's number. */
  const placeholder = (fields: ReadonlyArray<Field>, placed: Placed): Option.Option<Shape> => {
    const kind = Option.getOrElse(getVarint(fields, HOLDER.kind), () => KIND.kKindPlaceholder);
    if (kind === KIND.kKindSlideNumberPlaceholder) return Option.none();
    const held = embedded(fields, HOLDER.super);
    const isTitle = kind === KIND.kKindTitlePlaceholder;
    return Option.map(textOf(held, isTitle ? body.title : body.blocks), (content) => {
      const geometry = geometryOf(drawableOf(held), placed);
      return Option.match(Option.fromUndefinedOr(PLACEHOLDERS.get(kind)), {
        onNone: (): Shape => new TextBox({ geometry, content }),
        onSome: (placeholderType) => new Placeholder({ geometry, placeholderType, content }),
      });
    });
  };

  const picture = (image: ReadonlyArray<Field>, placed: Placed): Option.Option<Shape> =>
    Option.map(body.image(image), ({ alt, target }) => {
      const drawable = embedded(image, FIELDS["TSD.ImageArchive"].super);
      return new Picture({
        geometry: geometryOf(drawable, placed),
        src: target.url,
        alt: Option.liftPredicate(inlinesToText(alt), (text) => text !== ""),
        attr: sizeOf(drawable),
      });
    });

  const found = (id: bigint, types: ReadonlySet<number>) =>
    Option.map(payloadOf(objects, Option.some(id), types), parseMessage);

  const table = (placed: Placed): Option.Option<Shape> =>
    Option.map(body.table(placed.id), (content) => {
      const info = Option.getOrElse(found(placed.id, TABLE), () => []);
      const drawable = embedded(info, FIELDS["TST.TableInfoArchive"].super);
      return new TableShape({ geometry: geometryOf(drawable, placed), table: content });
    });

  const shape = (placed: Placed): ReadonlyArray<Shape> => {
    const { id } = placed;
    const held = found(id, KN_PLACEHOLDER_ARCHIVE);
    if (Option.isSome(held)) return Option.toArray(placeholder(held.value, placed));
    const read = Option.firstSomeOf([
      Option.flatMap(found(id, IMAGE), (image) => picture(image, placed)),
      table(placed),
      Option.flatMap(found(id, SHAPE), (fields) =>
        Option.map(
          textOf(fields, body.blocks),
          (content): Shape =>
            new TextBox({ geometry: geometryOf(drawableOf(fields), placed), content }),
        ),
      ),
    ]);
    if (Option.isNone(read)) skipped += 1;
    return Option.toArray(read);
  };

  return {
    slide: (id, hidden) => {
      const fields = slideFields(objects, id);
      const note = referenced(objects, fields, SLIDE.note, NOTE);
      const template = referenced(objects, fields, SLIDE.template_slide, KN_SLIDE_ARCHIVE);
      return new Slide({
        shapes: drawablesOf(objects, fields).flatMap(shape),
        hidden: hidden ? Option.some(true) : Option.none(),
        layout: Option.map(getBytes(template, SLIDE.name), decodeUtf8),
        notes: Option.filter(
          Option.map(referenceAt(note, FIELDS["KN.NoteArchive"].containedStorage), body.blocks),
          Array.isReadonlyArrayNonEmpty,
        ),
      });
    },
    skipped: () => skipped,
    turned: () => turns,
  };
};
