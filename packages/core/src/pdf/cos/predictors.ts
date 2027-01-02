/** Undoing what Flate and LZW data, and a PNG's, were changed by to compress better. */

/** The PNG predictor's addend for one byte (types 1–4; 0 for None and unknown types). */
const pngDelta = (type: number, left: number, up: number, upLeft: number): number => {
  if (type === 1) return left;
  if (type === 2) return up;
  if (type === 3) return (left + up) >> 1;
  if (type !== 4) return 0;
  // Paeth
  const difference = left + up - upLeft;
  const pa = Math.abs(difference - left);
  const pb = Math.abs(difference - up);
  const pc = Math.abs(difference - upLeft);
  return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
};

/** TIFF predictor 2 on 8-bit components: each byte adds the one `bpp` before it. */
export const tiffUnpredict = (data: Uint8Array, bpp: number, rowLength: number): Uint8Array => {
  const out = data.slice();
  for (let row = 0; row + rowLength <= out.length; row += rowLength) {
    for (let index = bpp; index < rowLength; index++)
      out[row + index] = (out[row + index]! + out[row + index - bpp]!) & 0xff;
  }
  return out;
};

/** PNG predictors (10–15): each row of `rowLength` bytes starts with its own predictor type byte, and a pixel has `bpp` bytes. */
export const pngUnpredict = (data: Uint8Array, bpp: number, rowLength: number): Uint8Array => {
  const rows = Math.floor(data.length / (rowLength + 1));
  // a row length past the data's own is not worth a buffer of that size
  if (rows === 0) return new Uint8Array(0);
  const out = new Uint8Array(rows * rowLength);
  let prev = new Uint8Array(rowLength);
  for (let row = 0; row < rows; row++) {
    const type = data[row * (rowLength + 1)]!;
    const src = data.subarray(row * (rowLength + 1) + 1, (row + 1) * (rowLength + 1));
    const cur = out.subarray(row * rowLength, (row + 1) * rowLength);
    for (let index = 0; index < rowLength; index++) {
      const left = index >= bpp ? cur[index - bpp]! : 0;
      const upLeft = index >= bpp ? prev[index - bpp]! : 0;
      cur[index] = (src[index]! + pngDelta(type, left, prev[index]!, upLeft)) & 0xff;
    }
    prev = cur;
  }
  return out;
};
