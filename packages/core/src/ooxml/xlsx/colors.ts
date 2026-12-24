/**
 * SpreadsheetML colours: `rgb`, `theme` (with a `tint`) and `indexed` ones
 * read to `#RRGGBB`, and the document's colours written as ARGB.
 */

import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { findChild, findChildren, type XmlElement } from "../shared/xml.ts";

/** The colours a workbook's cells refer to by number. */
export interface Palette {
  /** The theme's, in the order `theme="n"` counts them. */
  readonly theme: ReadonlyArray<string>;
  readonly indexed: ReadonlyArray<string>;
}

/** Excel's own indexed colours, six digits each; 64 and 65, past them, are the system's. */
const INDEXED = Arr.map(
  Arr.chunksOf(
    (
      "000000FFFFFFFF000000FF000000FFFFFF00FF00FF00FFFF".repeat(2) +
      "800000008000000080808000800080008080C0C0C0808080" +
      "9999FF993366FFFFCCCCFFFF660066FF80800066CCCCCCFF" +
      "000080FF00FFFFFF0000FFFF8000808000000080800000FF" +
      "00CCFFCCFFFFCCFFCCFFFF9999CCFFFF99CCCC99FFFFCC99" +
      "3366FF33CCCC99CC00FFCC00FF9900FF6600666699969696" +
      "003366339966003300333300993300993366333399333333"
    ).split(""),
    6,
  ),
  Arr.join(""),
);

/** The theme's colours in the order cells number them, where the theme part has each dark before its light. */
const THEME = [
  "lt1",
  "dk1",
  "lt2",
  "dk2",
  "accent1",
  "accent2",
  "accent3",
  "accent4",
  "accent5",
  "accent6",
  "hlink",
  "folHlink",
];

/** The palette of a workbook, from its theme and styles parts. */
export const paletteOf = (
  theme: Option.Option<XmlElement>,
  styles: Option.Option<XmlElement>,
): Palette => {
  const scheme = theme.pipe(
    Option.flatMapNullishOr((root) => findChild(root, "themeElements")),
    Option.flatMapNullishOr((el) => findChild(el, "clrScheme")),
  );
  const own = styles.pipe(
    Option.flatMapNullishOr((root) => findChild(root, "colors")),
    Option.flatMapNullishOr((el) => findChild(el, "indexedColors")),
  );
  return {
    theme: Option.match(scheme, {
      onNone: () => [],
      onSome: (el) =>
        THEME.map((name) => {
          const color = findChild(el, name)?.children[0]?.attrs;
          return color?.["lastClr"] ?? color?.["val"] ?? "";
        }),
    }),
    indexed: Option.match(own, {
      onNone: () => INDEXED,
      onSome: (el) =>
        findChildren(el, "rgbColor").map((color) => (color.attrs["rgb"] ?? "").slice(-6)),
    }),
  };
};

/** An RGB channel of a colour of hue `h` (in sixths), lightness `l` and chroma `c`. */
const channel = (h: number, l: number, c: number, offset: number): number => {
  const k = (h + offset) % 6;
  return Math.round(255 * (l - c / 2 + c * Math.min(1, Math.max(0, 2 - Math.abs(k - 3)))));
};

/** The largest chroma a colour of a lightness can have. */
const range = (lightness: number): number => 1 - Math.abs(2 * lightness - 1);

/** `rgb` (six digits) made lighter (`tint` above 0) or darker, keeping its hue and saturation. */
const tinted = (rgb: string, tint: number): string => {
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map(
    (i) => Number.parseInt(rgb.slice(i, i + 2), 16) / 255,
  );
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  const l = max - chroma / 2;
  const hue =
    chroma === 0
      ? 0
      : max === r
        ? ((g - b) / chroma + 6) % 6
        : max === g
          ? (b - r) / chroma + 2
          : (r - g) / chroma + 4;
  const light = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const c = chroma === 0 ? 0 : (chroma / range(l)) * range(light);
  return [3, 1, 5]
    .map((offset) => channel(hue, light, c, offset).toString(16).padStart(2, "0"))
    .join("");
};

/** A colour element's colour as `#RRGGBB`; none for an automatic one, or one that is not in the palette. */
export const colorOf = (el: XmlElement, palette: Palette): Option.Option<string> => {
  const { rgb, theme, indexed, tint } = el.attrs;
  const by = Math.min(1, Math.max(-1, Number(tint ?? 0)));
  return Option.fromUndefinedOr(
    rgb !== undefined
      ? rgb.slice(-6)
      : theme !== undefined
        ? palette.theme[Number(theme)]
        : palette.indexed[Number(indexed)],
  ).pipe(
    Option.filter((base) => /^[\da-f]{6}$/i.test(base)),
    Option.map(
      (base) => `#${(by === 0 || Number.isNaN(by) ? base : tinted(base, by)).toUpperCase()}`,
    ),
  );
};

/**
 * A colour (`#RGB`, `#RRGGBB`, `#RRGGBBAA`, those without `#`, `AARRGGBB`, or
 * `rgb(r, g, b)`) as an opaque ARGB one, Excel's cells having no
 * transparency; none for any other.
 */
export const argbOf = (color: string): Option.Option<string> => {
  const hex = /^(#?)([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.exec(color.trim());
  if (hex !== null) {
    const [, hash = "", digits = ""] = hex;
    const rgb =
      digits.length === 3
        ? digits.replace(/./g, "$&$&")
        : hash === "#"
          ? digits.slice(0, 6)
          : digits.slice(-6);
    return Option.some(`FF${rgb.toUpperCase()}`);
  }
  const channels = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i.exec(color.trim());
  return Option.map(Option.fromNullishOr(channels), ([, ...rgb]) =>
    Str.toUpperCase(
      `ff${rgb.map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`,
    ),
  );
};
