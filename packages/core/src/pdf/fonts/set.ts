/**
 * The fonts a document is set in: the standard Helvetica and Courier, which
 * every viewer has but which hold only WinAnsiEncoding's characters, and the
 * font files supplied for everything else, embedded with the glyphs used.
 */

import * as Schema from "effect/Schema";
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as String from "effect/String";
import { optionOf, setting, settingOr } from "../../io/settings.ts";
import {
  type PdfDict,
  type PdfObject,
  type PdfRef,
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfLatin1,
  pdfName,
} from "../cos/objects.ts";
import { type PdfBuilder, flateStream } from "../cos/serialize.ts";
import { type StandardFont, baseEncoding, standardWidths, winAnsiCode } from "../text/encodings.ts";
import { type FontProgram, readFont } from "./sfnt.ts";

/** A font family: TrueType or OpenType font files (`.ttf`, `.otf`, or the first font of a `.ttc`). */
export const PdfFontFamily = Schema.Struct({
  regular: Schema.Uint8Array,
  /** Without it, bold text is the regular face with thickened outlines. */
  bold: setting(Schema.Uint8Array),
  /** Without it, italic text is the regular face, slanted. */
  italic: setting(Schema.Uint8Array),
  boldItalic: setting(Schema.Uint8Array),
});
export type PdfFontFamily = typeof PdfFontFamily.Type;

/**
 * The fonts to embed. Each character is set in the first family that has it;
 * one that none has falls back to the standard font (Helvetica, or Courier for
 * code), then to the families given for the other kind of text.
 */
export const PdfFonts = Schema.Struct({
  /** Families for headings and prose, in order of preference. */
  text: setting(Schema.Array(PdfFontFamily)),
  /** Families for code, in order of preference. */
  mono: setting(Schema.Array(PdfFontFamily)),
});
export type PdfFonts = typeof PdfFonts.Type;

/** What of a text's style picks its font. */
export interface FontStyle {
  readonly bold: boolean;
  readonly italic: boolean;
  readonly mono: boolean;
}

/** A supplied font file, and what of it the document uses. */
interface Source {
  readonly index: number;
  readonly program: FontProgram;
  /** The character each used glyph stands for, for `/ToUnicode`. */
  readonly used: Map<number, string>;
}

interface StandardFace {
  readonly _tag: "Standard";
  readonly font: StandardFont;
}

/** A supplied font standing for a style, which its file may lack. */
interface EmbeddedFace {
  readonly _tag: "Embedded";
  readonly source: Source;
  readonly style: FontStyle;
  readonly thicken: boolean;
  readonly slant: boolean;
}

/** The font a character is set in. */
type Face = StandardFace | EmbeddedFace;

const standardFont = (fontStyle: FontStyle): StandardFont => {
  const family = fontStyle.mono ? "Courier" : "Helvetica";
  if (fontStyle.bold && fontStyle.italic) return `${family}-BoldOblique`;
  if (fontStyle.bold) return `${family}-Bold`;
  if (fontStyle.italic) return `${family}-Oblique`;
  return family;
};

const winAnsiNames = baseEncoding("WinAnsiEncoding");
const REPLACEMENT = 0x3f; // "?"

const widthCache = new Map<StandardFont, ReturnType<typeof standardWidths>>();

/** The advance of a character in a standard font; one it lacks is set as `?`. */
const standardWidth = (ch: string, font: StandardFont): number => {
  let widths = widthCache.get(font);
  if (widths === undefined) {
    widths = standardWidths(font);
    widthCache.set(font, widths);
  }
  return widths(winAnsiNames[winAnsiCode(ch) ?? REPLACEMENT] ?? "") ?? 556;
};

/** Text as a WinAnsiEncoding string. */
const standardText = (text: string): string => {
  let out = "(";
  for (const ch of text) {
    const winAnsiCodeValue = winAnsiCode(ch) ?? REPLACEMENT;
    if (winAnsiCodeValue === 0x28 || winAnsiCodeValue === 0x29 || winAnsiCodeValue === 0x5c)
      out += "\\" + globalThis.String.fromCharCode(winAnsiCodeValue);
    else if (winAnsiCodeValue < 0x20 || winAnsiCodeValue > 0x7e)
      out += "\\" + winAnsiCodeValue.toString(8).padStart(3, "0");
    else out += globalThis.String.fromCharCode(winAnsiCodeValue);
  }
  return out + ")";
};

const hex4 = (total: number): string => total.toString(16).padStart(4, "0");

/** Text as UTF-16BE, in hex. */
const utf16Hex = (text: string): string =>
  globalThis.Array.from({ length: text.length }, (_, index) => hex4(text.charCodeAt(index))).join(
    "",
  );

/** A number as a content stream writes it. */
export const num = (total: number): string => {
  const replaceText = total.toFixed(2).replace(/\.?0+$/, "");
  return replaceText === "-0" ? "0" : replaceText;
};

/** The resource name of a face's font. */
const faceKey = (face: Face): string => {
  if (Predicate.isTagged(face, "Standard")) return "F" + face.font.replace(/[^A-Za-z]/g, "");
  const { bold, italic, mono } = face.style;
  return `E${face.source.index}${bold ? "B" : ""}${italic ? "I" : ""}${mono ? "M" : ""}`;
};

/** How far a slanted face leans: the tangent of 12 degrees, as Helvetica-Oblique does. */
const SLANT = 0.21;
/** The outline drawn around a thickened face's glyphs, as a fraction of the font size. */
const THICKEN = 0.03;

const BOLD_FLAG = 1 << 18;
const ITALIC_FLAG = 1 << 6;
const SYMBOLIC_FLAG = 1 << 2;
const FIXED_PITCH_FLAG = 1;

/** Characters of scripts whose letters join, reorder or run right to left, none of which is done here. */
const COMPLEX = /[\u0590-\u08ff\u0900-\u0dff\u0f00-\u109f\u1780-\u18af\ufb1d-\ufdff\ufe70-\ufefc]/u;

/** The subset tag of a font holding `glyphs`: six letters, the same for the same glyphs. */
const subsetTag = (glyphs: ReadonlyArray<number>): string => {
  let hash = 0x811c9dc5;
  for (const glyph of glyphs) hash = Math.imul(hash ^ glyph, 0x01000193) >>> 0;
  return globalThis.Array.from({ length: 6 }, () => {
    const letter = globalThis.String.fromCharCode(65 + (hash % 26));
    hash = Math.floor(hash / 26);
    return letter;
  }).join("");
};

/** The `/W` array: each run of consecutive CIDs, then their widths. */
const widthsArray = (widths: ReadonlyArray<readonly [cid: number, width: number]>): PdfObject => {
  const runs: Array<{ readonly first: number; readonly widths: Array<number> }> = [];
  for (const [cid, width] of widths) {
    const run = runs[runs.length - 1];
    if (run !== undefined && cid === run.first + run.widths.length) run.widths.push(width);
    else runs.push({ first: cid, widths: [width] });
  }
  return pdfArray(runs.flatMap((run) => [run.first, pdfArray(run.widths)]));
};

/** The most `bfchar` lines one block of a CMap may have. */
const CMAP_BLOCK = 100;

/** The `/ToUnicode` CMap: the text each CID stands for. */
const toUnicode = (characters: ReadonlyArray<readonly [cid: number, text: string]>): Uint8Array =>
  latin1ToBytes(
    [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo <</Registry (Adobe) /Ordering (UCS) /Supplement 0>> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<0000> <ffff>",
      "endcodespacerange",
      ...Array.chunksOf(characters, CMAP_BLOCK).flatMap((block) => [
        `${block.length} beginbfchar`,
        block.map(([cid, text]) => `<${hex4(cid)}> <${utf16Hex(text)}>`).join("\n"),
        "endbfchar",
      ]),
      "endcmap",
      "CMapName currentdict /CMap defineresource pop",
      "end",
      "end",
    ].join("\n"),
  );

/** A character's place in the document's fonts. */
interface Setting {
  readonly face: Face;
  /** Its advance, in thousandths of the font size. */
  readonly width: number;
  /** Its glyph; 0 in a standard font. */
  readonly glyph: number;
  /** Whether no font has it, so that it shows as `?`. */
  readonly missing: boolean;
}

/** The faces of a family that can set a style, best first: the regular one stands in for characters the others lack. */
const facesOf = (
  family: PdfFontFamily,
  style: FontStyle,
  sourceOf: (file: Uint8Array) => Source,
): ReadonlyArray<EmbeddedFace> => {
  const face = (
    file: Option.Option<Uint8Array>,
    bold: boolean,
    italic: boolean,
  ): ReadonlyArray<EmbeddedFace> =>
    Array.fromOption(
      Option.map(file, (data) => ({
        _tag: "Embedded" as const,
        source: sourceOf(data),
        style,
        thicken: style.bold && !bold,
        slant: style.italic && !italic,
      })),
    );
  return [
    ...(style.bold && style.italic ? face(optionOf(family.boldItalic), true, true) : []),
    ...(style.bold ? face(optionOf(family.bold), true, false) : []),
    ...(style.italic ? face(optionOf(family.italic), false, true) : []),
    ...face(Option.some(family.regular), false, false),
  ];
};

/** The character's place in the first of `faces` that has it. */
const settingIn = (ch: string, faces: ReadonlyArray<EmbeddedFace>): Option.Option<Setting> => {
  const cp = ch.codePointAt(0) ?? 0;
  for (const face of faces) {
    const { program } = face.source;
    const glyph = program.glyphOf(cp);
    if (glyph !== 0)
      return Option.some({ face, glyph, width: program.advanceOf(glyph), missing: false });
  }
  return Option.none();
};

/** The fonts of one style, in the order they are tried. */
interface Styling {
  readonly preferred: ReadonlyArray<EmbeddedFace>;
  readonly standard: StandardFace;
  readonly fallback: ReadonlyArray<EmbeddedFace>;
  /** The characters placed so far. */
  readonly settings: Map<string, Setting>;
}

/** A stretch of text in one face. */
interface Run {
  readonly face: Face;
  text: string;
  /** Its advance, in thousandths of the font size; not worked out when it is the only one. */
  width: number;
  readonly glyphs: Array<number>;
  /** Whether a glyph in it already stands for another character, so the text must be spelled out. */
  readonly spelled: boolean;
}

const count = (counts: Map<string, number>, ch: string): void =>
  void counts.set(ch, (counts.get(ch) ?? 0) + 1);

/** Use a glyph for a character: whether it stands for that one, not for another that got it first. */
const claims = ({ used }: Source, glyph: number, ch: string): boolean => {
  const owner = used.get(glyph);
  if (owner === undefined) used.set(glyph, ch);
  return owner === undefined || owner === ch;
};

/** The fonts of one document: measures text, shows it, and writes the fonts it used. */
export class FontSet {
  private readonly families: {
    readonly text: ReadonlyArray<PdfFontFamily>;
    readonly mono: ReadonlyArray<PdfFontFamily>;
  };
  private readonly sources = new Map<Uint8Array, Source>();
  /** The faces used, by resource name. */
  private readonly faces = new Map<string, Face>();
  /** By the standard font of the style. */
  private readonly stylings = new Map<StandardFont, Styling>();
  /** The characters no font has, drawn as `?`, with how often. */
  readonly replaced = new Map<string, number>();
  /** The characters set in a supplied font whose script needs shaping, with how often. */
  readonly unshaped = new Map<string, number>();

  constructor(fonts: Option.Option<PdfFonts>) {
    const given = settingOr(fonts, {});
    this.families = { text: settingOr(given.text, []), mono: settingOr(given.mono, []) };
    // read them all now, so a bad file fails whether or not the document needs it
    for (const family of [...this.families.text, ...this.families.mono])
      facesOf(family, { bold: true, italic: true, mono: false }, this.sourceOf);
  }

  /** Whether any fonts were supplied. */
  get embeds(): boolean {
    return this.sources.size > 0;
  }

  private readonly sourceOf = (file: Uint8Array): Source => {
    let source = this.sources.get(file);
    if (source === undefined) {
      source = { index: this.sources.size, program: readFont(file), used: new Map() };
      this.sources.set(file, source);
    }
    return source;
  };

  private stylingOf(style: FontStyle): Styling {
    const font = standardFont(style);
    let styling = this.stylings.get(font);
    if (styling === undefined) {
      const { text, mono } = this.families;
      const faces = (families: ReadonlyArray<PdfFontFamily>) =>
        families.flatMap((family) => facesOf(family, style, this.sourceOf));
      styling = {
        preferred: faces(style.mono ? mono : text),
        standard: { _tag: "Standard", font },
        fallback: faces(style.mono ? text : mono),
        settings: new Map(),
      };
      this.stylings.set(font, styling);
    }
    return styling;
  }

  /** The character's place in a style's fonts. */
  private settingOf(ch: string, { preferred, standard, fallback, settings }: Styling): Setting {
    const placed = settings.get(ch);
    if (placed !== undefined) return placed;
    const missing = winAnsiCode(ch) === undefined;
    const chosen = Option.getOrElse(
      Option.orElse(settingIn(ch, preferred), () =>
        missing ? settingIn(ch, fallback) : Option.none(),
      ),
      () => ({ face: standard, width: standardWidth(ch, standard.font), glyph: 0, missing }),
    );
    settings.set(ch, chosen);
    return chosen;
  }

  /** The advance of text, in thousandths of the font size. */
  widthOf(text: string, style: FontStyle): number {
    const styling = this.stylingOf(style);
    let total = 0;
    if (!this.embeds) {
      // the common case, without a lookup for each character
      for (const ch of text) total += standardWidth(ch, styling.standard.font);
      return total;
    }
    for (const ch of text) total += this.settingOf(ch, styling).width;
    return total;
  }

  /** The whole of a text, when there is only the standard font to set it in. */
  private standardRun(text: string, face: StandardFace): Run {
    for (const ch of text) if (winAnsiCode(ch) === undefined) count(this.replaced, ch);
    return { face, text, width: 0, glyphs: [], spelled: false };
  }

  private runsOf(text: string, style: FontStyle): ReadonlyArray<Run> {
    const styling = this.stylingOf(style);
    if (!this.embeds) return [this.standardRun(text, styling.standard)];
    const runs: Run[] = [];
    for (const ch of text) {
      const { face, glyph, width, missing } = this.settingOf(ch, styling);
      if (missing) count(this.replaced, ch);
      const spelled = Predicate.isTagged(face, "Embedded") && !claims(face.source, glyph, ch);
      if (Predicate.isTagged(face, "Embedded") && COMPLEX.test(ch)) count(this.unshaped, ch);
      const last = runs[runs.length - 1];
      if (last !== undefined && last.face === face && last.spelled === spelled) {
        last.text += ch;
        last.width += width;
        last.glyphs.push(glyph);
      } else runs.push({ face, text: ch, width, glyphs: [glyph], spelled });
    }
    return runs;
  }

  /** The operators showing `text` from a baseline origin, stroked and filled in `colour` (an `r g b`). */
  show(
    text: string,
    style: FontStyle,
    size: number,
    xValue: number,
    yValue: number,
    colour: Option.Option<string>,
  ): ReadonlyArray<string> {
    let left = xValue;
    return this.runsOf(text, style).flatMap((run) => {
      const at = left;
      left += (run.width * size) / 1000;
      const { face } = run;
      const key = faceKey(face);
      this.faces.set(key, face);
      if (Predicate.isTagged(face, "Standard"))
        return [
          `BT /${key} ${num(size)} Tf ${num(at)} ${num(yValue)} Td ${standardText(run.text)} Tj ET`,
        ];
      const { cidOf } = face.source.program;
      const codes = run.glyphs.map((glyph) => hex4(cidOf(glyph))).join("");
      const origin = face.slant
        ? `1 0 ${SLANT} 1 ${num(at)} ${num(yValue)} Tm`
        : `${num(at)} ${num(yValue)} Td`;
      const shown = `BT /${key} ${num(size)} Tf ${face.thicken ? "2 Tr " : ""}${origin} <${codes}> Tj ET`;
      const drawn = face.thicken
        ? `q ${num(size * THICKEN)} w ${Option.match(colour, { onNone: () => "", onSome: (character) => `${character} RG ` })}${shown} Q`
        : shown;
      return run.spelled
        ? [`/Span <</ActualText <feff${utf16Hex(run.text)}>>> BDC`, drawn, "EMC"]
        : [drawn];
    });
  }

  /** Write the fonts used, as a `/Font` resource dictionary. */
  write(pdf: PdfBuilder): PdfDict {
    const programs = new Map<Source, EmbeddedProgram>();
    const programOf = (source: Source): EmbeddedProgram => {
      const written = programs.get(source) ?? writeProgram(pdf, source);
      programs.set(source, written);
      return written;
    };
    const refs: Record<string, PdfRef> = {};
    for (const key of Array.sort(globalThis.Array.from(this.faces.keys()), Order.String)) {
      const face = this.faces.get(key);
      if (face === undefined) continue;
      refs[key] = Predicate.isTagged(face, "Standard")
        ? pdf.add(
            pdfDict({
              Type: pdfName("Font"),
              Subtype: pdfName("Type1"),
              BaseFont: pdfName(face.font),
              Encoding: pdfName("WinAnsiEncoding"),
            }),
          )
        : writeEmbedded(pdf, face, programOf(face.source));
    }
    return pdfDict(refs);
  }
}

/** What the fonts made from one file share. */
interface EmbeddedProgram {
  /** The font's name, with its subset tag. */
  readonly name: string;
  readonly file: PdfRef;
  readonly toUnicode: PdfRef;
  readonly widths: PdfRef;
}

const writeProgram = (pdf: PdfBuilder, { program, used }: Source): EmbeddedProgram => {
  const glyphs = Array.sort(globalThis.Array.from(used.keys()), Order.Number);
  const byCid = Array.sortWith(
    glyphs.map((glyph) => ({ glyph, cid: program.cidOf(glyph) })),
    ({ cid }) => cid,
    Order.Number,
  );
  const data = program.subset(new Set(glyphs));
  return {
    name: program.whole ? program.name : `${subsetTag(glyphs)}+${program.name}`,
    file: pdf.add(
      flateStream(
        data,
        program.outlines === "truetype"
          ? { Length1: data.length }
          : { Subtype: pdfName("CIDFontType0C") },
      ),
    ),
    toUnicode: pdf.add(
      flateStream(toUnicode(byCid.map(({ glyph, cid }) => [cid, used.get(glyph) ?? ""]))),
    ),
    widths: pdf.add(widthsArray(byCid.map(({ glyph, cid }) => [cid, program.advanceOf(glyph)]))),
  };
};

/** Write a Type 0 font over a supplied file, named and flagged with the style it stands for. */
const writeEmbedded = (pdf: PdfBuilder, face: EmbeddedFace, shared: EmbeddedProgram): PdfRef => {
  const { program } = face.source;
  const { bold, italic, mono } = face.style;
  const lacking = `${face.thicken ? "Bold" : ""}${face.slant ? "Italic" : ""}`;
  const name = pdfName(String.isEmpty(lacking) ? shared.name : `${shared.name},${lacking}`);
  const trueType = program.outlines === "truetype";
  const descriptor = pdf.add(
    pdfDict({
      Type: pdfName("FontDescriptor"),
      FontName: name,
      Flags:
        SYMBOLIC_FLAG |
        (bold ? BOLD_FLAG : 0) |
        (italic ? ITALIC_FLAG : 0) |
        (mono ? FIXED_PITCH_FLAG : 0),
      FontBBox: pdfArray([...program.bbox]),
      ItalicAngle: face.slant ? -12 : program.italicAngle,
      Ascent: program.ascent,
      Descent: program.descent,
      CapHeight: program.capHeight,
      // required, but no font file states it; viewers use it only to substitute the font
      StemV: bold ? 140 : 80,
      [trueType ? "FontFile2" : "FontFile3"]: shared.file,
    }),
  );
  const descendant = pdf.add(
    pdfDict({
      Type: pdfName("Font"),
      Subtype: pdfName(trueType ? "CIDFontType2" : "CIDFontType0"),
      BaseFont: name,
      CIDSystemInfo: pdfDict({
        Registry: pdfLatin1("Adobe"),
        Ordering: pdfLatin1("Identity"),
        Supplement: 0,
      }),
      FontDescriptor: descriptor,
      W: shared.widths,
      CIDToGIDMap: trueType ? pdfName("Identity") : undefined,
    }),
  );
  return pdf.add(
    pdfDict({
      Type: pdfName("Font"),
      Subtype: pdfName("Type0"),
      BaseFont: name,
      Encoding: pdfName("Identity-H"),
      DescendantFonts: pdfArray([descendant]),
      ToUnicode: shared.toUnicode,
    }),
  );
};
