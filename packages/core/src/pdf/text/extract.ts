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

import * as Rec from "effect/Record";
import * as Option from "effect/Option";
import * as HashMap from "effect/HashMap";
import * as Result from "effect/Result";
import * as Match from "effect/Match";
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
import { attemptRepairable } from "../cos/limits.ts";
import { type Operation, parseContentStream } from "../cos/parser.ts";
import { decodeTextString } from "./encodings.ts";
import { type PdfFont, sharedFont } from "./font.ts";

/** A shown glyph, positioned on the page (origin bottom-left, y up). */
export interface TextGlyph {
  /** Unicode text (possibly empty, or several characters). */
  readonly text: string;
  /** Baseline origin. */
  readonly x: number;
  readonly y: number;
  /** Horizontal advance of the glyph itself (without character/word spacing). */
  readonly width: number;
  /** Effective font size on the page. */
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly monospace: boolean;
  /** Whether the text runs left to right along the page's x axis. */
  readonly upright: boolean;
  /**
   * The marked-content id (`/MCID`) of the innermost sequence the glyph is
   * shown in, if any: what ties it to the structure tree of a tagged PDF.
   */
  readonly mcid: Option.Option<number>;
  /** Whether the glyph is shown inside an `/Artifact` sequence (page furniture, not content). */
  readonly artifact: boolean;
}

/** A URI link annotation. */
export interface PageLink {
  /** `[x0, y0, x1, y1]` in the same space as the glyphs. */
  readonly rect: readonly [number, number, number, number];
  readonly url: string;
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
}

/** A page's positioned text, links and images. */
export interface PageText {
  readonly width: number;
  readonly height: number;
  readonly glyphs: ReadonlyArray<TextGlyph>;
  readonly links: ReadonlyArray<PageLink>;
  /** The images the page paints, in painting order. */
  readonly images: ReadonlyArray<PageImage>;
}

type Matrix = readonly [number, number, number, number, number, number];

/** Which marked content glyphs are shown in: the innermost MCID, and whether any enclosing sequence is an artifact. */
interface Marking {
  readonly mcid: Option.Option<number>;
  readonly artifact: boolean;
}

const NOT_MARKED: Marking = { mcid: Option.none(), artifact: false };

/** The marking inside a sequence tagged `tag` (with `mcid`, if it has one) opened within `outer`. */
const enter = (outer: Marking, tag: PdfObject, mcid: Option.Option<number>): Marking => ({
  mcid: Option.isSome(mcid) ? mcid : outer.mcid,
  artifact: outer.artifact || isName(tag, "Artifact"),
});

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m1 × m2`: apply m1, then m2. */
const mul = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[1] * m2[2],
  m1[0] * m2[1] + m1[1] * m2[3],
  m1[2] * m2[0] + m1[3] * m2[2],
  m1[2] * m2[1] + m1[3] * m2[3],
  m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
  m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
];

const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

const toMatrix = (operands: ReadonlyArray<PdfObject>): Option.Option<Matrix> => {
  const [a, b, c, d, e, f] = operands;
  return Predicate.isNumber(a) &&
    Predicate.isNumber(b) &&
    Predicate.isNumber(c) &&
    Predicate.isNumber(d) &&
    Predicate.isNumber(e) &&
    Predicate.isNumber(f)
    ? Option.some([a, b, c, d, e, f])
    : Option.none();
};

/** The matrix taking user space to an upright page with its origin at the bottom-left. */
const pageMatrix = (page: PdfPage): { matrix: Matrix; width: number; height: number } => {
  const [x0, y0, x1, y1] = page.mediaBox;
  const w = x1 - x0;
  const h = y1 - y0;
  const origin: Matrix = [1, 0, 0, 1, -x0, -y0];
  return Match.value(page.rotate).pipe(
    Match.when(90, () => {
      return { matrix: mul(origin, [0, -1, 1, 0, 0, w]), width: h, height: w };
    }),
    Match.when(180, () => {
      return { matrix: mul(origin, [-1, 0, 0, -1, w, h]), width: w, height: h };
    }),
    Match.when(270, () => {
      return { matrix: mul(origin, [0, 1, -1, 0, h, 0]), width: h, height: w };
    }),
    Match.orElse(() => {
      return { matrix: origin, width: w, height: h };
    }),
  );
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
  text: TextState;
}

const MAX_FORM_DEPTH = 12;

/** Applies one content-stream operator; `n(i)` reads operand `i` as a number (0 if absent). */
type OperatorHandler = (operands: ReadonlyArray<PdfObject>, n: (i: number) => number) => void;

/** Extract the positioned text of one page. */
export const extractPageText = (file: PdfFile, page: PdfPage): PageText => {
  const { matrix: base, width, height } = pageMatrix(page);
  const glyphs: TextGlyph[] = [];
  const images: PageImage[] = [];

  const fontFor = (resources: PdfDict, name: string): Option.Option<PdfFont> =>
    Option.map(
      Option.flatMapNullishOr(file.lookupDict(resources, "Font"), (fonts) =>
        fonts.entries.get(name),
      ),
      (ref) => sharedFont(file, ref),
    );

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
      const mark = marking();
      /* oxlint-disable oxc/erasing-op -- `0 * x` is not 0 for NaN, ±Infinity or -0; the terms are kept so the results stay `mul`'s and `apply`'s exactly */
      for (const g of font.decode(bytes)) {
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
        const x = t0 * 0 + t2 * 0 + t4;
        const y = t1 * 0 + t3 * 0 + t5;
        const ex = t0 * g.width + t2 * 0 + t4;
        const ey = t1 * g.width + t3 * 0 + t5;
        glyphs.push({
          text: g.text,
          x,
          y,
          width: Math.hypot(ex - x, ey - y),
          size: Math.hypot(t2, t3),
          bold: font.bold,
          italic: font.italic,
          monospace: font.monospace,
          upright: Math.abs(ey - y) <= Math.abs(ex - x) * 0.05 + 1e-6 && ex >= x,
          ...mark,
        });
        const tx = (g.width * ts.size + ts.charSpace + (g.wordSpace ? ts.wordSpace : 0)) * ts.scale;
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
    };

    const nextLine = (tx: number, ty: number): void => {
      tlm = mul([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
    };

    /** One handler per content-stream operator; unknown operators are ignored. */
    const operators = HashMap.fromIterable<string, OperatorHandler>(
      Rec.toEntries({
        q: () => {
          stack.push({ ctm: gs.ctm, text: { ...gs.text } });
        },
        Q: () => {
          gs = stack.pop() ?? gs;
        },
        cm: (operands) => {
          const m = toMatrix(operands);
          if (Option.isSome(m)) gs = { ...gs, ctm: mul(m.value, gs.ctm) };
        },
        BT: () => {
          tm = IDENTITY;
          tlm = IDENTITY;
        },
        Tc: (operands, n) => {
          gs.text.charSpace = n(0);
        },
        Tw: (operands, n) => {
          gs.text.wordSpace = n(0);
        },
        Tz: (operands, n) => {
          gs.text.scale = n(0) / 100;
        },
        TL: (operands, n) => {
          gs.text.leading = n(0);
        },
        Ts: (operands, n) => {
          gs.text.rise = n(0);
        },
        Tf: (operands, n) => {
          const name = operands[0];
          if (isName(name)) gs.text.font = fontFor(resources, name.name);
          gs.text.size = n(1);
        },
        Td: (operands, n) => {
          nextLine(n(0), n(1));
        },
        TD: (operands, n) => {
          gs.text.leading = -n(1);
          nextLine(n(0), n(1));
        },
        Tm: (operands) => {
          const m = toMatrix(operands);
          if (Option.isSome(m)) {
            tm = m.value;
            tlm = m.value;
          }
        },
        "T*": () => {
          nextLine(0, -gs.text.leading);
        },
        Tj: (operands) => {
          const s = operands[0];
          if (isString(s)) show(s.bytes);
        },
        "'": (operands) => {
          nextLine(0, -gs.text.leading);
          const s = operands[0];
          if (isString(s)) show(s.bytes);
        },
        '"': (operands, n) => {
          gs.text.wordSpace = n(0);
          gs.text.charSpace = n(1);
          nextLine(0, -gs.text.leading);
          const s = operands[2];
          if (isString(s)) show(s.bytes);
        },
        TJ: (operands) => {
          const a = operands[0];
          if (!isArray(a)) return;
          for (const item of a.items) {
            if (isString(item)) show(item.bytes);
            else if (Predicate.isNumber(item)) {
              const tx = (-item / 1000) * gs.text.size * gs.text.scale;
              tm = mul([1, 0, 0, 1, tx, 0], tm);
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
            Option.map(file.lookupDict(resources, "XObject"), (d) => file.lookup(d, name.name)),
            isStream,
          );
          if (Option.isNone(found)) return;
          const xobj = found.value;
          const subtype = file.lookupName(xobj.dict, "Subtype");
          if (Option.contains(subtype, "Image")) images.push({ matrix: gs.ctm, stream: xobj });
          if (!Option.contains(subtype, "Form") || forms.has(xobj)) return;
          const parsed = attemptRepairable(() => formContent(file, xobj));
          if (Result.isFailure(parsed)) return;
          const contents = parsed.success;
          const m = file.lookupArray(xobj.dict, "Matrix").pipe(
            Option.flatMap((a) => toMatrix(a.items.map((x) => file.resolve(x)))),
            Option.getOrElse(() => IDENTITY),
          );
          forms.add(xobj);
          run(
            contents,
            Option.getOrElse(file.lookupDict(xobj.dict, "Resources"), () => resources),
            mul(m, gs.ctm),
            depth + 1,
            forms,
            marking(),
          );
          forms.delete(xobj);
        },
        BI: (operands) => {
          const image = operands[0];
          if (isStream(image)) images.push({ matrix: gs.ctm, stream: image });
        },
        BMC: (operands) => {
          marked.push({
            start: glyphs.length,
            actual: Option.none(),
            marking: enter(marking(), operands[0] ?? null, Option.none()),
          });
        },
        BDC: (operands) => {
          const [tag, named] = operands;
          const props = isName(named)
            ? Option.flatMap(file.lookupDict(resources, "Properties"), (d) =>
                file.lookupDict(d, named.name),
              )
            : dictOf(named);
          const actual = Option.map(props, (d) => file.lookup(d, "ActualText"));
          marked.push({
            start: glyphs.length,
            actual: Option.map(Option.filter(actual, isString), (s) => decodeTextString(s.bytes)),
            marking: enter(
              marking(),
              tag ?? null,
              Option.flatMap(props, (d) => file.lookupNumber(d, "MCID")),
            ),
          });
        },
        EMC: () => {
          const m = marked.pop();
          if (m === undefined || Option.isNone(m.actual) || m.start >= glyphs.length) return;
          // the replacement text goes on the first glyph; the rest are silenced
          // (which then reaches as far as they do along its line, so no gap shows after it)
          const first = glyphs[m.start]!;
          let end = first.x + first.width;
          for (let i = m.start + 1; i < glyphs.length; i++) {
            const g = glyphs[i]!;
            if (Math.abs(g.y - first.y) < first.size * 0.5) end = Math.max(end, g.x + g.width);
          }
          glyphs[m.start] = { ...first, text: m.actual.value, width: end - first.x };
          for (let i = m.start + 1; i < glyphs.length; i++) glyphs[i] = { ...glyphs[i]!, text: "" };
        },
      }),
    );

    for (const { op, operands } of ops) {
      const n = (i: number): number => {
        const v = operands[i];
        return Predicate.isNumber(v) ? v : 0;
      };
      const handler = HashMap.get(operators, op);
      if (Option.isSome(handler)) handler.value(operands, n);
    }
  };

  run(contentOf(file, page), page.resources, base, 0, new Set());
  return { width, height, glyphs, links: linksOf(file, page, base), images };
};

/** Form XObjects' operations: a form such as a page header is painted on every page. */
const formCache = new WeakMap<PdfStream, ReadonlyArray<Operation>>();

/** A Form XObject's content operations, decoded and parsed once. */
const formContent = (file: PdfFile, form: PdfStream): ReadonlyArray<Operation> => {
  const operations = formCache.get(form) ?? parseContentStream(file.decode(form).data);
  formCache.set(form, operations);
  return operations;
};

/** A page's content operations (its `/Contents` streams, concatenated). */
const contentOf = (file: PdfFile, page: PdfPage): Operation[] => {
  const contents = file.lookup(page.dict, "Contents");
  const streams = isArray(contents) ? contents.items.map((c) => file.resolve(c)) : [contents];
  const parts: Uint8Array[] = [];
  for (const s of streams) {
    if (!isStream(s)) continue;
    // skip an undecodable content stream
    attemptRepairable(() => {
      parts.push(file.decode(s).data, Uint8Array.of(0x0a));
    });
  }
  let length = 0;
  for (const p of parts) length += p.length;
  const all = new Uint8Array(length);
  let pos = 0;
  for (const p of parts) {
    all.set(p, pos);
    pos += p.length;
  }
  return parseContentStream(all);
};

/** An annotation's `/Rect` on the page, its corners in order; none when it isn't four numbers. */
const rectOf = (file: PdfFile, annot: PdfDict, base: Matrix): Option.Option<PageLink["rect"]> =>
  Option.flatMap(file.lookupArray(annot, "Rect"), (a) => {
    const r = a.items.map((x) => file.resolve(x));
    if (!r.every((x) => Predicate.isNumber(x)) || r.length < 4) return Option.none();
    // at least four numbers, checked above
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = r;
    const [ax, ay] = apply(base, x0, y0);
    const [bx, by] = apply(base, x1, y1);
    return Option.some([
      Math.min(ax, bx),
      Math.min(ay, by),
      Math.max(ax, bx),
      Math.max(ay, by),
    ] as const);
  });

/** The address a link annotation opens; none for any other annotation or action. */
const urlOf = (file: PdfFile, annot: PdfDict): Option.Option<string> => {
  if (!Option.contains(file.lookupName(annot, "Subtype"), "Link")) return Option.none();
  return file.lookupDict(annot, "A").pipe(
    Option.filter((action) => Option.contains(file.lookupName(action, "S"), "URI")),
    Option.map((action) => file.lookup(action, "URI")),
    Option.filter(isString),
    Option.map((uri) => decodeTextString(uri.bytes)),
  );
};

const linksOf = (file: PdfFile, page: PdfPage, base: Matrix): PageLink[] =>
  Option.match(file.lookupArray(page.dict, "Annots"), {
    onNone: () => [],
    onSome: (annots) =>
      annots.items.flatMap((a) =>
        Option.toArray(
          Option.flatMap(dictOf(file.resolve(a)), (annot) =>
            Option.all({ rect: rectOf(file, annot, base), url: urlOf(file, annot) }),
          ),
        ),
      ),
  });
