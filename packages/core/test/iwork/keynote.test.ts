/** What the Keynote reader reads of a slide, from packages built here and a real one. */

import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { zipSync } from "fflate";
import { assert, expect } from "vite-plus/test";
import {
  type Block,
  blocksToText,
  bulletList,
  header,
  para,
  plainText,
  resourceOf,
  type Shape,
  ShapeGeometry,
  type Slide,
  str,
  strong,
} from "@thomasfosterau/effect-document/Document";
import { bytes, collectDiagnostics, type Content } from "@thomasfosterau/effect-document/Io";
import { chunk } from "../../src/iwork/iwa.ts";
import { makeKeynoteReader } from "../../src/iwork/keynote.ts";
import { ENUMS, FIELDS } from "../../src/iwork/schema.generated.ts";
import { f32, fixedField, lenField, varintField } from "./encode.ts";
import { fixture } from "./fixture.ts";
import { listStyle, object, paragraphStyle, storage } from "./storage.ts";
import { reference, stored, tableObjects, u32, utf8 } from "./table.ts";

const SLIDE = FIELDS["KN.SlideArchive"];
const KIND = ENUMS["KN.PlaceholderArchive.Kind"];
const HOLDER = FIELDS["KN.PlaceholderArchive"];
const DRAWABLE = FIELDS["TSD.DrawableArchive"];
const DATA = FIELDS["TSP.DataInfo"];

type Objects = ReadonlyArray<ReadonlyArray<number>>;

/** A deck whose show lists `slides`, with `objects` in the first one's component. */
const deck = (
  slides: ReadonlyArray<number>,
  objects: Objects,
  files: Record<string, Uint8Array> = {},
  skipped: ReadonlyArray<number> = [],
): Content =>
  bytes(
    zipSync({
      "Index/Document.iwa": chunk(
        new Uint8Array([
          ...object(1, "KN.DocumentArchive", reference(FIELDS["KN.DocumentArchive"].show, 2)),
          ...object(
            2,
            "KN.ShowArchive",
            lenField(
              FIELDS["KN.ShowArchive"].slideTree,
              slides.flatMap((id) => reference(FIELDS["KN.SlideTreeArchive"].slides, 1000 + id)),
            ),
          ),
          ...slides.flatMap((id) =>
            object(1000 + id, "KN.SlideNodeArchive", [
              ...reference(FIELDS["KN.SlideNodeArchive"].slide, id),
              ...varintField(FIELDS["KN.SlideNodeArchive"].isSkipped, skipped.includes(id) ? 1 : 0),
            ]),
          ),
        ]),
      ),
      [`Index/Slide-${slides[0]}.iwa`]: chunk(new Uint8Array(objects.flat())),
      ...files,
    }),
  );
const slideOf = (id: number, stacked: ReadonlyArray<number>, rest: ReadonlyArray<number> = []) =>
  object(id, "KN.SlideArchive", [
    ...stacked.flatMap((drawable) => reference(SLIDE.drawables_z_order, drawable)),
    ...rest,
  ]);
const shapeFields = (owned: number) =>
  reference(FIELDS["TSWP.ShapeInfoArchive"].owned_storage, owned);
/** A place: its corner and size, and its angle. */
type Place = readonly [x: number, y: number, width: number, height: number, angle?: number];
const GEOMETRY = FIELDS["TSD.GeometryArchive"];
const floats = (...values: ReadonlyArray<number>) =>
  values.flatMap((value, index) => fixedField(index + 1, 5, f32(value)));
const geometry = ([xValue, yValue, width, height, angle = 0]: Place) =>
  lenField(DRAWABLE.geometry, [
    ...lenField(GEOMETRY.position, floats(xValue, yValue)),
    ...lenField(GEOMETRY.size, floats(width, height)),
    ...fixedField(GEOMETRY.angle, 5, f32(angle)),
  ]);
const textBox = (id: number, owned: number, place?: Place) =>
  object(id, "TSWP.ShapeInfoArchive", [
    ...(place === undefined
      ? []
      : lenField(
          FIELDS["TSWP.ShapeInfoArchive"].super,
          lenField(FIELDS["TSD.ShapeArchive"].super, geometry(place)),
        )),
    ...shapeFields(owned),
  ]);
const placeholder = (id: number, owned: number, kind?: number) =>
  object(id, "KN.PlaceholderArchive", [
    ...lenField(HOLDER.super, shapeFields(owned)),
    ...(kind === undefined ? [] : varintField(HOLDER.kind, kind)),
  ]);
const group = (id: number, ...children: ReadonlyArray<number>) =>
  object(
    id,
    "TSD.GroupArchive",
    children.flatMap((child) => reference(FIELDS["TSD.GroupArchive"].children, child)),
  );
/** A group of one, in its place. */
const placedGroup = (id: number, place: Place, child: number) =>
  object(id, "TSD.GroupArchive", [
    ...lenField(FIELDS["TSD.GroupArchive"].super, geometry(place)),
    ...reference(FIELDS["TSD.GroupArchive"].children, child),
  ]);
const picture = (id: number, data: number, size?: readonly [number, number]) =>
  object(id, "TSD.ImageArchive", [
    ...lenField(FIELDS["TSD.ImageArchive"].super, [
      ...lenField(DRAWABLE.accessibility_description, utf8("A dot")),
      ...(size === undefined
        ? []
        : lenField(
            DRAWABLE.geometry,
            lenField(
              FIELDS["TSD.GeometryArchive"].size,
              size.flatMap((side, index) => fixedField(index + 1, 5, f32(side))),
            ),
          )),
    ]),
    ...lenField(FIELDS["TSD.ImageArchive"].data, varintField(1, data)),
  ]);

const read = (input: Content, lenient = false) =>
  Effect.gen(function* () {
    const [doc, diagnostics] = yield* collectDiagnostics(
      makeKeynoteReader({ lenient: Option.some(lenient) }).read(input),
    );

    const [show] = doc.blocks;
    assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
    return { doc, slides: show.slides, codes: diagnostics.map((diagnostic) => diagnostic.code) };
  });
/** A slide of one text box. */
const slideWith = (id: number, text: string) => [
  ...slideOf(id, [id + 1]),
  ...textBox(id + 1, id + 2),
  ...storage(id + 2, text),
];

/** A shape's kind and what it holds. */
const heldBy = (shape: Shape): readonly [string, ReadonlyArray<Block>] =>
  Predicate.isTagged(shape, "Placeholder")
    ? [shape.placeholderType, shape.content]
    : Predicate.isTagged(shape, "TextBox")
      ? ["text", shape.content]
      : [shape._tag, Predicate.isTagged(shape, "TableShape") ? [shape.table] : []];
const shapesOf = (slide?: Slide) => slide?.shapes.map(heldBy);

layer(NodeServices.layer)("Keynote slides", (it) => {
  it.effect("reads a real deck's title, text and template", () =>
    Effect.gen(function* () {
      const { slides, codes } = yield* read(bytes(yield* fixture("simple-oneslide.key")));
      expect(slides).toHaveLength(1);
      expect(shapesOf(slides[0])).toEqual([
        ["title", [header(1, [str("Example Presentation")])]],
        ["body", [para([str("This is a subtitle.")])]],
      ]);
      expect(slides[0]?.shapes[0]?.geometry).toEqual(
        Option.some(new ShapeGeometry({ x: 100, y: 129, width: 824, height: 260 })),
      );
      expect(slides[0]?.layout).toEqual(Option.some("Title & Subtitle"));
      // it has a note, without text
      expect(slides[0]?.notes).toEqual(Option.none());
      expect(codes).toEqual([]);
    }),
  );

  it.effect("reads the slides the show skips as hidden", () =>
    Effect.gen(function* () {
      const objects = [slideWith(10, "a"), slideWith(20, "b")];
      const { slides } = yield* read(deck([10, 20], objects, {}, [20]));
      expect(slides.map(({ hidden }) => hidden)).toEqual([Option.none(), Option.some(true)]);
    }),
  );

  it.effect("places shapes, those in a group from its corner, and reports what is turned", () =>
    Effect.gen(function* () {
      const { slides, codes } = yield* read(
        deck(
          [10],
          [
            slideOf(10, [11, 40, 13, 14]),
            textBox(11, 21, [1, 2, 30, 40]),
            storage(21, "own"),
            placedGroup(40, [100, 200, 50, 50], 41),
            placedGroup(41, [10, 20, 50, 50], 12),
            textBox(12, 22, [1, 2, 30, 40]),
            storage(22, "grouped"),
            textBox(13, 23, [5, 5, 30, 40, 45]),
            storage(23, "turned"),
            textBox(14, 24),
            storage(24, "nowhere"),
          ],
        ),
      );
      const places = slides[0]?.shapes.map((shape) =>
        Option.map(shape.geometry, ({ x: xValue, y: yValue, width, height }) => [
          xValue,
          yValue,
          width,
          height,
        ]),
      );
      expect(places).toEqual([
        Option.some([1, 2, 30, 40]),
        Option.some([111, 222, 30, 40]),
        Option.some([5, 5, 30, 40]),
        Option.none(),
      ]);
      expect(codes).toEqual(["keynote.rotationSkipped"]);
    }),
  );

  it.effect("reads placeholders and text boxes from back to front, and the notes", () =>
    Effect.gen(function* () {
      const { slides, codes } = yield* read(
        deck(
          [10],
          [
            slideOf(
              10,
              [12, 11, 13, 14, 15, 16],
              [
                // owned, but not among those stacked
                ...reference(SLIDE.owned_drawables, 11),
                ...reference(SLIDE.owned_drawables, 17),
                ...reference(SLIDE.note, 18),
              ],
            ),
            paragraphStyle(30, { properties: { bold: 1 } }),
            listStyle(31, [ENUMS["TSWP.ListStyleArchive.LabelType"].kString]),
            placeholder(11, 21, KIND.kKindTitlePlaceholder),
            // a title's look is its style's
            storage(21, "Title", { paragraphs: [[0, 30]] }),
            placeholder(12, 22, KIND.kKindBodyPlaceholder),
            storage(22, "one\ntwo", { lists: [[0, 31]] }),
            textBox(13, 23),
            storage(23, "bold", { paragraphs: [[0, 30]] }),
            placeholder(14, 24, KIND.kKindSlideNumberPlaceholder),
            storage(24, "7"),
            // still empty
            placeholder(15, 25, KIND.kKindBodyPlaceholder),
            storage(25, ""),
            placeholder(16, 26),
            storage(26, "other"),
            textBox(17, 27),
            storage(27, "last"),
            object(18, "KN.NoteArchive", reference(1, 28)),
            storage(28, "Say this"),
          ],
        ),
      );
      expect(shapesOf(slides[0])).toEqual([
        ["body", [bulletList([[plainText("one")], [plainText("two")]])]],
        ["title", [header(1, [str("Title")])]],
        ["text", [para([strong([str("bold")])])]],
        ["text", [para([str("other")])]],
        ["text", [para([str("last")])]],
      ]);
      expect(slides[0]?.notes).toEqual(Option.some([para([str("Say this")])]));
      expect(codes).toEqual([]);
    }),
  );

  it.effect("reads tables and what groups hold, and counts the rest", () =>
    Effect.gen(function* () {
      const { slides, codes } = yield* read(
        deck(
          [10],
          [
            slideOf(10, [40, 100, 99, 14]),
            group(40, 41, 13),
            // a group in itself ends
            group(41, 12, 41),
            textBox(12, 22),
            storage(22, "deep"),
            textBox(13, 23),
            storage(23, "in a group"),
            tableObjects(100, {
              rows: [[stored(3, 0x8, u32(1)), stored(3, 0x8, u32(2))]],
              name: "T",
            }),
            // a shape without text; 99 is an object of a kind that isn't read
            textBox(14, 24),
          ],
        ),
      );
      expect(slides[0]?.shapes.map((shape) => blocksToText(heldBy(shape)[1]))).toEqual([
        "deep",
        "in a group",
        "one\ttwo",
      ]);
      expect(slides[0]?.shapes[2]?._tag).toBe("TableShape");
      expect(codes).toEqual(["keynote.objectsSkipped"]);
    }),
  );

  it.effect("reads pictures with their files and sizes", () =>
    Effect.gen(function* () {
      const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]);
      const files = {
        "Index/Metadata.iwa": chunk(
          new Uint8Array(
            object(
              3,
              "TSP.PackageMetadata",
              [5, 6].flatMap((data) =>
                lenField(FIELDS["TSP.PackageMetadata"].datas, [
                  ...varintField(DATA.identifier, data),
                  ...lenField(DATA.preferred_file_name, utf8("dot.gif")),
                  ...lenField(DATA.file_name, utf8(`dot-${data}.gif`)),
                ]),
              ),
            ),
          ),
        ),
        "Data/dot-5.gif": gif,
      };
      const objects = [
        slideOf(10, [50, 40, 52]),
        group(40, 51),
        picture(50, 5, [100, 50.5]),
        picture(51, 5),
        // its file isn't in the package
        picture(52, 6),
      ];
      const { doc, slides, codes } = yield* read(deck([10], objects, files));
      const pictures = slides.flatMap((slide) =>
        slide.shapes.flatMap((shape) => (Predicate.isTagged(shape, "Picture") ? [shape] : [])),
      );
      expect(
        pictures.map((part) => [part.alt, Option.flatMap(part.attr, (value) => value.data)]),
      ).toEqual([
        [Option.some("A dot"), Option.some({ width: "100pt", height: "50.5pt" })],
        [Option.some("A dot"), Option.none()],
      ]);
      expect(
        pictures.map((part) => Option.map(resourceOf(doc, part.src), (resource) => resource.bytes)),
      ).toEqual([Option.some(gif), Option.some(gif)]);
      expect(codes).toEqual(["keynote.objectsSkipped"]);
    }),
  );

  it.effect("follows the show wherever its slides are, then those it doesn't list", () =>
    Effect.gen(function* () {
      const { slides } = yield* read(
        deck([30, 10], [slideWith(10, "second"), slideWith(30, "first")], {
          "Index/Slide-20.iwa": chunk(new Uint8Array(slideWith(20, "third"))),
        }),
      );
      expect(
        slides.map((slide) => slide.shapes.map((shape) => blocksToText(heldBy(shape)[1]))),
      ).toEqual([["first"], ["second"], ["third"]]);
    }),
  );

  it.effect("a table that fails to decode fails the read, or is left out when lenient", () =>
    Effect.gen(function* () {
      const input = deck(
        [10],
        [slideOf(10, [100]), tableObjects(100, { rows: [[stored(3, 0x8)]] })],
      );
      const failure = yield* Effect.flip(read(input));
      expect(failure.code).toEqual(Option.some("MalformedBinary"));
      expect((yield* read(input, true)).codes).toContain("keynote.tableMalformed");
    }),
  );

  it.effect("a malformed object fails the read, or its slide alone when lenient", () =>
    Effect.gen(function* () {
      const input = deck(
        [10, 30],
        [
          slideOf(10, [11]),
          // field 1 has a wire type there is none of
          object(11, "TSD.ImageArchive", [0x0b]),
          slideWith(30, "fine"),
        ],
      );
      const failure = yield* Effect.flip(read(input));
      expect(failure.code).toEqual(Option.some("MalformedBinary"));
      const { slides, codes } = yield* read(input, true);
      expect(
        slides.map((slide) => slide.shapes.map((shape) => blocksToText(heldBy(shape)[1]))),
      ).toEqual([["fine"]]);
      expect(codes).toEqual(["keynote.slideMalformed"]);
    }),
  );
});
