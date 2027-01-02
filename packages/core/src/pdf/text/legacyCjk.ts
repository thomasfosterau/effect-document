/**
 * The predefined CMaps of the character sets that came before Unicode
 * (ISO 32000-2 §9.7.5.2). The platform's own decoders turn their codes into
 * text, so the large Adobe code-to-CID tables are not needed for it.
 */

import * as Option from "effect/Option";
import { CMap } from "./cmap.ts";

/** One family of predefined CMaps. */
interface CharacterSet {
  /** The `TextDecoder` label of its codes. */
  readonly label: string;
  /** Its code space: pairs of first and last codes, in hexadecimal. */
  readonly codespace: ReadonlyArray<readonly [string, string]>;
  /** The CID of the space in its half-width and its proportional Latin letters, which run on from it in ASCII order. */
  readonly latin: readonly [halfWidth: number, proportional: number];
}

const SHIFT_JIS: CharacterSet = {
  label: "shift_jis",
  codespace: [
    ["00", "80"],
    ["a0", "df"],
    ["8140", "9ffc"],
    ["e040", "fcfc"],
  ],
  latin: [231, 1],
};
const EUC_JP: CharacterSet = {
  label: "euc-jp",
  codespace: [
    ["00", "80"],
    ["8ea0", "8edf"],
    ["a1a1", "fefe"],
  ],
  latin: [231, 1],
};
const GBK: CharacterSet = {
  label: "gbk",
  codespace: [
    ["00", "80"],
    ["8140", "fefe"],
  ],
  latin: [813, 1],
};
const GB_18030: CharacterSet = {
  label: "gb18030",
  codespace: [
    ["00", "80"],
    ["8140", "fefe"],
    ["81308130", "fe39fe39"],
  ],
  latin: [1, 1],
};
const BIG5: CharacterSet = {
  label: "big5",
  codespace: [
    ["00", "80"],
    ["8740", "fefe"],
  ],
  latin: [13648, 1],
};
const EUC_KR: CharacterSet = {
  label: "euc-kr",
  codespace: [
    ["00", "80"],
    ["8141", "fefe"],
  ],
  latin: [8094, 1],
};
/** The 7-bit sets: the double-byte codes of an 8-bit one, without their high bits. */
const sevenBit = (set: CharacterSet): CharacterSet => ({ ...set, codespace: [["2121", "7e7e"]] });

const PATTERNS: ReadonlyArray<readonly [name: RegExp, set: CharacterSet]> = [
  [/RKSJ/, SHIFT_JIS],
  [/^EUC-[HV]$/, EUC_JP],
  [/^(Add-|Ext-|78-)?[HV]$/, sevenBit(EUC_JP)],
  [/^GBK2K-/, GB_18030],
  [/^(GBK|GBKp|GB|GBpc)-EUC-/, GBK],
  [/^GB-[HV]$/, sevenBit(GBK)],
  [/^(B5pc|HKscs-B5|ETen-B5|ETenms-B5)-/, BIG5],
  [/^KSC(ms-UHC|pc-EUC|-EUC)-/, EUC_KR],
  [/^KSC-[HV]$/, sevenBit(EUC_KR)],
];

/** The character collections of Chinese, Japanese and Korean fonts. */
const COLLECTIONS: ReadonlyMap<string, CharacterSet> = new Map([
  ["Japan1", SHIFT_JIS],
  ["GB1", GBK],
  ["CNS1", BIG5],
  ["Korea1", EUC_KR],
]);

/** Whether a CID font's `/Ordering` is a collection whose CIDs Adobe numbers. */
export const isCjkCollection = (ordering: string): boolean => COLLECTIONS.has(ordering);

/**
 * The Latin letter a CID of a CJK character collection is. The characters
 * beyond them need Adobe's tables, which this package does not carry.
 */
export const latinOfCid = (ordering: string, cid: number): Option.Option<string> =>
  Option.fromUndefinedOr(COLLECTIONS.get(ordering)).pipe(
    Option.flatMap(({ latin }) =>
      Option.fromUndefinedOr(latin.find((space) => cid >= space && cid < space + 95)),
    ),
    Option.map((space) => String.fromCharCode(0x20 + cid - space)),
  );

/** The CMaps whose Latin letters are proportional; the others' are half the width of an ideograph. */
const PROPORTIONAL = /^(90msp|90pv|83pv|GBKp|GBpc|B5pc|HKscs|ETenms|KSCms-UHC-[HV]|KSCpc)/;

const bytesOf = (code: number, length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => Math.floor(code / 256 ** (length - 1 - index)) % 256);

/** A predefined CMap of one of the older character sets. */
export interface LegacyCMap {
  /** Its code space, and the CIDs of its Latin letters, whose widths differ from the font's default. */
  readonly cmap: CMap;
  /** The text a code stands for, or `""`. */
  readonly textOf: (code: number, length: number) => string;
}

/** The predefined CMap called `name`, if it is of one of the older character sets. */
export const legacyCMap = (name: string): Option.Option<LegacyCMap> => {
  const set = PATTERNS.find(([pattern]) => pattern.test(name))?.[1];
  if (set === undefined) return Option.none();
  const cmap = new CMap();
  for (const [first, last] of set.codespace)
    cmap.addCodespace(
      bytesOf(Number.parseInt(first, 16), first.length / 2),
      bytesOf(Number.parseInt(last, 16), last.length / 2),
    );
  const [halfWidth, proportional] = set.latin;
  cmap.addCidRange(
    Uint8Array.of(0x20),
    Uint8Array.of(0x7e),
    PROPORTIONAL.test(name) ? proportional : halfWidth,
  );
  // the half-width katakana
  if (set === SHIFT_JIS) cmap.addCidRange(Uint8Array.of(0xa0), Uint8Array.of(0xdf), 326);
  const decoder = new TextDecoder(set.label);
  const highBits = set.codespace.length === 1 ? 0x80 : 0;
  return Option.some({
    cmap,
    textOf: (code, length) => {
      const text = decoder.decode(bytesOf(code, length).map((byte) => byte | highBits));
      return text.includes("\uFFFD") ? "" : text;
    },
  });
};
