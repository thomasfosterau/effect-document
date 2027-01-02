/** The code pages RTF's bytes are in: by `\fcharset`, and how each is decoded. */

import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

/** `\fcharsetN` -> Windows code page. Charsets 1 (default) and 2 (symbol) use the document's. */
export const CHARSET_CODE_PAGES = HashMap.make(
  [0, 1252],
  [77, 10000],
  [128, 932],
  [129, 949],
  [134, 936],
  [136, 950],
  [161, 1253],
  [162, 1254],
  [163, 1258],
  [177, 1255],
  [178, 1256],
  [186, 1257],
  [204, 1251],
  [222, 874],
  [238, 1250],
  [254, 437],
  [255, 850],
);

/** The WHATWG encoding labels of the code pages whose label does not follow from their number. */
const LABELS = HashMap.make(
  [866, "ibm866"],
  [874, "windows-874"],
  [932, "shift_jis"],
  [936, "gbk"],
  [949, "euc-kr"],
  [950, "big5"],
  [10000, "macintosh"],
  [10007, "x-mac-cyrillic"],
  [20866, "koi8-r"],
  [21866, "koi8-u"],
  [54936, "gb18030"],
  [65001, "utf-8"],
);

/** A Windows code page's WHATWG encoding label, or none if unsupported. */
const codePageLabel = (cp: number): Option.Option<string> => {
  if (cp >= 1250 && cp <= 1258) return Option.some(`windows-${cp}`);
  if (cp >= 28592 && cp <= 28606) return Option.some(`iso-8859-${cp - 28590}`);
  return HashMap.get(LABELS, cp);
};

/** Decodes a run of bytes in one code page. */
type Decode = (bytes: Uint8Array) => string;

/**
 * cp1252's 0x80–0x9F, per the WHATWG `windows-1252` index (the five bytes
 * cp1252 leaves undefined, 0x81, 0x8D, 0x8F, 0x90 and 0x9D, map to the C1
 * control of the same value). Every other byte is its Latin-1 code point.
 */
const CP1252_C1 =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Decodes cp1252 by table rather than through `TextDecoder`: Node 22's
 * `TextDecoder("windows-1252")` decodes 0x80–0x9F as Latin-1 C1 controls
 * (`\u0093` for a left double quote) instead of the cp1252 characters, and the
 * packages support Node 22.
 */
const decodeCp1252: Decode = (bytes) =>
  globalThis.Array.from(bytes, (byte) =>
    byte >= 0x80 && byte <= 0x9f ? CP1252_C1.charAt(byte - 0x80) : String.fromCharCode(byte),
  ).join("");

/** The upper halves of the DOS code pages (`\pc`, `\pca`), which `TextDecoder` has no labels for. */
const CP437 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐" +
  "└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";
const CP850 =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐" +
  "└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0";

/** Decodes a single-byte code page whose lower half is ASCII by its upper one. */
const decodeUpper =
  (upper: string): Decode =>
  (bytes) =>
    globalThis.Array.from(bytes, (byte) =>
      byte >= 0x80 ? upper.charAt(byte - 0x80) : String.fromCharCode(byte),
    ).join("");

const decoders = new Map<number, Decode>([
  [437, decodeUpper(CP437)],
  [850, decodeUpper(CP850)],
]);

/** A decoder for a code page; unsupported ones (720, 1361, ...) decode as cp1252. */
export const decoderFor = (cp: number): Decode => {
  let decoder = decoders.get(cp);
  if (decoder === undefined) {
    const label = Option.getOrElse(codePageLabel(cp), () => "windows-1252");
    decoder =
      label === "windows-1252"
        ? decodeCp1252
        : Result.getOrElse(
            Result.map(
              // any WHATWG encoding label is accepted at runtime (and an
              // unknown one throws, which falls back to cp1252 below)
              Result.try(() => new TextDecoder(label)),
              (textDecoder): Decode =>
                (bytes) =>
                  textDecoder.decode(bytes),
            ),
            () => decodeCp1252,
          );
    decoders.set(cp, decoder);
  }
  return decoder;
};

/** Whether `byte` starts a two-byte character in a double-byte code page. */
export const isLeadByte = (cp: number, byte: number): boolean => {
  if (cp === 932) {
    return (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc);
  } else if (cp === 936 || cp === 949 || cp === 950 || cp === 54936) {
    return byte >= 0x81 && byte <= 0xfe;
  } else {
    return false;
  }
};

/** Bytes as a string of the same char codes: RTF is 7-bit ASCII, so bytes are not UTF-8. */
export const latin1 = (bytes: Uint8Array): string => {
  let out = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return out;
};
