/**
 * Inlines as Markdown that reads back as they are. Markdown has no escape for
 * every position: a `**` closes nothing between a full stop and a letter, so
 * there the letter is written as a character reference, which is punctuation
 * to the rule and a letter to the reader.
 */

import * as Array from "effect/Array";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import {
  type Image,
  type Inline,
  inlinesToText,
  type Link,
  type Note,
  type Target,
} from "../schema/index.ts";
import * as C from "./characters.ts";

/** What {@link writeInlines} needs to know of the text around and the dialect. */
export interface InlineContext {
  /** Whether the dialect has strikeout, maths, footnotes, bare links and tables. */
  readonly isGfm: boolean;
  /** `block` starts a line of its own; `heading` and `cell` can't break over lines. */
  readonly place: "block" | "heading" | "cell";
  /** The address an image is written with. */
  readonly imageUrl: (url: string) => string;
  /** The number of a footnote, whose content is written later. */
  readonly numberOf: (note: Note) => number;
}

type Mark = "emph" | "strong" | "strikeout";

/** A piece of a paragraph: text to escape, code, Markdown as it is, or a break; with the marks around it, outermost first. */
interface Leaf {
  readonly kind: "text" | "code" | "raw" | "soft" | "hard";
  readonly text: string;
  readonly marks: ReadonlyArray<Mark>;
}

type Token = Leaf | { readonly kind: "open" | "close"; readonly mark: Mark };

// ============================================================================
// Leaves
// ============================================================================

/** Where the characters that `isDropped` takes end, at the start of `text`. */
const startAfter = (text: string, isDropped: (code: number) => boolean): number => {
  let start = 0;
  while (start < text.length && isDropped(text.charCodeAt(start))) start++;
  return start;
};

/** Where the characters that `isDropped` takes start, at the end of `text`. */
export const endBefore = (text: string, isDropped: (code: number) => boolean): number => {
  let end = text.length;
  while (end > 0 && isDropped(text.charCodeAt(end - 1))) end--;
  return end;
};

/** The longest run of `character` in `text`. */
export const longestRun = (text: string, character: "`" | "~"): number =>
  (text.match(character === "`" ? /`+/g : /~+/g) ?? []).reduce(
    (longest, run) => Math.max(longest, run.length),
    0,
  );

const codeSpan = (code: string): string => {
  const text = code.replace(/\r\n|\r|\n/g, " ");
  const fence = "`".repeat(longestRun(text, "`") + 1);
  // a space at both ends is taken away, unless there is nothing else
  const isPadded = /^`|`$/.test(text) || (/^ .* $/.test(text) && text.trim() !== "");
  return isPadded ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};

const math = (tex: string, isDisplay: boolean): string => {
  const text = tex.trim();
  if (text === "") return "";
  // a `$` closes `$…$` even inside braces, and neither form holds the other's fence
  return isDisplay || /(?<!\\)\$/.test(text) ? `$$${text}$$` : `$${text}$`;
};

/** An `&` that would start a character reference. */
const REFERENCE = /&(?=#\d+;|#x[\da-f]+;|[a-z][a-z\d]*;)/gi;

const title = (text: string): string => {
  const escaped = text.replace(/[\\"]/g, "\\$&").replace(REFERENCE, "\\&");
  // a blank line would end the paragraph
  const [first = "", ...rest] = escaped.split(/[\r\n]+/);
  return ` "${[first, ...rest.map((line) => line.trim()).filter((line) => line !== "")].join("\n")}"`;
};

const destination = (url: string): string =>
  /^[^\s<>()\\\p{Cc}]+$/u.test(url) && url.search(REFERENCE) < 0
    ? url
    : `<${url
        .replace(/[\r\n]/g, (ending) => encodeURIComponent(ending))
        .replace(/[\\<>]/g, "\\$&")
        .replace(REFERENCE, "\\&")}>`;

const targetOf = ({ url, title: text }: Target): string =>
  `(${url === "" ? "<>" : destination(url)}${Option.match(text, { onNone: () => "", onSome: title })})`;

/** `<…>` for a link whose text is its own address. */
const autolink = ({ url, title: text }: Target, content: string): Option.Option<string> =>
  Option.isNone(text) &&
  ((content === url && /^[a-z][a-z\d+.-]{1,31}:[^\s<>\p{Cc}]*$/iu.test(url)) ||
    (url === `mailto:${content}` && /^[\w.+-]+@[a-z\d]+(?:[.-][a-z\d]+)*$/i.test(content)))
    ? Option.some(`<${content}>`)
    : Option.none();

/** Splits text at the edges of its white space, which marks can't touch, and at its line endings. */
const textLeaves = (text: string, marks: ReadonlyArray<Mark>): ReadonlyArray<Leaf> => {
  const leaves: globalThis.Array<Leaf> = [];
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    if (index > 0) leaves.push({ kind: "soft", text: "\n", marks });
    const start = startAfter(line, C.isWhitespace);
    const end = start + endBefore(line.slice(start), C.isWhitespace);
    for (const part of [line.slice(0, start), line.slice(start, end), line.slice(end)])
      if (part !== "") leaves.push({ kind: "text", text: part, marks });
  });
  return leaves;
};

/** Turns a paragraph's nesting into the marks on each of its pieces. */
class Leaves {
  private readonly context: InlineContext;
  private readonly isInLink: boolean;

  constructor(context: InlineContext, isInLink: boolean) {
    this.context = context;
    this.isInLink = isInLink;
  }

  of(inlines: ReadonlyArray<Inline>, marks: ReadonlyArray<Mark>): ReadonlyArray<Leaf> {
    return inlines.flatMap((inline) => this.ofInline(inline, marks));
  }

  private ofInline(inline: Inline, marks: ReadonlyArray<Mark>): ReadonlyArray<Leaf> {
    const marked = (content: ReadonlyArray<Inline>, mark: Mark) =>
      this.of(content, marks.includes(mark) ? marks : [...marks, mark]);
    const raw = (text: string): ReadonlyArray<Leaf> =>
      text === "" ? [] : [{ kind: "raw", text, marks }];
    return Match.value(inline).pipe(
      Match.withReturnType<ReadonlyArray<Leaf>>(),
      Match.tags({
        Str: ({ text }) => textLeaves(text, marks),
        Space: () => [{ kind: "text", text: " ", marks }],
        SoftBreak: () => [{ kind: "soft", text: "\n", marks }],
        LineBreak: () => [{ kind: "hard", text: "\\\n", marks }],
        Emph: ({ content }) => marked(content, "emph"),
        Strong: ({ content }) => marked(content, "strong"),
        Strikeout: ({ content }) => marked(content, "strikeout"),
        Code: ({ text }) => this.code(text, marks),
        Math: ({ text, mathType }) => raw(this.math(text, mathType === "display")),
        RawInline: ({ text }) => raw(this.html(text)),
        Note: (note) => raw(`[^${this.context.numberOf(note)}]`),
        Image: (image) => raw(this.image(image)),
        Link: (link) => this.link(link, marks),
      }),
      // outside the profiles, so `narrow` has taken it away
      Match.orElse(() => []),
    );
  }

  private code(text: string, marks: ReadonlyArray<Mark>): ReadonlyArray<Leaf> {
    if (text === "") return [];
    // a cell ends at the `|` of a `\|` even in a code span
    return this.context.place === "cell" && text.includes("\\|")
      ? [{ kind: "raw", text: `<code>${this.escaped(text, "<")}</code>`, marks }]
      : [{ kind: "code", text, marks }];
  }

  private math(tex: string, isDisplay: boolean): string {
    return math(this.context.place === "cell" ? tex.replaceAll("\\|", "\\Vert ") : tex, isDisplay);
  }

  private html(text: string): string {
    const unbroken = text.replace(/\n\s*\n/g, "\n");
    return this.context.place === "cell" ? unbroken.replaceAll("\\|", "\\&#124;") : unbroken;
  }

  private image({ alt, target }: Image): string {
    return `![${this.escaped(inlinesToText(alt).replace(/\s+/g, " "), "]")}]${targetOf({ ...target, url: this.context.imageUrl(target.url) })}`;
  }

  private link({ content, target }: Link, marks: ReadonlyArray<Mark>): ReadonlyArray<Leaf> {
    if (this.isInLink) return this.of(content, marks);
    const short = content.every(Predicate.isTagged("Str"))
      ? autolink(target, inlinesToText(content))
      : Option.none();
    return Option.match(short, {
      onNone: () => [
        { kind: "raw", text: "[", marks },
        ...new Leaves(this.context, true).of(content, marks),
        { kind: "raw", text: `]${targetOf(target)}`, marks },
      ],
      onSome: (text) => [{ kind: "raw", text, marks }],
    });
  }

  /** `text` escaped for one line, before the character `next`. */
  private escaped(text: string, next: string): string {
    return escapeText(
      text,
      { ...this.context, place: "cell" },
      { isLineStart: false, hasDollars: true, next },
    );
  }
}

/** The marks two neighbours share, from the outermost. */
const shared = (left: ReadonlyArray<Mark>, right: ReadonlyArray<Mark>): ReadonlyArray<Mark> => {
  const end = left.findIndex((mark, index) => mark !== right[index]);
  return end < 0 ? left : left.slice(0, end);
};

const isSpace = ({ kind, text }: Leaf): boolean =>
  kind === "soft" || kind === "hard" || (kind === "text" && text.trim() === "");

const isSameMarks = (left: Leaf, right: Leaf): boolean =>
  left.marks.length === right.marks.length && shared(left.marks, right.marks) === left.marks;

/** Joins neighbours that would read as one: two code spans, and maths with the line or maths beside it. */
const joined = (leaves: ReadonlyArray<Leaf>): ReadonlyArray<Leaf> => {
  const out: globalThis.Array<Leaf> = [];
  for (const leaf of leaves) {
    const last = out.at(-1);
    if (last?.kind === "code" && leaf.kind === "code" && isSameMarks(last, leaf)) {
      out.pop();
      out.push({ ...last, text: last.text + leaf.text });
    } else if (last !== undefined && isMath(last) && isMath(leaf) && isSameMarks(last, leaf)) {
      out.push({ kind: "raw", text: SEPARATOR, marks: leaf.marks }, leaf);
    } else if (last !== undefined && isDisplay(leaf) && isSpace(last) && last.kind !== "text") {
      // maths with a line to itself is a block
      out.pop();
      out.push(onOneLine(last), leaf);
    } else if (leaf.kind === "soft" && last !== undefined && isDisplay(last)) {
      out.push(onOneLine(leaf));
    } else out.push(leaf);
  }
  return out.map((leaf) =>
    leaf.kind === "code" ? { kind: "raw", text: codeSpan(leaf.text), marks: leaf.marks } : leaf,
  );
};

/** Nothing to a reader of the page, and a stop to what would read on. */
const SEPARATOR = "<!-- -->";

const isMath = ({ kind, text }: Leaf): boolean => kind === "raw" && text.startsWith("$");
const isDisplay = ({ kind, text }: Leaf): boolean => kind === "raw" && text.startsWith("$$");

/** A break that doesn't end the line. */
const onOneLine = ({ kind, marks }: Leaf): Leaf =>
  kind === "hard" ? { kind, text: "<br>", marks } : { kind: "text", text: " ", marks };

/**
 * Settles the breaks and the white space: none at the start or end of a
 * line, and no line left empty.
 */
class Settled {
  private readonly leaves: globalThis.Array<Leaf> = [];
  private readonly place: InlineContext["place"];

  constructor(place: InlineContext["place"]) {
    this.place = place;
  }

  of(leaves: ReadonlyArray<Leaf>): ReadonlyArray<Leaf> {
    for (const leaf of leaves) {
      if (leaf.kind === "text") this.text(leaf);
      else if (leaf.kind === "raw" || leaf.kind === "code") this.leaves.push(leaf);
      else if (this.place === "block") this.break(leaf);
      // a heading and a cell are one line
      else if (leaf.kind === "hard" || !this.isAtStart()) this.leaves.push(onOneLine(leaf));
    }
    this.trimEnd();
    while (Array.isArrayNonEmpty(this.leaves) && this.isAtStart()) {
      this.leaves.pop();
      this.trimEnd();
    }
    return this.leaves;
  }

  /** Whether the next piece starts a line. */
  private isAtStart(): boolean {
    const last = this.leaves.at(-1);
    return last === undefined || last.kind === "soft" || last.kind === "hard";
  }

  private trimEnd(): void {
    for (let last = this.leaves.at(-1); last?.kind === "text"; last = this.leaves.at(-1)) {
      this.leaves.pop();
      const text = last.text.slice(0, endBefore(last.text, C.isBlank));
      if (text === "") continue;
      this.leaves.push({ ...last, text });
      return;
    }
  }

  private text(leaf: Leaf): void {
    const text = this.isAtStart() ? leaf.text.slice(startAfter(leaf.text, C.isBlank)) : leaf.text;
    if (text !== "") this.leaves.push({ ...leaf, text });
  }

  private break(leaf: Leaf): void {
    this.trimEnd();
    if (leaf.kind === "hard" && this.leaves.at(-1)?.kind === "soft") this.leaves.pop();
    if (leaf.kind === "hard" || !this.isAtStart()) this.leaves.push(leaf);
  }
}

/** The pieces with an opening and a closing token where their marks start and end. */
const tokensOf = (leaves: ReadonlyArray<Leaf>): ReadonlyArray<Token> => {
  const tokens: globalThis.Array<Token> = [];
  let open: ReadonlyArray<Mark> = [];
  const change = (marks: ReadonlyArray<Mark>) => {
    const kept = shared(open, marks).length;
    for (const mark of open.slice(kept).toReversed()) tokens.push({ kind: "close", mark });
    for (const mark of marks.slice(kept)) tokens.push({ kind: "open", mark });
    open = marks;
  };
  /** Where the white space being gone through ends. */
  let after = 0;
  leaves.forEach((leaf, index) => {
    if (isSpace(leaf)) {
      // marks go on over white space between two pieces that have them, and nowhere else
      if (after <= index) {
        after = index + 1;
        while (Option.exists(Array.get(leaves, after), isSpace)) after++;
      }
      change(shared(open, leaves[after]?.marks ?? []));
    } else change(leaf.marks);
    const last = tokens.at(-1);
    if (leaf.kind === "text" && last?.kind === "text") {
      tokens.pop();
      tokens.push({ ...leaf, text: last.text + leaf.text });
    } else tokens.push(leaf);
  });
  change([]);
  return tokens;
};

// ============================================================================
// Escaping
// ============================================================================

interface Surroundings {
  readonly isLineStart: boolean;
  /** Whether the paragraph has the two dollar signs maths takes. */
  readonly hasDollars: boolean;
  /** The character after the text. */
  readonly next: string;
}

/** Whether a word goes on across the character at `index`. */
const isInWord = (text: string, index: number): boolean =>
  /[\p{L}\p{N}]/u.test(text[index - 1] ?? "") && /[\p{L}\p{N}]/u.test(text[index + 1] ?? "");

const isAlone = (text: string, index: number): boolean =>
  /\s/.test(text[index - 1] ?? "") && /\s/.test(text[index + 1] ?? "");

/** What starts a block at the start of a line, escaped. */
const escapeLineStart = (text: string): string =>
  text
    .replace(/^(?:#{1,6}(?=\s|$)|\+(?=\s|$)|-(?=[\s\-:|]|$)|>|=|\||:(?=-)|~~~)/, "\\$&")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");

/** Whether the character at `index` of `text` would be markup there. */
type IsMarkup = (
  text: string,
  index: number,
  context: InlineContext,
  surroundings: Pick<Surroundings, "isLineStart" | "hasDollars">,
) => boolean;

/** The rules of the characters that are not always markup. */
interface MarkupRules {
  readonly [character: string]: IsMarkup;
}

const IS_MARKUP: MarkupRules = {
  "*": (text, index, _, { isLineStart }) => !isAlone(text, index) || (isLineStart && index === 0),
  _: (text, index) => !isInWord(text, index) && !isAlone(text, index),
  "~": (text, index, { isGfm }) => isGfm && !isAlone(text, index),
  $: (_text, _index, { isGfm }, { hasDollars }) => isGfm && hasDollars,
  "<": (text, index) => !/[\s\d=]/.test(text[index + 1] ?? ""),
};

/** `text` with a backslash before what would be markup. */
const escapeText = (
  text: string,
  context: InlineContext,
  { isLineStart, hasDollars, next }: Surroundings,
): string => {
  const escaped = text
    .replace(/[\\`*_[\]<~$]/g, (character, index: number) =>
      (IS_MARKUP[character]?.(text, index, context, { isLineStart, hasDollars }) ?? true)
        ? `\\${character}`
        : character,
    )
    .replace(REFERENCE, "\\&")
    .replace(/!$/, next === "[" ? "\\!" : "!");
  // a bare link takes the source as it is, backslashes too, unless it starts with one
  const linked = context.isGfm
    ? escaped.replace(/\S+/g, (word) => {
        const last = word.lastIndexOf("\\");
        return last < 0
          ? word
          : word
              .slice(0, last)
              .replace(/\b(https?|ftp|www)(:\/\/|\.)/gi, "$1\\$2")
              .concat(word.slice(last));
      })
    : escaped;
  return isLineStart && context.place === "block" ? escapeLineStart(linked) : linked;
};

// ============================================================================
// Markdown
// ============================================================================

const isWhitespace = (character: string): boolean => C.isWhitespace(C.codePointAfter(character, 0));
const isPunctuation = (character: string): boolean =>
  C.isPunctuation(C.codePointAfter(character, 0));
const isWord = (character: string): boolean =>
  !isWhitespace(character) && !isPunctuation(character);

const reference = (character: string): string => `&#${C.codePointAfter(character, 0)};`;
const firstOf = (text: string): string => String.fromCodePoint(C.codePointAfter(text, 0));
const lastOf = (text: string): string => String.fromCodePoint(C.codePointBefore(text, text.length));

/** `text` with its last character, `last`, as a reference; it may be one already. */
const withLastReference = (text: string, last: string): string =>
  text.endsWith(last)
    ? // a `_` is no longer inside a word
      text.slice(0, -last.length).replace(/(?<!\\)_$/, "\\_") + reference(last)
    : text;

/** The character a token starts with, a mark counting as punctuation; a line ending after the last. */
const startOf = (token: Option.Option<Token>): string =>
  Option.match(token, {
    onNone: () => "\n",
    onSome: (next) => ("text" in next ? firstOf(next.text) : "*"),
  });

/** Writes tokens, choosing each mark's delimiter and keeping it where CommonMark takes it. */
class Output {
  /** What is written, its last part the text before a delimiter may be a reference in. */
  private readonly parts: globalThis.Array<string> = [];
  private isLineStart = true;
  private isAfterNote = false;
  private isAfterBracket = false;
  /** The delimiters just written, when nothing came after them: their character, and what was before. */
  private run = { character: "", before: "\n" };
  private readonly stack: globalThis.Array<string> = [];
  /** Whether the next character must be a reference, for the delimiter before it to close. */
  private refers = false;
  private readonly hasDollars: boolean;

  private readonly tokens: ReadonlyArray<Token>;
  private readonly context: InlineContext;

  constructor(tokens: ReadonlyArray<Token>, context: InlineContext) {
    this.tokens = tokens;
    this.context = context;
    const texts = tokens.filter((token): token is Leaf => "text" in token);
    this.hasDollars = texts.reduce((count, { text }) => count + text.split("$").length - 1, 0) > 1;
  }

  write(): string {
    this.tokens.forEach((token, index) => {
      if (token.kind === "open") this.open(token.mark, index);
      else if (token.kind === "close") this.close(index);
      else if ("text" in token) this.leaf(token, this.at(index + 1));
    });
    return this.parts.join("");
  }

  private at(index: number): Option.Option<Token> {
    return Array.get(this.tokens, index);
  }

  private leaf({ kind, text }: Leaf, next: Option.Option<Token>): void {
    const written = kind === "text" ? this.text(text, startOf(next)) : text;
    this.parts.push(written);
    // a digit after `$…$` would make the dollar signs text
    this.refers =
      kind === "raw" &&
      text.startsWith("$") &&
      Option.exists(next, (token) => token.kind === "text" && /^\d/.test(token.text));
    this.isLineStart = kind === "soft" || kind === "hard";
    this.isAfterBracket = kind === "raw" && text === "[";
    this.isAfterNote = kind === "raw" && text.startsWith("[^");
    // the `;` of a reference, where the character is one
    this.run = { character: "", before: lastOf(written) };
  }

  private text(text: string, next: string): string {
    const first = this.refers ? firstOf(text) : "";
    // `[^1]:` defines a footnote, `[^1](` is a link, and a link's `[` before a `^` starts a footnote
    const isGuarded = this.isAfterNote
      ? /^[:(]/.test(text)
      : this.isAfterBracket && text.startsWith("^");
    const guard = isGuarded ? "\\" : "";
    return `${first === "" ? "" : reference(first)}${guard}${escapeText(
      text.slice(first.length),
      this.context,
      { isLineStart: this.isLineStart && first === "", hasDollars: this.hasDollars, next },
    )}`;
  }

  /** The character before the run that a delimiter of `character` would join. */
  private before(character: string): string {
    if (this.run.character === "") return this.run.before;
    return this.run.character === character ? this.run.before : this.run.character;
  }

  private delimit(character: string, mark: Mark): void {
    this.run = { character, before: this.before(character) };
    this.isLineStart = false;
    this.isAfterNote = false;
    this.parts.push(mark === "emph" ? character : character.repeat(2));
  }

  /** The character that the delimiters opened at `index` and after it come before. */
  private contentAfter(index: number): string {
    let after = index + 1;
    while (this.tokens[after]?.kind === "open") after += 1;
    const token = this.tokens[after];
    // the delimiter after a lone character may make it a reference
    const isReference =
      token?.kind === "text" &&
      firstOf(token.text) === token.text &&
      this.tokens[after + 1]?.kind === "open";
    return isReference ? "&" : startOf(Option.fromUndefinedOr(token));
  }

  private open(mark: Mark, index: number): void {
    // one that touches another delimiter must differ from it, or the two would be one run
    const character = mark === "strikeout" ? "~" : this.run.character === "*" ? "_" : "*";
    const before = this.before(character);
    const after = this.contentAfter(index);
    const isNested = this.tokens[index + 1]?.kind === "open";
    if (
      isWord(before) &&
      this.run.character === "" &&
      (character === "_" || isNested || isPunctuation(after))
    )
      // nothing but text ends with such a character
      this.parts.push(withLastReference(this.parts.pop() ?? "", before));
    this.stack.push(character);
    this.delimit(character, mark);
  }

  private close(index: number): void {
    const character = this.stack.pop() ?? "*";
    const token = this.tokens[index];
    const before = this.before(character);
    const next = this.tokens[index + 1];
    if (
      next?.kind === "text" &&
      isWord(firstOf(next.text)) &&
      (character === "_" || isPunctuation(before))
    )
      this.refers = true;
    if (token?.kind === "close") this.delimit(character, token.mark);
  }
}

/** What reads as a link's definition where a paragraph starts, as code in a link's text may make it. */
const DEFINITION = /^\[(?:\\.|[^\\[\]])*\]:/s;

/** `inlines` as Markdown: one line, or several for a `block` with breaks. */
export const writeInlines = (inlines: ReadonlyArray<Inline>, context: InlineContext): string => {
  const leaves = joined(new Settled(context.place).of(new Leaves(context, false).of(inlines, [])));
  const written = new Output(tokensOf(leaves), context).write();
  return context.place === "block" && DEFINITION.test(written)
    ? // a comment there would start an HTML block
      `<span></span>${written}`
    : written;
};
