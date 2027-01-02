/**
 * Where shapes sit on a slide: `a:xfrm`, in EMU, and a shape's geometry, in
 * points. A group maps its own coordinates onto its place, so the shapes in it
 * are read through every group around them.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { EMU_PER_INCH, ShapeGeometry } from "../../schema/index.ts";
import { findChild, type XmlElement } from "../shared/index.ts";
import { intAttr, isOn, lengthAttr } from "../shared/attributes.ts";
import { EMU_PER_POINT } from "./frame.ts";

/** A turn in degrees clockwise, and a flip, made before it. */
interface Orientation {
  readonly degrees: number;
  readonly flipH: boolean;
  readonly flipV: boolean;
}

/** A shape's place, in EMU, before it is flipped and turned about its centre. */
export interface Box extends Orientation {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What the groups around a shape do to it. */
interface Mapping extends Orientation {
  /** Where a point goes: `[a*x + c*y + e, b*x + d*y + f]`. */
  readonly matrix: readonly [a: number, b: number, c: number, d: number, e: number, f: number];
  readonly scaleX: number;
  readonly scaleY: number;
}

const UNMAPPED: Mapping = {
  matrix: [1, 0, 0, 1, 0, 0],
  scaleX: 1,
  scaleY: 1,
  degrees: 0,
  flipH: false,
  flipV: false,
};

/** The sixty-thousandths of a degree that angles are given in. */
const ANGLE = 60_000;

const turn = (degrees: number): number => ((degrees % 360) + 360) % 360;

/** What `inner` and then `outer` do: a flip turns what is in it the other way. */
const oriented = (outer: Orientation, inner: Orientation): Orientation => ({
  degrees: turn(outer.degrees + (outer.flipH === outer.flipV ? inner.degrees : -inner.degrees)),
  flipH: outer.flipH !== inner.flipH,
  flipV: outer.flipV !== inner.flipV,
});

/** The numbers an element of an `a:xfrm` has as `names`. */
const pair = (xfrm: XmlElement, name: string, names: readonly [string, string]) => {
  const el = findChild(xfrm, name);
  return Option.all([
    lengthAttr(names[0], EMU_PER_INCH, el),
    lengthAttr(names[1], EMU_PER_INCH, el),
  ]);
};

/** The place an `a:xfrm` or `p:xfrm` gives; none when it lacks an offset or an extent. */
export const readBox = (xfrm?: XmlElement): Option.Option<Box> =>
  xfrm === undefined
    ? Option.none()
    : Option.map(
        Option.all([pair(xfrm, "off", ["x", "y"]), pair(xfrm, "ext", ["cx", "cy"])]),
        ([[xValue, yValue], [width, height]]) => ({
          x: xValue,
          y: yValue,
          width: Math.max(0, width),
          height: Math.max(0, height),
          degrees: turn(Option.getOrElse(intAttr("rot", xfrm), () => 0) / ANGLE),
          flipH: isOn("flipH", xfrm),
          flipV: isOn("flipV", xfrm),
        }),
      );

/** The box that `inner` takes in the groups of `outer`. */
const mapped = (outer: Mapping, inner: Box): Box => {
  const [first, second, third, delta, end, value] = outer.matrix;
  const [cx, cy] = [inner.x + inner.width / 2, inner.y + inner.height / 2];
  const [width, height] = [inner.width * outer.scaleX, inner.height * outer.scaleY];
  return {
    x: first * cx + third * cy + end - width / 2,
    y: second * cx + delta * cy + value - height / 2,
    width,
    height,
    ...oriented(outer, inner),
  };
};

/** The scale from a group's own coordinates to its extent: none for a side without a length. */
const scaleOf = (extent: number, own: number): number => (own > 0 ? extent / own : 1);

/** What `outer` and the group `group` in it do to the shapes in the group. */
const inGroup = (outer: Mapping, group: XmlElement): Mapping => {
  const properties = findChild(group, "grpSpPr");
  const xfrm = properties === undefined ? undefined : findChild(properties, "xfrm");
  const box = readBox(xfrm);
  if (xfrm === undefined || Option.isNone(box)) return { ...outer };
  const placed = mapped(outer, box.value);
  const [ownX, ownY] = Option.getOrElse(pair(xfrm, "chOff", ["x", "y"]), () => [
    box.value.x,
    box.value.y,
  ]);
  const [ownWidth, ownHeight] = Option.getOrElse(pair(xfrm, "chExt", ["cx", "cy"]), () => [
    box.value.width,
    box.value.height,
  ]);
  const [scaleX, scaleY] = [scaleOf(placed.width, ownWidth), scaleOf(placed.height, ownHeight)];
  const [sin, cos] = [
    Math.sin((placed.degrees * Math.PI) / 180),
    Math.cos((placed.degrees * Math.PI) / 180),
  ];
  const [toX, toY] = [placed.flipH ? -scaleX : scaleX, placed.flipV ? -scaleY : scaleY];
  const [first, second, third, delta] = [cos * toX, sin * toX, -sin * toY, cos * toY];
  // the centre of the group's own coordinates goes to the group's centre
  const [fromX, fromY] = [ownX + ownWidth / 2, ownY + ownHeight / 2];
  const centreX = placed.x + placed.width / 2;
  const centreY = placed.y + placed.height / 2;
  return {
    matrix: [
      first,
      second,
      third,
      delta,
      centreX - first * fromX - third * fromY,
      centreY - second * fromX - delta * fromY,
    ],
    scaleX,
    scaleY,
    degrees: placed.degrees,
    flipH: placed.flipH,
    flipV: placed.flipV,
  };
};

/** An element of a shape tree. */
export interface TreeElement {
  readonly el: XmlElement;
  /** Whether it is in a group. */
  readonly grouped: boolean;
  /** The place on the slide of a box in the element's own coordinates. */
  readonly onSlide: (box: Box) => Box;
}

/**
 * A shape tree's elements in document order, groups' members after the
 * group. The traversal is an unfold over an explicit stack, so a deeply
 * nested group tree cannot overflow the call stack.
 */
export const treeElements = (spTree: XmlElement): ReadonlyArray<TreeElement> =>
  Array.unfold(
    spTree.children.toReversed().map((el) => ({ el, within: UNMAPPED })),
    (stack) =>
      Option.map(Option.fromUndefinedOr(stack.pop()), ({ el, within }) => {
        if (el.name === "grpSp") {
          const mapping = inGroup(within, el);
          el.children.toReversed().forEach((child) => stack.push({ el: child, within: mapping }));
        }
        const grouped = within !== UNMAPPED;
        return [
          { el, grouped, onSlide: (box: Box) => (grouped ? mapped(within, box) : box) },
          stack,
        ] as const;
      }),
  );

const flipOf = ({ flipH, flipV }: Orientation): ShapeGeometry["flip"] =>
  flipH || flipV
    ? Option.some(flipH && flipV ? "both" : flipH ? "horizontal" : "vertical")
    : Option.none();

/** A length in points, to the EMU. */
const points = (emu: number): number => Math.round(emu) / EMU_PER_POINT;

/** A place as a shape's geometry. */
export const geometryOf = (box: Box): ShapeGeometry => {
  // an angle is given to a sixty-thousandth of a degree
  const degrees = turn(Math.round(box.degrees * ANGLE) / ANGLE);
  return new ShapeGeometry({
    x: points(box.x),
    y: points(box.y),
    width: points(box.width),
    height: points(box.height),
    rotation: Option.liftPredicate(degrees, (angle) => angle !== 0),
    flip: flipOf(box),
  });
};

/** A shape's geometry as a place. */
export const boxOf = ({
  x: xValue,
  y: yValue,
  width,
  height,
  rotation,
  flip,
}: ShapeGeometry): Box => {
  const flips = Option.getOrElse(flip, () => "none");
  return {
    x: Math.round(xValue * EMU_PER_POINT),
    y: Math.round(yValue * EMU_PER_POINT),
    width: Math.max(0, Math.round(width * EMU_PER_POINT)),
    height: Math.max(0, Math.round(height * EMU_PER_POINT)),
    degrees: turn(Option.getOrElse(rotation, () => 0)),
    flipH: flips === "horizontal" || flips === "both",
    flipV: flips === "vertical" || flips === "both",
  };
};

/** A place that is neither turned nor flipped. */
export const upright = (xValue: number, yValue: number, width: number, height: number): Box => ({
  x: xValue,
  y: yValue,
  width,
  height,
  degrees: 0,
  flipH: false,
  flipV: false,
});

/** A place as an `a:xfrm`, or the `p:xfrm` of a graphic frame. */
export const xfrmXml = (element: "a:xfrm" | "p:xfrm", box: Box): string => {
  const angle = Math.round(box.degrees * ANGLE) % (360 * ANGLE);
  return (
    `<${element}${angle === 0 ? "" : ` rot="${angle}"`}${box.flipH ? ` flipH="1"` : ""}${box.flipV ? ` flipV="1"` : ""}>` +
    `<a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.width}" cy="${box.height}"/></${element}>`
  );
};
