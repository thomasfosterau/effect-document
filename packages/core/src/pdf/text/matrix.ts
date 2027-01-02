/** Transformation matrices, and the one that takes a page's content to the page as it is seen. */

import * as Match from "effect/Match";
import type { PdfPage } from "../cos/file.ts";

export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m1 × m2`: apply m1, then m2. */
export const mul = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[1] * m2[2],
  m1[0] * m2[1] + m1[1] * m2[3],
  m1[2] * m2[0] + m1[3] * m2[2],
  m1[2] * m2[1] + m1[3] * m2[3],
  m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
  m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
];

export const apply = (matrix: Matrix, xValue: number, yValue: number): [number, number] => [
  matrix[0] * xValue + matrix[2] * yValue + matrix[4],
  matrix[1] * xValue + matrix[3] * yValue + matrix[5],
];

/** The matrix taking user space to an upright page with its origin at the bottom-left. */
export const pageMatrix = (page: PdfPage): { matrix: Matrix; width: number; height: number } => {
  const [x0, y0, x1, y1] = page.mediaBox;
  const difference = x1 - x0;
  const secondDifference = y1 - y0;
  const origin: Matrix = [1, 0, 0, 1, -x0, -y0];
  return Match.value(page.rotate).pipe(
    Match.when(90, () => {
      return {
        matrix: mul(origin, [0, -1, 1, 0, 0, difference]),
        width: secondDifference,
        height: difference,
      };
    }),
    Match.when(180, () => {
      return {
        matrix: mul(origin, [-1, 0, 0, -1, difference, secondDifference]),
        width: difference,
        height: secondDifference,
      };
    }),
    Match.when(270, () => {
      return {
        matrix: mul(origin, [0, 1, -1, 0, secondDifference, 0]),
        width: secondDifference,
        height: difference,
      };
    }),
    Match.orElse(() => {
      return { matrix: origin, width: difference, height: secondDifference };
    }),
  );
};
