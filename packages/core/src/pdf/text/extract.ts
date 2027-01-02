/**
 * Positioned text from page content streams (ISO 32000-2 §8.4, §9.3-9.4).
 *
 * A small interpreter runs a page's content stream - and the Form XObjects it
 * paints - tracking the graphics state (`q`/`Q`/`cm`) and text state (`BT`,
 * `Tf`, `Tm`, `Td`, `Tc`, `Tw`, `Tz`, `TL`, `Ts`, ...) and emits every shown
 * glyph with its Unicode text, its position in (rotation-corrected) page
 * space, its advance and its effective font size. `/ActualText` replacements
 * in marked content are honoured. Link annotations come back too, so the
 * layout step can attach URLs to the text under them, and so do the images
 * the page paints, so the reader can find scanned pages and OCR them.
 */

import * as Array from "effect/Array";
import * as Record from "effect/Record";
import * as Option from "effect/Option";
import * as HashMap from "effect/HashMap";
import * as Result from "effect/Result";
import * as Predicate from "effect/Predicate";
import type { PdfFile, PdfPage } from "../cos/file.ts";
import {
  type PdfDict,
  type PdfObject,
  type PdfStream,
  dictOf,
  isArray,
  isName,
  isStream,
  isString,
} from "../cos/objects.ts";
import { attemptRepairable, PdfFilterError } from "../cos/limits.ts";
import { type Operation, parseContentStream } from "../cos/parser.ts";
import { type Appearance, isAnnotationMcid, appearancesOf, withValues } from "./annotations.ts";
import { decodeTextString } from "./encodings.ts";
import { type PdfFont, sharedFont } from "./font.ts";
import { type IsHidden, readLayers } from "./layers.ts";
import { type Anchor, type LinkTarget, LinkTargets } from "./linkTargets.ts";
import { apply, IDENTITY, type Matrix, mul, pageMatrix } from "./matrix.ts";
import { type PageRule, RulePen, type TextLines } from "./rules.ts";

/** A shown glyph, positioned on the page (origin bottom-left, y up). */
export interface TextGlyph {
  /** Unicode text (possibly empty, or several characters). */
  readonly text: string;
  /** Baseline origin. */
  readonly x: number;
  readonly y: number;
  /** Advance of the glyph itself along its line (without character/word spacing). */
  readonly width: number;
  /** Effective font size on the page. */
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly monospace: boolean;
  /** Whether the text runs left to right along the page's x axis. */
  readonly upright: boolean;
  /** The direction the text runs in, in degrees anticlockwise from the page's x axis: 0 when upright. */
  readonly angle: number;
  /** Whether the text is written vertically (Chinese, Japanese), which runs at -90 on an upright page. */
  readonly vertical: boolean;
  /**
   * The marked-content id (`/MCID`) of the innermost sequence the glyph is
   * shown in, if any: what ties it to the structure tree of a tagged PDF. That
   * of the text of an annotation is below zero.
   */
  readonly mcid: Option.Option<number>;
  /** Whether the glyph is shown inside an `/Artifact` sequence (page furniture, not content). */
  readonly artifact: boolean;
  /** The targets of links that begin at the glyph, once they are found: few glyphs have any. */
  readonly anchors?: ReadonlyArray<Anchor>;
  /** The lines drawn under it and through it, once they are found. */
  readonly lines?: TextLines;
}

/** A link annotation: to an address, or to a place in the file or another one. */
export interface PageLink {
  /** `[x0, y0, x1, y1]` in the same space as the glyphs. */
  readonly rect: readonly [number, number, number, number];
  /** The address; for a link into this file `#` and the id of its target. */
  readonly url: string;
  /** Where in this file it leads. */
  readonly target: Option.Option<LinkTarget>;
}

/**
 * An image the page paints: an Image XObject drawn with `Do`, or an inline
 * image (`BI … ID … EI`, whose dictionary keeps its abbreviated keys).
 */
export interface PageImage {
  /**
   * The matrix taking the image's unit square to the page: `[0, 0]` is the
   * image's bottom-left corner and `[1, 1]` its top-right, in the same space
   * as the glyphs.
   */
  readonly matrix: readonly [number, number, number, number, number, number];
  /** The image's stream: its dictionary and its still-encoded data. */
  readonly stream: PdfStream;
  /** The marked content it is painted in, as a {@link TextGlyph}'s. */
  readonly mcid: Option.Option<number>;
  /** Whether it is painted inside an `/Artifact` sequence (page furniture, not content). */
  readonly artifact: boolean;
}

/** A page's positioned text, links and images. */
export interface PageText {
  readonly width: number;
  readonly height: number;
  readonly glyphs: ReadonlyArray<TextGlyph>;
  readonly links: ReadonlyArray<PageLink>;
  /** The images the page paints, in painting order. */
  readonly images: ReadonlyArray<PageImage>;
  /** The lines it draws from side to side, which may be under text or through it. */
  readonly rules: ReadonlyArray<PageRule>;
  /** How many glyphs the page shows that the file gives no way to know the text of. */
  readonly lostGlyphs: number;
  /** How many glyphs of the page are left out as they are on a hidden layer. */
  readonly hiddenGlyphs: number;
}

/** What is read besides the text that the content of a page shows. */
export interface ShownText {
  /** The text annotations show: text boxes, stamps and the values of form fields. */
  readonly annotations: boolean;
  /** The text on layers that are hidden when the file is opened. */
  readonly hiddenLayers: boolean;
}

const SHOWN: ShownText = { annotations: true, hiddenLayers: false };

/** Which marked content glyphs are shown in: the innermost MCID, and whether any enclosing sequence is an artifact or on a hidden layer. */
interface Marking {
  readonly mcid: Option.Option<number>;
  readonly artifact: boolean;
  readonly hidden: boolean;
}

const NOT_MARKED: Marking = { mcid: Option.none(), artifact: false, hidden: false };

/** The marking inside a sequence tagged `tag` (with `mcid`, if it has one) opened within `outer`. */
const enter = (
  outer: Marking,
  tag: PdfObject,
  mcid: Option.Option<number>,
  hidden: boolean,
): Marking => ({
  // what an annotation shows is its own, however it marks it
  mcid: Option.isSome(mcid) && !Option.exists(outer.mcid, isAnnotationMcid) ? mcid : outer.mcid,
  artifact: outer.artifact || isName(tag, "Artifact"),
  hidden: outer.hidden || hidden,
});

const toMatrix = (operands: ReadonlyArray<PdfObject>): Option.Option<Matrix> => {
  const [first, second, third, fourth, entry, field] = operands;
  return Predicate.isNumber(first) &&
    Predicate.isNumber(second) &&
    Predicate.isNumber(third) &&
    Predicate.isNumber(fourth) &&
    Predicate.isNumber(entry) &&
    Predicate.isNumber(field)
    ? Option.some([first, second, third, fourth, entry, field])
    : Option.none();
};

interface TextState {
  font: Option.Option<PdfFont>;
  size: number;
  charSpace: number;
  wordSpace: number;
  scale: number;
  leading: number;
  rise: number;
}

interface GState {
  ctm: Matrix;
  lineWidth: number;
  /** Whether what it paints can't be seen on the page, which is white: what is filled, and what is stroked. */
  isFillWhite: boolean;
  isStrokeWhite: boolean;
  text: TextState;
}

const MAX_FORM_DEPTH = 12;

/** Whether a colour is white, of those in the device's own colour spaces. */
const isWhite = (components: ReadonlyArray<PdfObject>): boolean => {
  const isInk = components.length === 4;
  return (
    Array.isReadonlyArrayNonEmpty(components) &&
    components.every((part) => Predicate.isNumber(part) && (isInk ? part < 0.01 : part > 0.99))
  );
};

/** Whether text running along `(across, up)` runs left to right along the page's x axis, or nearly. */
export const isUpright = (across: number, up: number): boolean =>
  Math.abs(up) <= Math.abs(across) * 0.05 + 1e-6 && across >= 0;

/** The direction of `(across, up)`, in degrees anticlockwise from the page's x axis. */
export const angleOf = (across: number, up: number): number =>
  (Math.atan2(up, across) * 180) / Math.PI;

/** Applies one content-stream operator; `n(i)` reads operand `i` as a number (0 if absent). */
type OperatorHandler = (operands: ReadonlyArray<PdfObject>, n: (i: number) => number) => void;

/** What repeating work has cost one read, against its file's `maxRepeatedWork`. */
class RepeatedWork {
  private spent = 0;
  private readonly painted = new Set<PdfStream>();
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  spend(cost: number): void {
    this.spent += cost;
    if (this.spent > this.limit) {
      throw new PdfFilterError({
        filter: "Content stream",
        reason: `its forms or marked text repeat more than the ${this.limit} operators and characters allowed`,
        code: Option.some("LimitExceeded"),
      });
    }
  }

  /** Count painting `form`; the first time is the file's own content, and free. */
  paint(form: PdfStream, cost: number): void {
    if (this.painted.has(form)) this.spend(cost);
    else this.painted.add(form);
  }
}

/** Extract the positioned text of one page. */
export const extractPageText = (file: PdfFile, page: PdfPage, shown: ShownText = SHOWN): PageText =>
  pageText(
    file,
    page,
    new RepeatedWork(file.limits.maxRepeatedWork),
    shown,
    shown.hiddenLayers ? () => false : readLayers(file),
    new LinkTargets(file),
  );

/** Extract the positioned text of every page, which share one `maxRepeatedWork`. */
export const extractText = (file: PdfFile, shown: ShownText = SHOWN): PageText[] => {
  const work = new RepeatedWork(file.limits.maxRepeatedWork);
  const isHidden: IsHidden = shown.hiddenLayers ? () => false : readLayers(file);
  const targets = new LinkTargets(file);
  return file.pages().map((page) => pageText(file, page, work, shown, isHidden, targets));
};

const pageText = (
  file: PdfFile,
  page: PdfPage,
  work: RepeatedWork,
  shown: ShownText,
  isHidden: IsHidden,
  targets: LinkTargets,
): PageText => {
  const { matrix: base, width, height } = pageMatrix(page);
  const glyphs: TextGlyph[] = [];
  const images: PageImage[] = [];
  const pen = new RulePen();
  /** Where in `glyphs` the ones whose text is lost are. */
  const lost: number[] = [];
  let hiddenGlyphs = 0;

  const fontFor = (resources: PdfDict, name: string): Option.Option<PdfFont> =>
    Option.map(
      Option.flatMapNullishOr(file.lookupDict(resources, "Font"), (fonts) =>
        fonts.entries.get(name),
      ),
      (ref) => sharedFont(file, ref),
    );

  /** A property list of the resources, as it is referred to. */
  const propertyOf = (resources: PdfDict, name: string): PdfObject =>
    Option.match(file.lookupDict(resources, "Properties"), {
      onNone: () => null,
      onSome: ({ entries }) => entries.get(name) ?? null,
    });

  /** Takes back the glyphs shown since `start`, which are on a hidden layer. */
  const hide = (start: number): void => {
    hiddenGlyphs += glyphs.splice(start).length;
    while ((lost.at(-1) ?? -1) >= start) lost.pop();
  };

  const run = (
    ops: ReadonlyArray<Operation>,
    resources: PdfDict,
    initial: Matrix,
    depth: number,
    forms: Set<PdfStream>,
    // the marked content a Form XObject is painted inside, which its glyphs belong to
    outer: Marking = NOT_MARKED,
  ): void => {
    let gs: GState = {
      ctm: initial,
      lineWidth: 1,
      isFillWhite: false,
      isStrokeWhite: false,
      text: {
        font: Option.none(),
        size: 0,
        charSpace: 0,
        wordSpace: 0,
        scale: 1,
        leading: 0,
        rise: 0,
      },
    };
    const stack: GState[] = [];
    let tm: Matrix = IDENTITY;
    let tlm: Matrix = IDENTITY;
    // /ActualText replacement: the glyphs shown inside the marked span
    const marked: Array<{ actual: Option.Option<string>; start: number; marking: Marking }> = [];
    /** The MCID and artifact flag of the content being shown now. */
    const marking = (): Marking => marked[marked.length - 1]?.marking ?? outer;

    const paintImage = (stream: PdfStream, { mcid, artifact }: Marking): void => {
      images.push({ matrix: gs.ctm, stream, mcid, artifact });
    };

    const show = (bytes: Uint8Array): void => {
      const ts = gs.text;
      if (Option.isNone(ts.font)) return;
      const font = ts.font.value;
      // This runs once per glyph, so the matrix products below are `mul` and
      // `apply` written out on scalars, without an array per step. Each term
      // is kept as `mul` and `apply` compute it, multiplications by zero
      // included (they are not no-ops for NaN and -0), so every result is
      // bit-for-bit theirs: trm = [s0 0 0 s3 0 rise] × (tm × ctm), the glyph
      // at trm × (0, 0) and its end at trm × (width, 0), then
      // tm = [1 0 0 1 tx 0] × tm.
      const [c0, c1, c2, c3, c4, c5] = gs.ctm;
      let [m0, m1, m2, m3, m4, m5] = tm;
      const s0 = ts.size * ts.scale;
      const s3 = ts.size;
      const rise = ts.rise;
      // the marked content cannot change within one text-showing operator
      const { mcid, artifact, hidden } = marking();
      const start = glyphs.length;
      /* oxlint-disable oxc/erasing-op -- `0 * x` is not 0 for NaN, ±Infinity or -0; the terms are kept so the results stay `mul`'s and `apply`'s exactly */
      for (const glyph of font.decode(bytes)) {
        const p0 = m0 * c0 + m1 * c2;
        const p1 = m0 * c1 + m1 * c3;
        const p2 = m2 * c0 + m3 * c2;
        const p3 = m2 * c1 + m3 * c3;
        const p4 = m4 * c0 + m5 * c2 + c4;
        const p5 = m4 * c1 + m5 * c3 + c5;
        const t0 = s0 * p0 + 0 * p2;
        const t1 = s0 * p1 + 0 * p3;
        const t2 = 0 * p0 + s3 * p2;
        const t3 = 0 * p1 + s3 * p3;
        const t4 = 0 * p0 + rise * p2 + p4;
        const t5 = 0 * p1 + rise * p3 + p5;
        const sum = t0 * 0 + t2 * 0 + t4;
        const yValue = t1 * 0 + t3 * 0 + t5;
        // vertical writing runs down the glyph, horizontal along it
        const d0 = font.vertical ? -t2 : t0;
        const d1 = font.vertical ? -t3 : t1;
        const ex = d0 * glyph.width + t2 * 0 + t4;
        const ey = d1 * glyph.width + t3 * 0 + t5;
        const upright = isUpright(d0, d1);
        if (glyph.lost) lost.push(glyphs.length);
        glyphs.push({
          text: glyph.text,
          x: sum,
          y: yValue,
          width: Math.hypot(ex - sum, ey - yValue),
          size: Math.hypot(t2, t3),
          bold: font.bold,
          italic: font.italic,
          monospace: font.monospace,
          upright,
          angle: upright ? 0 : angleOf(d0, d1),
          vertical: font.vertical,
          mcid,
          artifact,
        });
        const spacing = ts.charSpace + (glyph.wordSpace ? ts.wordSpace : 0);
        if (font.vertical) {
          const ty = spacing - glyph.width * ts.size;
          m4 = ty * m2 + m4;
          m5 = ty * m3 + m5;
          continue;
        }
        const tx = (glyph.width * ts.size + spacing) * ts.scale;
        // every right-hand side reads the old matrix, so `m4` / `m5` first
        m4 = tx * m0 + 0 * m2 + m4;
        m5 = tx * m1 + 0 * m3 + m5;
        const n0 = 1 * m0 + 0 * m2;
        const n1 = 1 * m1 + 0 * m3;
        m2 = 0 * m0 + 1 * m2;
        m3 = 0 * m1 + 1 * m3;
        m0 = n0;
        m1 = n1;
      }
      /* oxlint-enable oxc/erasing-op */
      tm = [m0, m1, m2, m3, m4, m5];
      if (hidden) hide(start);
    };

    /** Paints the path that is drawn, or only ends it. */
    const paint = (isFilled: boolean, isStroked: boolean) => (): void => {
      const isSeen = !marking().hidden;
      pen.paint(
        {
          isFilled: isSeen && isFilled && !gs.isFillWhite,
          isStroked: isSeen && isStroked && !gs.isStrokeWhite,
        },
        gs.lineWidth * Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2])),
      );
    };
    const fillWith: OperatorHandler = (operands) => {
      gs.isFillWhite = isWhite(operands);
    };
    const strokeWith: OperatorHandler = (operands) => {
      gs.isStrokeWhite = isWhite(operands);
    };

    const nextLine = (tx: number, ty: number): void => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
    };

    /** One handler per content-stream operator; unknown operators are ignored. */
    const operators = HashMap.fromIterable<string, OperatorHandler>(
      Record.toEntries({
        q: () => {
          stack.push({ ...gs, text: { ...gs.text } });
        },
        Q: () => {
          gs = stack.pop() ?? gs;
        },
        cm: (operands) => {
          const matrix = toMatrix(operands);
          if (Option.isSome(matrix)) gs = { ...gs, ctm: mul(matrix.value, gs.ctm) };
        },
        w: (_, callback) => {
          gs.lineWidth = callback(0);
        },
        m: (_, callback) => {
          pen.move([callback(0), callback(1)], gs.ctm);
        },
        l: (_, callback) => {
          pen.line([callback(0), callback(1)], gs.ctm);
        },
        c: () => {
          pen.curve();
        },
        v: () => {
          pen.curve();
        },
        y: () => {
          pen.curve();
        },
        re: (_, callback) => {
          pen.box([callback(0), callback(1)], callback(2), callback(3), gs.ctm);
        },
        S: paint(false, true),
        s: paint(false, true),
        f: paint(true, false),
        F: paint(true, false),
        "f*": paint(true, false),
        B: paint(true, true),
        "B*": paint(true, true),
        b: paint(true, true),
        "b*": paint(true, true),
        n: paint(false, false),
        g: fillWith,
        rg: fillWith,
        k: fillWith,
        sc: fillWith,
        scn: fillWith,
        cs: fillWith,
        G: strokeWith,
        RG: strokeWith,
        K: strokeWith,
        SC: strokeWith,
        SCN: strokeWith,
        CS: strokeWith,
        BT: () => {
          tm = IDENTITY;
          tlm = IDENTITY;
        },
        Tc: (operands, callback) => {
          gs.text.charSpace = callback(0);
        },
        Tw: (operands, callback) => {
          gs.text.wordSpace = callback(0);
        },
        Tz: (operands, callback) => {
          gs.text.scale = callback(0) / 100;
        },
        TL: (operands, callback) => {
          gs.text.leading = callback(0);
        },
        Ts: (operands, callback) => {
          gs.text.rise = callback(0);
        },
        Tf: (operands, callback) => {
          const name = operands[0];
          if (isName(name)) gs.text.font = fontFor(resources, name.name);
          gs.text.size = callback(1);
        },
        Td: (operands, callback) => {
          nextLine(callback(0), callback(1));
        },
        TD: (operands, callback) => {
          gs.text.leading = -callback(1);
          nextLine(callback(0), callback(1));
        },
        Tm: (operands) => {
          const matrix = toMatrix(operands);
          if (Option.isSome(matrix)) {
            tm = matrix.value;
            tlm = matrix.value;
          }
        },
        "T*": () => {
          nextLine(0, -gs.text.leading);
        },
        Tj: (operands) => {
          const operand = operands[0];
          if (isString(operand)) show(operand.bytes);
        },
        "'": (operands) => {
          nextLine(0, -gs.text.leading);
          const operand = operands[0];
          if (isString(operand)) show(operand.bytes);
        },
        '"': (operands, callback) => {
          gs.text.wordSpace = callback(0);
          gs.text.charSpace = callback(1);
          nextLine(0, -gs.text.leading);
          const operand = operands[2];
          if (isString(operand)) show(operand.bytes);
        },
        TJ: (operands) => {
          const operand = operands[0];
          if (!isArray(operand)) return;
          for (const item of operand.items) {
            if (isString(item)) show(item.bytes);
            else if (Predicate.isNumber(item)) {
              const shift = (-item / 1000) * gs.text.size;
              const vertical = Option.exists(gs.text.font, (font) => font.vertical);
              const by: Matrix = vertical
                ? [1, 0, 0, 1, 0, shift]
                : [1, 0, 0, 1, shift * gs.text.scale, 0];
              tm = mul(by, tm);
            }
          }
        },
        gs: (operands) => {
          const name = operands[0];
          if (!isName(name)) return;
          const font = file.lookupDict(resources, "ExtGState").pipe(
            Option.flatMap((states) => file.lookupDict(states, name.name)),
            Option.flatMap((state) => file.lookupArray(state, "Font")),
          );
          if (Option.isSome(font)) {
            const [ref, sizeRef] = font.value.items;
            const size = file.resolve(sizeRef);
            gs.text.font = Option.some(sharedFont(file, ref));
            if (Predicate.isNumber(size)) gs.text.size = size;
          }
        },
        Do: (operands) => {
          const name = operands[0];
          if (!isName(name) || depth >= MAX_FORM_DEPTH) return;
          const found = Option.filter(
            Option.map(file.lookupDict(resources, "XObject"), (pdfDict) =>
              file.lookup(pdfDict, name.name),
            ),
            isStream,
          );
          if (Option.isNone(found)) return;
          const xobj = found.value;
          const subtype = file.lookupName(xobj.dict, "Subtype");
          const own = marking();
          const hidden = own.hidden || isHidden(xobj.dict.entries.get("OC"));
          if (Option.contains(subtype, "Image") && !hidden) paintImage(xobj, own);
          if (!Option.contains(subtype, "Form") || forms.has(xobj)) return;
          const parsed = attemptRepairable(() => formContent(file, xobj));
          if (Result.isFailure(parsed)) return;
          const { operations, cost } = parsed.success;
          work.paint(xobj, cost);
          const matrix = formMatrix(file, xobj);
          forms.add(xobj);
          run(
            operations,
            Option.getOrElse(file.lookupDict(xobj.dict, "Resources"), () => resources),
            mul(matrix, gs.ctm),
            depth + 1,
            forms,
            { ...own, hidden },
          );
          forms.delete(xobj);
        },
        BI: (operands) => {
          const image = operands[0];
          const own = marking();
          if (isStream(image) && !own.hidden) paintImage(image, own);
        },
        BMC: (operands) => {
          marked.push({
            start: glyphs.length,
            actual: Option.none(),
            marking: enter(marking(), operands[0] ?? null, Option.none(), false),
          });
        },
        BDC: (operands) => {
          const [tag, named] = operands;
          const props = isName(named)
            ? Option.flatMap(file.lookupDict(resources, "Properties"), (pdfDict) =>
                file.lookupDict(pdfDict, named.name),
              )
            : dictOf(named);
          const actual = Option.map(props, (pdfDict) => file.lookup(pdfDict, "ActualText"));
          marked.push({
            start: glyphs.length,
            actual: Option.map(Option.filter(actual, isString), (pdfString) =>
              decodeTextString(pdfString.bytes),
            ),
            marking: enter(
              marking(),
              tag ?? null,
              Option.flatMap(props, (pdfDict) => file.lookupNumber(pdfDict, "MCID")),
              isName(tag, "OC") && isName(named) && isHidden(propertyOf(resources, named.name)),
            ),
          });
        },
        EMC: () => {
          const popResult = marked.pop();
          if (
            popResult === undefined ||
            Option.isNone(popResult.actual) ||
            popResult.start >= glyphs.length
          )
            return;
          // spans nest, so an outer one goes over the glyphs of every inner one again
          if (Array.isArrayNonEmpty(marked)) work.spend(glyphs.length - popResult.start);
          // the replacement text goes on the first glyph; the rest are silenced
          // (which then reaches as far as they do along its line, so no gap shows after it)
          const first = glyphs[popResult.start]!;
          let end = first.x + first.width;
          while ((lost.at(-1) ?? -1) >= popResult.start) lost.pop();
          for (let index = popResult.start + 1; index < glyphs.length; index++) {
            const glyph = glyphs[index]!;
            if (Math.abs(glyph.y - first.y) < first.size * 0.5)
              end = Math.max(end, glyph.x + glyph.width);
          }
          glyphs[popResult.start] = {
            ...first,
            text: popResult.actual.value,
            width: end - first.x,
          };
          for (let index = popResult.start + 1; index < glyphs.length; index++)
            glyphs[index] = { ...glyphs[index]!, text: "" };
        },
      }),
    );

    for (const { op, operands } of ops) {
      const callback = (index: number): number => {
        const operand = operands[index];
        return Predicate.isNumber(operand) ? operand : 0;
      };
      const handler = HashMap.get(operators, op);
      if (Option.isSome(handler)) handler.value(operands, callback);
    }
  };

  run(contentOf(file, page), page.resources, base, 0, new Set());
  /** What an annotation shows, taken from where `run` puts it, after the page's own. */
  const glyphsOf = ({ form, fit, mcid, isHidden: hidden }: Appearance): TextGlyph[] => {
    const parsed = attemptRepairable(() => formContent(file, form));
    if (Result.isFailure(parsed)) return [];
    const start = glyphs.length;
    work.paint(form, parsed.success.cost);
    run(
      parsed.success.operations,
      Option.getOrElse(file.lookupDict(form.dict, "Resources"), () => page.resources),
      mul(mul(formMatrix(file, form), fit), base),
      1,
      new Set([form]),
      { mcid: Option.some(mcid), artifact: false, hidden },
    );
    return glyphs.splice(start);
  };
  const appearances = shown.annotations ? appearancesOf(file, page, isHidden) : [];
  const values = appearances.filter(({ isField }) => isField).map(glyphsOf);
  const others = appearances.filter(({ isField }) => !isField).flatMap(glyphsOf);
  return {
    width,
    height,
    glyphs: [...withValues(glyphs, values), ...others],
    links: linksOf(file, page, base, targets),
    images,
    rules: pen.rules,
    lostGlyphs: lost.length,
    hiddenGlyphs,
  };
};

/** A Form XObject's own `/Matrix`. */
const formMatrix = (file: PdfFile, form: PdfStream): Matrix =>
  file.lookupArray(form.dict, "Matrix").pipe(
    Option.flatMap(({ items }) => toMatrix(items.map((item) => file.resolve(item)))),
    Option.getOrElse(() => IDENTITY),
  );

/** A form's operations, and what painting it once costs, in operators and characters. */
interface FormContent {
  readonly operations: ReadonlyArray<Operation>;
  readonly cost: number;
}

/** What setting up to paint a form costs, whatever is in it, as a number of operators. */
const PAINT_COST = 10;

const charactersIn = (operand: PdfObject): number =>
  isString(operand)
    ? operand.bytes.length
    : isArray(operand)
      ? operand.items.reduce<number>(
          (total, item) => total + (isString(item) ? item.bytes.length : 1),
          0,
        )
      : 0;

const contentCost = (operations: ReadonlyArray<Operation>): number =>
  operations.reduce(
    (total, { operands }) =>
      operands.reduce<number>((cost, operand) => cost + charactersIn(operand), total + 1),
    PAINT_COST,
  );

/** Form XObjects' operations: a form such as a page header is painted on every page. */
const formCache = new WeakMap<PdfStream, FormContent>();

/** A Form XObject's content, decoded and parsed once. */
const formContent = (file: PdfFile, form: PdfStream): FormContent => {
  const cached = formCache.get(form);
  if (cached !== undefined) return cached;
  const operations = parseContentStream(file.decode(form).data);
  const content = { operations, cost: contentCost(operations) };
  formCache.set(form, content);
  return content;
};

/** A page's content operations (its `/Contents` streams, concatenated). */
const contentOf = (file: PdfFile, page: PdfPage): Operation[] => {
  const contents = file.lookup(page.dict, "Contents");
  const streams = isArray(contents) ? contents.items.map((item) => file.resolve(item)) : [contents];
  const parts: Uint8Array[] = [];
  for (const stream of streams) {
    if (!isStream(stream)) continue;
    // skip an undecodable content stream
    attemptRepairable(() => {
      parts.push(file.decode(stream).data, Uint8Array.of(0x0a));
    });
  }
  let length = 0;
  for (const part of parts) length += part.length;
  const all = new Uint8Array(length);
  let pos = 0;
  for (const part of parts) {
    all.set(part, pos);
    pos += part.length;
  }
  return parseContentStream(all);
};

/** An annotation's `/Rect` on the page, its corners in order; none when it isn't four numbers. */
const rectOf = (file: PdfFile, annot: PdfDict, base: Matrix): Option.Option<PageLink["rect"]> =>
  Option.flatMap(file.lookupArray(annot, "Rect"), (pdfArray) => {
    const pdfObjects = pdfArray.items.map((item) => file.resolve(item));
    if (!pdfObjects.every((item) => Predicate.isNumber(item)) || pdfObjects.length < 4)
      return Option.none();
    // at least four numbers, checked above
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = pdfObjects;
    const [ax, ay] = apply(base, x0, y0);
    const [bx, by] = apply(base, x1, y1);
    return Option.some([
      Math.min(ax, bx),
      Math.min(ay, by),
      Math.max(ax, bx),
      Math.max(ay, by),
    ] as const);
  });

const linksOf = (file: PdfFile, page: PdfPage, base: Matrix, targets: LinkTargets): PageLink[] =>
  Option.match(file.lookupArray(page.dict, "Annots"), {
    onNone: () => [],
    onSome: (annots) =>
      annots.items.flatMap((item) =>
        Option.toArray(
          Option.flatMap(dictOf(file.resolve(item)), (annot) =>
            Option.zipWith(rectOf(file, annot, base), targets.linkOf(annot), (rect, link) => ({
              rect,
              ...link,
            })),
          ),
        ),
      ),
  });
