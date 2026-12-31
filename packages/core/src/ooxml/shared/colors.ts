/** Colours as the OOXML parts write them: six hexadecimal digits. */

import * as Option from "effect/Option";

/**
 * A colour (`#RGB`, `#RRGGBB`, `#RRGGBBAA`, those without `#`, `AARRGGBB`, or
 * `rgb(r, g, b)`) as six upper-case digits, without its transparency; none for
 * any other.
 */
export const rgbOf = (color: string): Option.Option<string> => {
  const hex = /^(#?)([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.exec(color.trim());
  if (hex !== null) {
    const [, hash = "", digits = ""] = hex;
    const rgb =
      digits.length === 3
        ? digits.replace(/./g, "$&$&")
        : hash === "#"
          ? digits.slice(0, 6)
          : digits.slice(-6);
    return Option.some(rgb.toUpperCase());
  }
  const channels = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i.exec(color.trim());
  return Option.map(Option.fromNullishOr(channels), ([, ...rgb]) =>
    rgb
      .map((name) => Math.min(255, Number(name)).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase(),
  );
};
