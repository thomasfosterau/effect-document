/** Mathematics as TeX, for the `amsmath` and `amssymb` packages. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  MAX_MATH_DEPTH,
  type MathFence,
  type MathGrid,
  type MathNode,
  type MathRow,
  type MathScripts,
  type MathStyle,
  type MathSymbol,
} from "./ast.ts";
import {
  FUNCTIONS,
  INTEGRALS,
  LARGE,
  markOf,
  spaceCommand,
  stacksItself,
  texOf,
} from "./symbols.ts";

const STYLES: Record<Exclude<MathStyle, "normal">, string> = {
  upright: "\\mathrm",
  bold: "\\mathbf",
  boldItalic: "\\boldsymbol",
  script: "\\mathcal",
  fraktur: "\\mathfrak",
  double: "\\mathbb",
  sans: "\\mathsf",
  mono: "\\mathtt",
};

/** Environments of a matrix in brackets, by the two together. */
const BRACKETED = HashMap.make(
  ["()", "pmatrix"],
  ["[]", "bmatrix"],
  ["{}", "Bmatrix"],
  ["||", "vmatrix"],
  ["‖‖", "Vmatrix"],
  ["{", "cases"],
);

/** Pieces of TeX one after the other, with a space where a command's name would run on. */
const join = (pieces: ReadonlyArray<string>): string => {
  let out = "";
  let isName = false;
  for (const piece of pieces) {
    if (piece === "") continue;
    out += isName && /^[a-zA-Z]/.test(piece) ? ` ${piece}` : piece;
    isName = /(?:^|[^\\])(?:\\\\)*\\[a-zA-Z]+$/.test(piece);
  }
  return out;
};

const escapeWords = (text: string): string =>
  text.replaceAll(/[\\{}$%&#_^~]/g, (char) =>
    char === "\\"
      ? "\\textbackslash{}"
      : char === "^" || char === "~"
        ? `\\${char}{}`
        : `\\${char}`,
  );

const SLASH = "\u0338";

/** A sign, which may be another with a stroke through it. */
const signTex = (text: string): string => {
  const sign = texOf(text);
  const parts = sign.normalize("NFD");
  return parts.endsWith(SLASH) ? join(["\\not", signTex(parts.slice(0, -SLASH.length))]) : sign;
};

const symbolsTex = (run: Array.NonEmptyReadonlyArray<MathSymbol>): string => {
  const { style } = run[0];
  const text = join(run.map((symbol) => signTex(symbol.text)));
  return style === "normal" ? text : `${STYLES[style]}{${text}}`;
};

const isPrime = (node: MathNode): boolean =>
  Predicate.isTagged(node, "Symbol") && node.text === "′";

/** A row after `_` or `^`: a letter or digit alone needs no braces. */
const scriptTex = (row: MathRow, depth: number): string => {
  const text = rowTex(row, depth);
  return /^[a-zA-Z0-9]$/.test(text) ? text : `{${text}}`;
};

const scriptsTex = ({ sub, sup, ...node }: MathScripts, depth: number): string => {
  const [primes, rest] = Array.span(
    Option.getOrElse(sup, (): MathRow => []),
    isPrime,
  );
  const below = Option.match(sub, {
    onNone: () => "",
    onSome: (row) => `_${scriptTex(row, depth)}`,
  });
  const above = Array.isReadonlyArrayNonEmpty(rest) ? `^${scriptTex(rest, depth)}` : "";
  // TeX takes `^` after a prime only right behind it
  const scripts = Array.isReadonlyArrayNonEmpty(primes)
    ? "'".repeat(primes.length) + above + below
    : below + above;
  const base = rowTex(node.base, depth);
  const [only, ...more] = node.base;
  const isOne =
    only !== undefined &&
    Array.isReadonlyArrayEmpty(more) &&
    !Predicate.isTagged(only, "Scripts") &&
    !(Predicate.isTagged(only, "Symbol") && !/^(?:\d+(?:\.\d+)?|.)$/u.test(only.text));
  if (!node.isStacked || stacksItself(node.base)) return (isOne ? base : `{${base}}`) + scripts;
  if (isOne && Predicate.isTagged(only, "Operator"))
    return `\\operatorname*{${nameTex(only.name)}}${scripts}`;
  if (isOne && Predicate.isTagged(only, "Symbol") && HashSet.has(INTEGRALS, only.text))
    return `${base}\\limits${scripts}`;
  const over = Option.match(sup, {
    onNone: () => base,
    onSome: (row) => `\\overset{${rowTex(row, depth)}}{${base}}`,
  });
  return Option.match(sub, {
    onNone: () => over,
    onSome: (row) => `\\underset{${rowTex(row, depth)}}{${over}}`,
  });
};

/** What is higher than a line, so that the brackets around it grow. */
const isTall = (node: MathNode): boolean =>
  Match.value(node).pipe(
    Match.tags({
      Fraction: ({ line }) => line !== "slanted",
      Grid: () => true,
      Scripts: ({ base, isStacked }) => isStacked || base.some(isTall),
      Symbol: ({ text }) => HashSet.has(LARGE, text),
      Root: ({ body }) => body.some(isTall),
      Accent: ({ body }) => body.some(isTall),
      Fence: ({ parts }) => parts.some((part) => part.some(isTall)),
    }),
    Match.orElse(() => false),
  );

const delimiter = (text: string): string => (text === "" ? "." : texOf(text));

const gridTex = ({ rows }: MathGrid, environment: string, depth: number): string =>
  `\\begin{${environment}}${rows
    .map((cells) => cells.map((cell) => rowTex(cell, depth)))
    // without the cells at the end that only fill a row
    .map((cells) => cells.slice(0, cells.findLastIndex((cell) => cell !== "") + 1).join(" & "))
    // a bracket here would be an option of the environment, or of the end of the row before
    .map((row) => (row.startsWith("[") ? `{}${row}` : row))
    .join(" \\\\ ")}\\end{${environment}}`;

/** What TeX has a form of its own for, of what is in brackets: a matrix, cases, or a binomial. */
const ownFence = ({ open, close, parts }: MathFence, depth: number): Option.Option<string> => {
  const [only, ...more] = parts;
  const [inside, ...others] = only ?? [];
  if (Array.isReadonlyArrayNonEmpty(more) || Array.isReadonlyArrayNonEmpty(others))
    return Option.none();
  if (Predicate.isTagged(inside, "Grid") && inside.kind === "matrix")
    return Option.map(HashMap.get(BRACKETED, open + close), (environment) =>
      gridTex(inside, environment, depth),
    );
  return Predicate.isTagged(inside, "Fraction") && inside.line === "none" && open + close === "()"
    ? Option.some(`\\binom{${rowTex(inside.top, depth)}}{${rowTex(inside.bottom, depth)}}`)
    : Option.none();
};

const grownFence = ({ open, close, separator, parts }: MathFence, depth: number): string => {
  const isHigh = open === "" || close === "" || parts.some((part) => part.some(isTall));
  const body = Array.intersperse(
    parts.map((part) => rowTex(part, depth)),
    isHigh && separator === "|" ? "\\middle|" : texOf(separator),
  );
  return isHigh
    ? join([`\\left${delimiter(open)}`, ...body, `\\right${delimiter(close)}`])
    : join([texOf(open), ...body, texOf(close)]);
};

const fenceTex = (node: MathFence, depth: number): string =>
  Option.getOrElse(ownFence(node, depth), () => grownFence(node, depth));

const nameTex = (name: string): string => escapeWords(name).replaceAll(" ", "\\,");

const operatorTex = (name: string): string =>
  HashSet.has(FUNCTIONS, name) ? `\\${name}` : `\\operatorname{${nameTex(name)}}`;

const nodeTex = (node: MathNode, depth: number): string =>
  Match.valueTags(node, {
    Symbol: (symbol) => symbolsTex([symbol]),
    Words: ({ text }) => `\\text{${escapeWords(text)}}`,
    Operator: ({ name }) => operatorTex(name),
    Space: ({ text }) => Option.getOrElse(spaceCommand(text), () => "\\ "),
    Fraction: ({ top, bottom, line }) => {
      const [above, below] = [rowTex(top, depth), rowTex(bottom, depth)];
      if (line === "none") return `\\genfrac{}{}{0pt}{}{${above}}{${below}}`;
      return line === "bar" ? `\\frac{${above}}{${below}}` : `\\sfrac{${above}}{${below}}`;
    },
    Scripts: (scripts) => scriptsTex(scripts, depth),
    Root: ({ degree, body }) =>
      `\\sqrt${Option.match(degree, {
        onNone: () => "",
        onSome: (row) => {
          const text = rowTex(row, depth);
          return text.includes("]") ? `[{${text}}]` : `[${text}]`;
        },
      })}{${rowTex(body, depth)}}`,
    Fence: (fence) => fenceTex(fence, depth),
    Grid: (grid) => gridTex(grid, grid.kind, depth),
    Accent: ({ mark, body }) => {
      const isWide = body.length > 1 || body.some((part) => !Predicate.isTagged(part, "Symbol"));
      const command = Option.match(markOf(mark), {
        onNone: () => mark,
        onSome: ({ name, wide }) => (isWide ? wide : name),
      });
      return `\\${command}{${rowTex(body, depth)}}`;
    },
    Unknown: ({ source }) => source,
  });

const rowTex = (row: MathRow, depth: number): string => {
  if (depth > MAX_MATH_DEPTH) return "";
  const pieces: Array<string> = [];
  let run: Array<MathSymbol> = [];
  const endRun = (): void => {
    if (Array.isArrayNonEmpty(run)) pieces.push(symbolsTex(run));
    run = [];
  };
  for (const node of row) {
    if (!Predicate.isTagged(node, "Symbol")) {
      endRun();
      pieces.push(nodeTex(node, depth + 1));
      continue;
    }
    if (run[0] !== undefined && run[0].style !== node.style) endRun();
    run.push(node);
  }
  endRun();
  return join(pieces);
};

/** Mathematics as TeX. */
export const writeTex = (row: MathRow): string => rowTex(row, 0);
