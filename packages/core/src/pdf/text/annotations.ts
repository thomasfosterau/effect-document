/**
 * The text that annotations show on a page (ISO 32000-2 §12.5): text boxes,
 * stamps, and the values of form fields. Each is a Form XObject, the
 * annotation's appearance, drawn in its rectangle over the page.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import type { PdfFile, PdfPage } from "../cos/file.ts";
import {
  type PdfDict,
  type PdfObject,
  type PdfStream,
  dictOf,
  isRef,
  isStream,
} from "../cos/objects.ts";
import type { TextGlyph } from "./extract.ts";
import type { IsHidden } from "./layers.ts";

type Box = readonly [number, number, number, number];

/** What an annotation shows. */
export interface Appearance {
  readonly form: PdfStream;
  /** The matrix taking the form's space, after its own `/Matrix`, to the page's user space. */
  readonly fit: readonly [number, number, number, number, number, number];
  /** What its glyphs have for a marked-content id, see {@link annotationMcid}. */
  readonly mcid: number;
  /** Whether it is a form field, whose value is read on the line it is filled in on. */
  readonly isField: boolean;
  readonly isHidden: boolean;
}

/** The marked-content id the text of an annotation has, for want of one: below zero, where a file's own are not. */
export const annotationMcid = (num: number): number => -2 - num;

/** Whether a marked-content id is that of an annotation. */
export const isAnnotationMcid = (mcid: number): boolean => mcid <= annotationMcid(0);

/** An annotation that is not shown on a screen: `Hidden` or `NoView`. */
const NOT_SHOWN = 0b10_0010;

/** Annotations that are no text of the page's: a link's border, and the window of a note. */
const NO_TEXT: ReadonlyArray<string> = ["Link", "Popup"];

const boxOf = (file: PdfFile, dict: PdfDict, key: string): Option.Option<Box> =>
  Option.flatMap(file.lookupArray(dict, key), ({ items }) => {
    const numbers = items.map((item) => file.resolve(item)).filter(Predicate.isNumber);
    const [x0, y0, x1, y1] = numbers;
    return x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined
      ? Option.none()
      : Option.some([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]);
  });

/** An annotation's normal appearance, the one of its state where there are several (a check box). */
const normalAppearance = (file: PdfFile, annotation: PdfDict): Option.Option<PdfStream> =>
  Option.flatMap(file.lookupDict(annotation, "AP"), (appearances) => {
    const normal = file.lookup(appearances, "N");
    if (isStream(normal)) return Option.some(normal);
    return Option.all([dictOf(normal), file.lookupName(annotation, "AS")]).pipe(
      Option.map(([states, state]) => file.lookup(states, state)),
      Option.filter(isStream),
    );
  });

/** The matrix that fits a form's `/BBox`, turned by its `/Matrix`, to an annotation's rectangle (§12.5.5). */
const fitOf = (file: PdfFile, form: PdfDict, rect: Box): Option.Option<Appearance["fit"]> =>
  Option.map(boxOf(file, form, "BBox"), ([x0, y0, x1, y1]) => {
    const matrix = Option.match(file.lookupArray(form, "Matrix"), {
      onNone: () => [],
      onSome: ({ items }) => items.map((item) => file.resolve(item)).filter(Predicate.isNumber),
    });
    const [xx = 1, xy = 0, yx = 0, yy = 1, dx = 0, dy = 0] = matrix;
    const corners = [x0, x1].flatMap((across) => [y0, y1].map((up) => [across, up] as const));
    const xs = corners.map(([across, up]) => xx * across + yx * up + dx);
    const ys = corners.map(([across, up]) => xy * across + yy * up + dy);
    const [left, bottom] = [Math.min(...xs), Math.min(...ys)];
    const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - bottom];
    const across = width === 0 ? 1 : (rect[2] - rect[0]) / width;
    const up = height === 0 ? 1 : (rect[3] - rect[1]) / height;
    return [across, 0, 0, up, rect[0] - left * across, rect[1] - bottom * up];
  });

const appearanceOf = (
  file: PdfFile,
  item: PdfObject,
  index: number,
  isHidden: IsHidden,
): Option.Option<Appearance> =>
  Option.gen(function* () {
    const annotation = yield* dictOf(file.resolve(item));
    const subtype = Option.getOrElse(file.lookupName(annotation, "Subtype"), () => "");
    const flags = Option.getOrElse(file.lookupNumber(annotation, "F"), () => 0);
    if (NO_TEXT.includes(subtype) || (flags & NOT_SHOWN) !== 0) return yield* Option.none();
    const form = yield* normalAppearance(file, annotation);
    const rect = yield* boxOf(file, annotation, "Rect");
    const fit = yield* fitOf(file, form.dict, rect);

    return {
      form,
      fit,
      // one that is no object of its own can't be referred to, but is told apart
      mcid: isRef(item) ? annotationMcid(item.num) : Number.MIN_SAFE_INTEGER + index,
      isField: subtype === "Widget",
      isHidden: isHidden(annotation.entries.get("OC")),
    };
  });

/** What the annotations of a page show, in the order they are drawn. */
export const appearancesOf = (
  file: PdfFile,
  page: PdfPage,
  isHidden: IsHidden,
): ReadonlyArray<Appearance> =>
  Option.match(file.lookupArray(page.dict, "Annots"), {
    onNone: () => [],
    onSome: ({ items }) =>
      items.flatMap((item, index) => Option.toArray(appearanceOf(file, item, index, isHidden))),
  });

/** The lines of a page, by where they are: glyphs whose baselines are nearer than this may be on one. */
const ROW = 3;

const rowOf = (glyph: TextGlyph): number => Math.round(glyph.y / ROW);

/** Where a glyph is on its line, and among those of its page. */
interface Place {
  readonly x: number;
  readonly index: number;
}

const byPlace = Order.mapInput(Order.Number, (place: Place) => place.x);

/** The visible glyphs of each line, from left to right. */
const rowsOf = (glyphs: ReadonlyArray<TextGlyph>): ReadonlyMap<number, ReadonlyArray<Place>> => {
  const rows = new Map<number, Array<Place>>();
  glyphs.forEach((glyph, index) => {
    if (glyph.text.trim() === "") return;
    const row = rows.get(rowOf(glyph));
    if (row === undefined) rows.set(rowOf(glyph), [{ x: glyph.x, index }]);
    else row.push({ x: glyph.x, index });
  });
  return new Map(
    Array.map(Array.fromIterable(rows), ([row, places]) => [row, Array.sort(places, byPlace)]),
  );
};

/** How many of a line's glyphs start no further right than `across`. */
const countUpTo = (row: ReadonlyArray<Place>, across: number): number => {
  let [low, high] = [0, row.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (row[middle]!.x <= across) low = middle + 1;
    else high = middle;
  }
  return low;
};

/** Where among the glyphs of a page a value goes that is filled in at `at`. */
const placeOf = (
  rows: ReadonlyMap<number, ReadonlyArray<Place>>,
  at: TextGlyph,
): Option.Option<number> => {
  const near = [-1, 0, 1].map((by) => rows.get(rowOf(at) + by) ?? []);
  const before = near.flatMap((row) => {
    const end = countUpTo(row, at.x);
    return row.slice(Math.max(0, end - 1), end);
  });
  if (Array.isReadonlyArrayNonEmpty(before))
    return Option.some(Array.max(before, byPlace).index + 1);
  const after = near.flatMap((row) => row.slice(0, 1));
  return Array.isReadonlyArrayNonEmpty(after)
    ? Option.some(Array.min(after, byPlace).index)
    : Option.none();
};

/**
 * The glyphs of a page with the `values` of its form fields among them: each
 * after the text it is filled in behind, or before the text it is in front of.
 * One on no line of the page is put after it.
 */
export const withValues = (
  glyphs: ReadonlyArray<TextGlyph>,
  values: ReadonlyArray<ReadonlyArray<TextGlyph>>,
): ReadonlyArray<TextGlyph> => {
  if (Array.isReadonlyArrayEmpty(values)) return glyphs;
  const rows = rowsOf(glyphs);
  // what goes before the glyph at each index
  const inserted = new Map<number, Array<TextGlyph>>();
  for (const value of values) {
    const at = value.find(({ text }) => text.trim() !== "");
    if (at === undefined) continue;
    const index = Option.getOrElse(placeOf(rows, at), () => glyphs.length);
    const before = inserted.get(index);
    if (before === undefined) inserted.set(index, [...value]);
    else before.push(...value);
  }
  const out: Array<TextGlyph> = [];
  for (let index = 0; index <= glyphs.length; index++) {
    out.push(...(inserted.get(index) ?? []), ...glyphs.slice(index, index + 1));
  }
  return out;
};
