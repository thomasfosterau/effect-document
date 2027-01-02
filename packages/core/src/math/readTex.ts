/**
 * TeX mathematics: the commands and environments of LaTeX, `amsmath` and
 * `amssymb` that lay an equation out. Every text parses, as TeX in documents is
 * often for a program that knows more, or less: what is not known is kept as
 * it is written.
 */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  isLetter,
  MAX_MATH_DEPTH,
  type MathFraction,
  type MathGrid,
  type MathNode,
  type MathRow,
  type MathStyle,
  symbol,
} from "./ast.ts";
import { characterOf, FUNCTIONS, MARK_COMMANDS, SPACE_COMMANDS, stacksItself } from "./symbols.ts";

const STYLES = HashMap.fromIterable<string, MathStyle>([
  ["mathrm", "upright"],
  ["mathbf", "bold"],
  ["boldsymbol", "boldItalic"],
  ["bm", "boldItalic"],
  ["mathcal", "script"],
  ["mathscr", "script"],
  ["mathfrak", "fraktur"],
  ["mathbb", "double"],
  ["mathsf", "sans"],
  ["mathtt", "mono"],
  ["mathit", "normal"],
  ["mathnormal", "normal"],
]);

const WORDS = HashSet.make(
  "text",
  "textrm",
  "textnormal",
  "textup",
  "textit",
  "textbf",
  "mbox",
  "hbox",
);

const FRACTIONS = HashMap.fromIterable<string, "bar" | "slanted">([
  ["frac", "bar"],
  ["dfrac", "bar"],
  ["tfrac", "bar"],
  ["cfrac", "bar"],
  ["sfrac", "slanted"],
  ["nicefrac", "slanted"],
]);

/** Commands that change nothing of what an equation is: how large it is set, and what its number is. */
const IGNORED = HashSet.make(
  "displaystyle",
  "textstyle",
  "scriptstyle",
  "scriptscriptstyle",
  "nonumber",
  "notag",
  "limits",
  "nolimits",
  "allowbreak",
  "strut",
  "mathstrut",
  "null",
  "relax",
  "hline",
  "!",
);

/** Commands whose argument is set as it is. */
const TRANSPARENT = HashSet.make(
  "mathop",
  "mathrel",
  "mathbin",
  "mathord",
  "mathopen",
  "mathclose",
  "mathinner",
  "ensuremath",
);

const BIG = /^[bB]igg?[lrm]?$/;

/** The brackets that an environment puts around its cells. */
const ENVIRONMENTS = HashMap.fromIterable<string, readonly [open: string, close: string]>([
  ["pmatrix", ["(", ")"]],
  ["bmatrix", ["[", "]"]],
  ["Bmatrix", ["{", "}"]],
  ["vmatrix", ["|", "|"]],
  ["Vmatrix", ["‖", "‖"]],
  ["cases", ["{", ""]],
  ["dcases", ["{", ""]],
  ["rcases", ["", "}"]],
]);

const ALIGNED =
  /^(?:equation|displaymath|math|aligned|alignedat|align|alignat|split|gather|gathered|eqnarray|multline)$/;

/** Characters that are other brackets, or none, after `\left` and its kind. */
const DELIMITERS = HashMap.make([".", ""], ["<", "⟨"], [">", "⟩"]);

/** Environments of cells without brackets. */
const MATRICES = HashSet.make("matrix", "smallmatrix", "array", "darray", "subarray");

/** What text in braces says, where no command or mathematics is in it. */
const plainWords = (source: string): Option.Option<string> => {
  const text = source
    .replaceAll(/\\textbackslash(?:\{\}|\s)?/g, "\\\\")
    .replaceAll(/\\([\^~])\{\}/g, "\\$1");
  return /(?:^|[^\\])(?:\\\\)*(?:\$|\\[a-zA-Z])/.test(text)
    ? Option.none()
    : Option.some(
        text.replaceAll(/\\([\s\S])|[{}]|~/g, (whole, sign = "") =>
          whole === "~" ? "\u00a0" : sign,
        ),
      );
};

/** Letters in a style, in a row and as the bases of its scripts. */
const styled = (row: MathRow, style: MathStyle): MathRow =>
  row.map((node) => {
    if (Predicate.isTagged(node, "Scripts")) return { ...node, base: styled(node.base, style) };
    if (!Predicate.isTagged(node, "Symbol")) return node;
    // digits are upright as they are
    const isStyled = isLetter(node.text) || (style !== "upright" && /^\d/.test(node.text));
    return isStyled ? { ...node, style } : node;
  });

const space = (text: string): MathNode => ({ _tag: "Space", text });

const operator = (name: string): MathNode => ({ _tag: "Operator", name });

const fence = (open: string, body: MathRow, close: string): MathNode => ({
  _tag: "Fence",
  open,
  close,
  separator: "|",
  parts: [body],
});

/** What ends a row, beside the end of the source. */
interface Ends {
  /** A closing brace. */
  readonly brace: boolean;
  /** `\right` and `\middle`. */
  readonly fence: boolean;
  /** The ends of cells, rows and environments. */
  readonly cell: boolean;
  /** A closing square bracket. */
  readonly bracket: boolean;
}

const NO_ENDS: Ends = { brace: false, fence: false, cell: false, bracket: false };

/** `\not`, whose stroke goes through the sign that comes next. */
const STROKE: MathNode = { _tag: "Unknown", source: "\\not" };

/** `node` with a stroke through its first sign, where that is what it begins with. */
const struck = (node: MathNode): Option.Option<MathNode> => {
  if (Predicate.isTagged(node, "Symbol"))
    return Option.some({ ...node, text: `${node.text}\u0338`.normalize("NFC") });
  if (!Predicate.isTagged(node, "Scripts")) return Option.none();
  const [first, ...rest] = node.base;
  return first === undefined
    ? Option.none()
    : Option.map(struck(first), (start) => ({ ...node, base: [start, ...rest] }));
};

/** Things one after the other, a stroke through what it is before. */
const withStrokes = (row: MathRow): MathRow =>
  row.includes(STROKE)
    ? row
        .reduceRight<Array<MathNode>>((after, node) => {
          const next = after.at(-1);
          const sign =
            node === STROKE && next !== undefined ? struck(next) : Option.none<MathNode>();
          if (Option.isSome(sign)) after[after.length - 1] = sign.value;
          else after.push(node);
          return after;
        }, [])
        .toReversed()
    : row;

class TexParser {
  private at = 0;
  /** How many braces of the last argument that was taken as it is have no end. */
  private unclosed = 0;
  private depth = 0;
  private ends = NO_ENDS;
  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  /** What `pattern`, which is sticky, matches here, after which reading goes on. */
  private take(pattern: RegExp): Option.Option<string> {
    pattern.lastIndex = this.at;
    const found = pattern.exec(this.source);
    if (found === null) return Option.none();
    this.at = pattern.lastIndex;
    return Option.some(found[1] ?? found[0]);
  }

  private takes(pattern: RegExp): boolean {
    return Option.isSome(this.take(pattern));
  }

  private character(): string {
    return Option.getOrElse(this.take(/[\s\S]/uy), () => "");
  }

  private skipBlank(): void {
    this.take(/(?:\s|%[^\n]*)+/y);
  }

  private isAt(pattern: RegExp): boolean {
    pattern.lastIndex = this.at;
    return pattern.test(this.source);
  }

  private isAtEnd(): boolean {
    const { brace, fence: isFence, cell, bracket } = this.ends;
    return (
      this.at >= this.source.length ||
      (brace && this.isAt(/\}/y)) ||
      (bracket && this.isAt(/\]/y)) ||
      (isFence && this.isAt(/\\(?:right|middle)(?![a-zA-Z])/y)) ||
      (cell && this.isAt(/&|\\\\|\\(?:cr|end)(?![a-zA-Z])/y))
    );
  }

  private until<A>(ends: Partial<Ends>, read: () => A): A {
    const before = this.ends;
    this.ends = { ...before, ...ends };
    const found = read();
    this.ends = before;
    return found;
  }

  private row(): MathRow {
    const out: Array<MathNode> = [];
    let above = Option.none<readonly [row: MathRow, command: string]>();
    for (;;) {
      this.skipBlank();
      if (this.isAtEnd()) break;
      const command = this.take(/\\(over|atop|choose)(?![a-zA-Z])/y);
      if (Option.isSome(command)) above = Option.some([out.splice(0), command.value]);
      else out.push(...this.withScripts());
    }
    return Option.match(above, {
      onNone: () => withStrokes(out),
      onSome: ([top, command]) => {
        const line = command === "over" ? "bar" : "none";
        const fraction: MathNode = {
          _tag: "Fraction",
          top: withStrokes(top),
          bottom: withStrokes(out),
          line,
        };
        return [command === "choose" ? fence("(", [fraction], ")") : fraction];
      },
    });
  }

  /** The next thing, with what is under and over it. */
  private withScripts(): MathRow {
    const isStarred = this.isAt(/\\operatorname\s*\*/y);
    const base = this.atom();
    const sub: Array<MathNode> = [];
    const sup: Array<MathNode> = [];
    let isStacked = isStarred || stacksItself(base);
    for (;;) {
      this.skipBlank();
      const sign = this.take(/[_^']|\\(?:no)?limits(?![a-zA-Z])/y);
      if (Option.isNone(sign)) break;
      if (sign.value === "_") sub.push(...this.argument());
      else if (sign.value === "^") sup.push(...this.argument());
      else if (sign.value === "'") sup.push(symbol("′"));
      else isStacked = sign.value === "\\limits";
    }
    const scripts = {
      sub: Option.liftPredicate(sub, Array.isReadonlyArrayNonEmpty),
      sup: Option.liftPredicate(sup, Array.isReadonlyArrayNonEmpty),
    };
    return Option.isNone(scripts.sub) && Option.isNone(scripts.sup)
      ? base
      : [{ _tag: "Scripts", base, ...scripts, isStacked }];
  }

  /** One thing: a group, a command with its arguments, a number or a character. */
  private atom(): MathRow {
    if (this.depth >= MAX_MATH_DEPTH) {
      const source = this.source.slice(this.at);
      this.at = this.source.length;
      return [{ _tag: "Unknown", source }];
    }
    this.depth++;
    const number = this.take(/\d+(?:\.\d+)?/y);
    const found = Option.isSome(number) ? [symbol(number.value)] : this.single();
    this.depth--;
    return found;
  }

  private single(): MathRow {
    if (this.isAt(/\{/y)) return this.group(() => this.row(), false);
    // the scripts of nothing
    if (this.isAt(/[_^']/y)) return [];
    const start = this.at;
    const command = this.take(/\\([a-zA-Z]+|[\s\S])/y);
    if (Option.isSome(command)) return this.command(command.value, start);
    const char = this.character();
    if (char === "~") return [space("\u00a0")];
    // a backslash at the end, a brace or a cell's end that nothing opened
    if (/[\\$}&]/.test(char)) return [];
    return [symbol(char === "-" ? "−" : char)];
  }

  /** What is in braces, where only a brace ends a row, or the ends of cells too. */
  private group<A>(read: () => A, cell: boolean): A {
    this.take(/\{/y);
    const found = this.until({ ...NO_ENDS, brace: true, cell }, read);
    this.take(/\}/y);
    return found;
  }

  /** A command's argument: a group, or else the one thing that follows. */
  argument(): MathRow {
    this.skipBlank();
    if (this.isAtEnd()) return [];
    const digit = this.take(/\d/y);
    return Option.isSome(digit) ? [symbol(digit.value)] : this.atom();
  }

  /** An argument as it is written, without its braces. */
  raw(): string {
    this.skipBlank();
    this.unclosed = 0;
    if (!this.isAt(/\{/y)) return Option.getOrElse(this.take(/[^\\{}]/uy), () => "");
    const start = this.at + 1;
    let open = 0;
    do {
      const piece = Option.getOrElse(this.take(/\\[\s\S]|[^\\{}]+|[\s\S]/y), () => "");
      if (piece === "") {
        this.unclosed = open;
        return this.source.slice(start);
      }
      open += piece === "{" ? 1 : piece === "}" ? -1 : 0;
    } while (open > 0);
    return this.source.slice(start, this.at - 1);
  }

  /** A bracket: a character or a command for one, or a full stop for none. */
  private delimiter(): string {
    this.skipBlank();
    if (this.isAt(/[}&^_']|\\(?:\\|(?:begin|end|left|middle|right)(?![a-zA-Z]))/y)) return "";
    const command = this.take(/\\([a-zA-Z]+|[\s\S])/y);
    if (Option.isSome(command)) {
      const { value } = command;
      if (/^[{}$%&#_]$/.test(value)) return value;
      return value === "|" ? "‖" : Option.getOrElse(characterOf(value), () => "");
    }
    // a letter or a digit is none, and is what comes after it
    const char = Option.getOrElse(this.take(/[^\p{L}\p{N}]/uy), () => "");
    return Option.getOrElse(HashMap.get(DELIMITERS, char), () => char);
  }

  /** A bracket that does not say what it goes with. */
  loneDelimiter(): MathRow {
    const text = this.delimiter();
    return text === "" ? [] : [symbol(text)];
  }

  private command(name: string, start: number): MathRow {
    const build = HashMap.get(COMMANDS, name);
    if (Option.isSome(build)) return build.value(this);
    const character = characterOf(name);
    if (Option.isSome(character)) return [symbol(character.value)];
    if (HashSet.has(FUNCTIONS, name)) return [operator(name)];
    if (HashSet.has(WORDS, name))
      return Option.match(plainWords(this.raw()), {
        onNone: () => [{ _tag: "Unknown", source: this.source.slice(start, this.at) }],
        onSome: (text): MathRow => [{ _tag: "Words", text }],
      });
    if (BIG.test(name)) return this.loneDelimiter();
    return this.unknown(start);
  }

  /** A command that is not known, with the arguments in braces that are right after it. */
  private unknown(start: number): MathRow {
    this.unclosed = 0;
    while (this.isAt(/\{/y)) this.raw();
    const source = this.source.slice(start, this.at) + "}".repeat(this.unclosed);
    return [{ _tag: "Unknown", source }];
  }

  fraction(line: MathFraction["line"]): MathNode {
    const top = this.argument();
    return { _tag: "Fraction", top, bottom: this.argument(), line };
  }

  /** `\genfrac`: two brackets, how thick the line is, how large it is set, and the fraction. */
  generalFraction(): MathRow {
    const [open, close] = [this.raw(), this.raw()];
    const line = /^\s*0/.test(this.raw()) ? "none" : "bar";
    this.raw();
    const fraction = this.fraction(line);
    return open + close === "" ? [fraction] : [fence(open, [fraction], close)];
  }

  /** `\overset` and the like: what goes over or under, and then what it goes over or under of. */
  over(place: "sub" | "sup"): MathRow {
    const script = Option.liftPredicate(this.argument(), Array.isReadonlyArrayNonEmpty);
    const base = this.argument();
    return Option.isNone(script)
      ? base
      : [
          {
            _tag: "Scripts",
            base,
            sub: place === "sub" ? script : Option.none(),
            sup: place === "sup" ? script : Option.none(),
            isStacked: true,
          },
        ];
  }

  root(): MathNode {
    this.skipBlank();
    const degree = this.takes(/\[/y)
      ? Option.some(
          this.until({ ...NO_ENDS, brace: this.ends.brace, bracket: true }, () => this.row()),
        )
      : Option.none<MathRow>();
    this.take(/\]/y);
    return { _tag: "Root", degree, body: this.argument() };
  }

  /** `\operatorname`, whose star is for where its scripts go. */
  named(): MathRow {
    this.take(/\s*\*/y);
    const name = this.raw();
    return Option.match(plainWords(name.replaceAll(/\\[,:;>! ]/g, " ")), {
      onNone: () => [{ _tag: "Unknown", source: `\\operatorname{${name}}` }],
      onSome: (text): MathRow => [operator(text)],
    });
  }

  fence(): MathNode {
    const open = this.delimiter();
    const separators: Array<string> = [];
    const parts = [this.until({ fence: true }, () => this.row())];
    while (this.takes(/\\middle(?![a-zA-Z])/y)) {
      separators.push(this.delimiter());
      parts.push(this.until({ fence: true }, () => this.row()));
    }
    const close = this.takes(/\\right(?![a-zA-Z])/y) ? this.delimiter() : "";
    const separator = separators.find((text) => text !== "") ?? "|";
    return { _tag: "Fence", open, close, separator, parts };
  }

  /** Rows of cells, up to what ends them all. */
  private cells(): ReadonlyArray<ReadonlyArray<MathRow>> {
    const rows: Array<Array<MathRow>> = [];
    let cells: Array<MathRow> = [];
    for (;;) {
      cells.push(this.row());
      if (this.takes(/&/y)) continue;
      rows.push(cells);
      // with how much space is after the row
      if (!this.takes(/\\\\\*?(?:\s{0,9}\[[^\]&\\]{0,40}\])?|\\cr(?![a-zA-Z])/y)) break;
      cells = [];
    }
    return rows;
  }

  /** `\substack`: lines one under the other. */
  lines(): MathRow {
    this.skipBlank();
    return [
      { _tag: "Grid", kind: "matrix", rows: withoutBlank(this.group(() => this.cells(), true)) },
    ];
  }

  environment(start: number): MathRow {
    const written = this.raw();
    const name = written.replace(/\*$/, "");
    const brackets = HashMap.get(ENVIRONMENTS, name);
    const isMatrix = HashSet.has(MATRICES, name) || Option.isSome(brackets);
    if (!isMatrix && !ALIGNED.test(name)) {
      const end = `\\end{${written}}`;
      const found = this.source.indexOf(end, this.at);
      this.at = found < 0 ? this.source.length : found + end.length;
      const source = this.source.slice(start, this.at);
      return [{ _tag: "Unknown", source: found < 0 ? source + end : source }];
    }
    this.take(/\s{0,9}\[[a-zA-Z]?\]/y);
    // how the columns are set, or how many there are
    if (/array$|at$|^alignedat$/.test(name)) this.raw();
    const rows = withoutBlank(
      this.until({ fence: false, bracket: false, cell: true }, () => this.cells()),
    );
    if (this.takes(/\\end(?![a-zA-Z])/y)) this.raw();
    return Option.match(brackets, {
      onNone: () => gridOf(rows, isMatrix ? "matrix" : "aligned"),
      onSome: ([open, close]) => [fence(open, [{ _tag: "Grid", kind: "matrix", rows }], close)],
    });
  }

  /** Everything, where lines may be one under the other without an environment. */
  whole(): MathRow {
    const rows: Array<ReadonlyArray<MathRow>> = [];
    do {
      rows.push(...this.until({ cell: true }, () => this.cells()));
      // of an environment that did not begin
      if (this.takes(/\\end(?![a-zA-Z])/y)) this.raw();
    } while (this.at < this.source.length);
    return gridOf(rows, "aligned");
  }

  /** Where the command that was just taken begins. */
  startOf(name: string): number {
    return this.at - name.length - 1;
  }
}

/** What is up to the last of `items` that is not blank. */
const upToLast = <A>(items: ReadonlyArray<A>, isBlank: (item: A) => boolean): ReadonlyArray<A> =>
  items.slice(0, items.findLastIndex((item) => !isBlank(item)) + 1);

/** Rows without the blank cells at their ends, or blank rows at theirs: the last may be ended too. */
const withoutBlank = (rows: MathGrid["rows"]): MathGrid["rows"] =>
  upToLast(
    rows.map((cells) => upToLast(cells, (cell) => Array.isReadonlyArrayEmpty(cell))),
    (cells) => Array.isReadonlyArrayEmpty(cells),
  );

/** Aligned equations, or the only one. */
const gridOf = (written: MathGrid["rows"], kind: MathGrid["kind"]): MathRow => {
  const rows = withoutBlank(written);
  const [[first = [], ...cells] = [], ...others] = rows;
  return kind === "aligned" &&
    Array.isReadonlyArrayEmpty(cells) &&
    Array.isReadonlyArrayEmpty(others)
    ? first
    : [{ _tag: "Grid", kind, rows }];
};

const BINOMIAL = (parser: TexParser): MathRow => [fence("(", [parser.fraction("none")], ")")];

/** What each command reads, in lists that a call joins: a bundler keeps a spread that nothing uses. */
const COMMAND_LISTS: ReadonlyArray<
  ReadonlyArray<readonly [command: string, read: (parser: TexParser) => MathRow]>
> = [
  Array.fromIterable(STYLES).map(
    ([name, style]) => [name, (parser: TexParser) => styled(parser.argument(), style)] as const,
  ),
  Array.fromIterable(FRACTIONS).map(
    ([name, line]) => [name, (parser: TexParser): MathRow => [parser.fraction(line)]] as const,
  ),
  Array.fromIterable(TRANSPARENT).map(
    (name) => [name, (parser: TexParser) => parser.argument()] as const,
  ),
  Array.fromIterable(IGNORED).map((name) => [name, (): MathRow => []] as const),
  MARK_COMMANDS.map(
    ([command, mark]) =>
      [
        command,
        (parser: TexParser): MathRow => [{ _tag: "Accent", mark, body: parser.argument() }],
      ] as const,
  ),
  SPACE_COMMANDS.map(([command, text]) => [command, (): MathRow => [space(text)]] as const),
  ["{", "}", "$", "%", "&", "#", "_"].map((sign) => [sign, (): MathRow => [symbol(sign)]] as const),
  [
    ["|", () => [symbol("‖")]],
    ["left", (parser) => [parser.fence()]],
    // without what they close
    ["right", (parser) => parser.loneDelimiter()],
    ["middle", (parser) => parser.loneDelimiter()],
    ["begin", (parser) => parser.environment(parser.startOf("begin"))],
    [
      "end",
      (parser) => {
        parser.raw();
        return [];
      },
    ],
    ["\\", () => [space("\u2003")]],
    ["qquad", () => [space("\u2003"), space("\u2003")]],
    // in an argument, where there is nothing that they divide
    ["over", () => []],
    ["atop", () => []],
    ["choose", () => []],
    ["sqrt", (parser) => [parser.root()]],
    ["binom", BINOMIAL],
    ["dbinom", BINOMIAL],
    ["tbinom", BINOMIAL],
    ["genfrac", (parser) => parser.generalFraction()],
    ["overset", (parser) => parser.over("sup")],
    ["stackrel", (parser) => parser.over("sup")],
    ["underset", (parser) => parser.over("sub")],
    ["operatorname", (parser) => parser.named()],
    ["bmod", () => [operator("mod")]],
    [
      "pmod",
      (parser) => [
        symbol("("),
        operator("mod"),
        space("\u00a0"),
        ...parser.argument(),
        symbol(")"),
      ],
    ],
    ["substack", (parser) => parser.lines()],
    ["not", () => [STROKE]],
  ],
];

const COMMANDS = HashMap.fromIterable(Array.flatten(COMMAND_LISTS));

/** The mathematics that TeX describes. */
export const readTex = (source: string): MathRow => new TexParser(source).whole();
