/**
 * The characters of the symbol fonts, whose text has codes of its own instead
 * of Unicode: what a file holds for a Greek letter in Symbol is a Latin one.
 *
 * The tables are those of dingbat-to-unicode (BSD-2-Clause, Michael Williamson).
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";

/**
 * The characters of each font, from code 0x20 to 0xFF, as how far each is from
 * the one after the last: in base 36, with `*n` for `n` that follow on, and
 * `_` or `_n` for codes without a character.
 */
const TABLES = /* @__PURE__ */ new Map<string, string>([
  [
    "symbol",
    "*2 6ou -6ou 6ov -6ov 0 6p2 -6p2 *4 6p1 -6p1 *h 6px -62d 0 k -k 0 g -k 3 1 1j -1k *3 " +
      "1 0 -9 8 1 *2 s -q -c 9 -j -n0 6oo -6oo 6rr -6rr 6am -5n2 0 k -k 0 g -k 3 1 r -s *3 " +
      "1 0 -9 8 1 *2 g -e -c 9 -j -n0 *3 _x 6ct -5p7 5lr fl -f5 d5 -6fh 79s 2 -2 -6 -y5 -5 " +
      "*3 -6hw 0 681 fl -6mn 6kl -s -dd -65o 6lk 0 -q -f7 q1 -y -e3 -3l -11 a -5 am -3 -41 " +
      "z 0 2g 3 -4 -3 3 -3j 0 m -q -6l6 -6 6ew 6k a 4q -6qi 6m2 0 -2d -5 *3 s6 20t -9cr -6 " +
      "6ew 6m ax *2 3 *2 3 *3 _ 2fy -2qn 6s 3x -3y 3g *2 3 *2 4 *2 _",
  ],
  [
    "wingdings",
    "0 2r1k -2jd4 -2 2j4h 7t *2 f -2jcq 2jcr 0 -4a *3 5u 0 c *2 -d -2k6i 2k5u 1 1 *2 -a 0 " +
      "-2jdy 5 2jcw -2jcz 2jcy -8z 0 -2jar 1 -2 1 2jjk -2jiv 2jmd -2jmg 2jc9 5p -an -3 " +
      "-2j1m -5p 2j1h -2iu7 2j9d -2jah 2jah -2jah 0 -6w 4 2jh5 -2jgy f *b 2joc 4 -2jm3 2jde " +
      "-2jib 2jyq 0 -2jpc 0 2jpo -2j79 -ti b3 r6 -1kz 1ox -1pe 2jto 0 hr 0 -2jt5 2iqj -2ido " +
      "*9 2ide -2idf *9 2jf2 -3 0 1 -6 -3 0 1 -2khz -e0 262 1m 2iwd 1 1 0 -gd -2jkm 2k0z 1e " +
      "3 -2k01 2k05 3 3 -3 -2iv6 -1q3 1pz 0 1 -x4 5 2ja7 *b -2iek *7 2ilu 0 -n -2 2 -2 -7 " +
      "*3 -2ka1 -6 1o1 1 -2 1 -k 1 -2 1 2j18 1 -2 1 *2 1 -2 9 1 -2 1 *2 1 -2 -2kyh 1 -2 1 " +
      "1sq -1si 1sd -2 2 -2 2j6x 0 -jc -2jfo 2jfn 1 _",
  ],
  [
    "wingdings 2",
    "0 2r1l *3 -2jd6 -5 2jct -2 1z *8 -77 79 2 -w *3 -c 1 1 -w 0 4 *3 -9g 0 9e *5 -9o 0 " +
      "9m 0 -j 2q 3 -4 -2jmt 14b -14c 14b 0 2io7 -2j2o 2j08 2 -3 0 -2kvr 2kvv *2 -m -3 0 1 " +
      "-e -3 0 1 -2jxu -3v *9 45 hi *9 _ -af 2j2j -2j15 0 1kw -1er 2jah k *b 74 0 -2kdh " +
      "2kla -2j9g -qb -5 2jzt 1 1 -2kmp 1et 2j7w 0 -2jyo -2n 0 2k1b *3 -2k1e 2k1d *3 -2iy8 " +
      "-5 -127 2k0i -2k0j 2k0i *3 -2iyd -4 -126 2k0l -2k0b 0 16a 0 -c 0 -4j 4i -4g -2 4g 0 " +
      "2iu4 *v 1 1 1 2 0 -2jrp 2jrp 1 1 1 -2jru 2jrd 3 -2jrt 2jrx 6 -2ivd 0 -2ab 6 _6",
  ],
  [
    "wingdings 3",
    "0 8jj 1 -2 1 2 0 1 -2 7 1 -2 1 2 1 2 1 -q 0 4 1 -2 1 -x 2a *7 -o *3 -k 2 -6 0 4 1 -2 " +
      "1 7 -3 0 -3 -v 0 -1k5 -2w -y x 71 -4n -b8 1xp 2j1j *b -2k 1 -2 1 *2 1 -2 1 0 -2k6g 9 " +
      "-a 9 2 -b a -b 17 -2 1 0 2jyy 1 -2 _ 1 -2itb *3 -19 1 -2 1 2iy8 1 -2 1 0 1 -2 1 0 1 " +
      "-2 1 0 1 -2 1 -w 1 -2 1 0 1 -2 1 0 1 -2 1 k 1 1 1 1 1 1 33 *3 -36 1 1 1 1 1 1 -2 1 " +
      "2k 1 -2 1 -2o 1 -2 1 0 1 -2 1 0 1 -2 1 -2izk *7 2j00 1 -2 1 *2 1 -2 9 1 -2 1 *2 1 -2 " +
      "9 1 -2 1 *2 1 -2 9 1 -2 1 0 1 -2 1 _f",
  ],
  [
    "webdings",
    "0 2r12 0 -7 3 -c1 -1d ds 2o 0 6 0 -jg 2o km -3 -4o *2 -2k10 *3 -e -2 4 -2 a *2 2k0v " +
      "o 6k -lm *3 1 g -j 4 -b 6 lh -d3 -8q 30 0 -2t -a lq -li lv -aw -2 -4 -2p -ad 0 gm 40 " +
      "-41 -4 0 -2ijc -w1 2jkt -2is7 2itg -e4 ei -2itz 2ir9 1i w 6 5z -gl -2ij5 2itc -2a " +
      "-59 0 -2jd3 2jku -30 5 -2jkr jo -1er 2kgm -5c -2k2n 2k2m 2 _ 5i 0 e 0 -f -g0 -4z " +
      "-2j11 2j0q 9 -3 -7 8 0 jt -55 75 -fn -56 57 -22 ae *2 -2jed 2jbo 0 -3 2 1e *2 -1z -6 " +
      "24 0 -6s 7a 0 -2u -45 77 0 -t -2 -7 -eo -i -5 0 d 7r -82 9k -9l c 9c -5 4 -4 -9u 0 " +
      "9q -1s 6h *2 -1b -cs cs 0 -4e 4h -2 13 0 l -m 1d -5n 0 5l -6x -2 3y -gh *3 -2j3a " +
      "2j3a -2 1 0 1 -2 -g 4 q1 3 -nn -6 np -2 -2k21 c9 2jpi -8v -dy gg *3 76 -j0 -q -8 -b " +
      "-e gz 1 -2 1 -3a -ku 1 -2 fv",
  ],
]);

/** The characters of a table, "" where it has none. */
const charactersOf = (table: string): ReadonlyArray<string> => {
  const characters: Array<string> = [];
  let next = 0x20;
  for (const step of table.split(" ")) {
    const count = Number.parseInt(step.slice(1) || "1", 36);
    if (step.startsWith("_")) characters.push(...Array.makeBy(count, () => ""));
    else if (step.startsWith("*"))
      characters.push(...Array.makeBy(count, () => String.fromCodePoint(next++)));
    else {
      next += Number.parseInt(step, 36);
      characters.push(String.fromCodePoint(next++));
    }
  }
  return characters;
};

/** A symbol font's characters, by their codes. */
export type SymbolFont = ReadonlyArray<string>;

/** The symbol font called `name`, if it is one whose characters are known. */
export const symbolFont = (name: string): Option.Option<SymbolFont> =>
  Option.map(Option.fromUndefinedOr(TABLES.get(name.trim().toLowerCase())), charactersOf);

/** Where the codes of a symbol font are in Unicode's private use area. */
const PRIVATE = 0xf000;

/** The character with `code` in a symbol font, which may be in the private use area. */
export const symbolCharacter = (font: SymbolFont, code: number): Option.Option<string> =>
  Option.filter(
    Option.fromUndefinedOr(font[(code >= PRIVATE ? code - PRIVATE : code) - 0x20]),
    (character) => character !== "",
  );

/** Text in a symbol font as Unicode. A character the font has not is left as it is. */
export const symbolText = (font: SymbolFont, text: string): string =>
  text.replace(/[\u0020-\u00ff\uf020-\uf0ff]/g, (character) =>
    Option.getOrElse(symbolCharacter(font, character.charCodeAt(0)), () => character),
  );

/** Whether `code` is a character without its font: not in the private use area, nor half of one. */
export const isCharacter = (code: number): boolean =>
  code >= 0x20 && code <= 0xffff && !(code >= 0xd800 && code <= 0xf8ff);

const PRIVATE_TEXT = /[\uf020-\uf0ff]/;

/**
 * The text of an Office run, in whichever of `fonts` is a symbol font: Office
 * keeps such a font's characters in the private use area.
 */
export const officeText = (text: string, fonts: () => ReadonlyArray<string>): string =>
  PRIVATE_TEXT.test(text)
    ? Option.match(Option.firstSomeOf(fonts().map(symbolFont)), {
        onNone: () => text,
        onSome: (font) =>
          text.replace(/[\uf020-\uf0ff]+/g, (characters) => symbolText(font, characters)),
      })
    : text;
