/** The text of an XML part. */

/** Decode UTF-16 code units (an unpaired surrogate becomes U+FFFD). */
const decodeUtf16 = (bytes: Uint8Array, bigEndian: boolean): string => {
  const units = new Uint16Array(bytes.length >> 1);
  for (let index = 0; index < units.length; index++) {
    units[index] = bigEndian
      ? (bytes[2 * index]! << 8) | bytes[2 * index + 1]!
      : bytes[2 * index]! | (bytes[2 * index + 1]! << 8);
  }
  let out = "";
  for (let index = 0; index < units.length; index += 8192) {
    out += String.fromCharCode(...units.subarray(index, index + 8192));
  }
  return out.toWellFormed();
};

/** Decode a part's bytes honouring a BOM or the XML declaration's encoding (UTF-8 or UTF-16). */
export const decodePart = (bytes: Uint8Array): string => {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16(bytes.subarray(2), false);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16(bytes.subarray(2), true);
  // No BOM: UTF-16 still shows as "<\0?\0" or "\0<\0?".
  if (bytes[0] === 0x3c && bytes[1] === 0x00) return decodeUtf16(bytes, false);
  if (bytes[0] === 0x00 && bytes[1] === 0x3c) return decodeUtf16(bytes, true);
  return new TextDecoder("utf-8").decode(bytes);
};
