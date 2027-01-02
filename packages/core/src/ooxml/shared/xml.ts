/**
 * The XML layer of the OOXML formats (XLSX, DOCX, PPTX): effect-xml's strict
 * tokenizer feeds a tree of elements navigated by local name, so Transitional
 * and Strict files read alike. Entities are never expanded. Markup
 * Compatibility (`mc:AlternateContent`) is resolved while parsing.
 */

import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { Input, ParseError } from "@thomasfosterau/effect-parse";
import * as Limits from "@thomasfosterau/effect-xml/Limits";
import type { Position } from "@thomasfosterau/effect-xml/Position";
import * as Sax from "@thomasfosterau/effect-xml/Sax";
import type { SaxError } from "@thomasfosterau/effect-xml/XmlError";

// ============================================================================
// Escaping
// ============================================================================

/** Escape text content for XML */
export const escapeXml = (state: string): string =>
  state.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Escape an attribute value for XML */
export const escapeAttr = (state: string): string =>
  escapeXml(state)
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;");

/** A character reference's code point, or U+FFFD if it isn't a valid one. */
const charRef = (code: number): string =>
  Number.isInteger(code) && code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
    ? String.fromCodePoint(code)
    : "�";

/** Unescape XML text content and attribute values */
export const unescapeXml = (state: string): string =>
  state.includes("&")
    ? state.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (whole, ref: string) => {
        if (ref === "lt") {
          return "<";
        } else if (ref === "gt") {
          return ">";
        } else if (ref === "quot") {
          return '"';
        } else if (ref === "apos") {
          return "'";
        } else if (ref === "amp") {
          return "&";
        } else {
          return charRef(
            ref[1] === "x"
              ? Number.parseInt(ref.substring(2), 16)
              : Number.parseInt(ref.substring(1), 10),
          );
        }
      })
    : state;

// ============================================================================
// Parsing
// ============================================================================

/** A parsed XML element */
export interface XmlElement {
  /** Local element name (namespace prefix stripped) */
  readonly name: string;
  /** The element's resolved namespace URI ("" when it has none). */
  readonly ns: string;
  /** Attributes (keys keep their prefixes, e.g. "r:id") */
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: ReadonlyArray<XmlElement>;
  /** Concatenated direct text content */
  readonly text: string;
}

interface MutableElement {
  name: string;
  ns: string;
  attrs: Record<string, string>;
  children: MutableElement[];
  text: string;
}

const prefixOf = (name: string): string => {
  const colon = name.indexOf(":");
  return colon === -1 ? "" : name.substring(0, colon);
};

const localName = (name: string): string => {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.substring(colon + 1);
};

// ---- tokenizing ------------------------------------------------------------
//
// The element tree is built from the tokenizer's events on an explicit stack,
// so nesting depth is limited by memory rather than the call stack. Matched
// tags, unique attributes and a single root are this builder's to check.

/**
 * No positions per event: a failure asks for its own, which costs nothing
 * until then. No limits: the package's already bound a part's size, and
 * nothing here recurses over the nesting.
 */
const SAX_OPTIONS: Sax.ForEachOptions = { positions: false, limits: Limits.unlimited };

/**
 * Take a start tag's attributes into `attrs`: the first name given twice, if
 * any. `__proto__` is defined as an own property, as `Object.fromEntries`
 * does, never set as the prototype.
 */
const takeAttributes = (
  attributes: ReadonlyArray<Sax.Attribute>,
  attrs: Record<string, string>,
): string | undefined => {
  // oxlint-disable-next-line effect/imperative-loops -- once per attribute of every element: no closure per element
  for (const { name, value } of attributes) {
    if (Object.hasOwn(attrs, name)) return name;
    if (name === "__proto__")
      Object.defineProperty(attrs, name, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    else attrs[name] = value;
  }
  return undefined;
};

// ---- tree building ---------------------------------------------------------

const NS_XML = "http://www.w3.org/XML/1998/namespace";
export const NS_MCE = "http://schemas.openxmlformats.org/markup-compatibility/2006";

/**
 * Namespaces whose content these readers understand, for choosing an
 * `mc:Choice` (Markup Compatibility): the Transitional and Strict OOXML
 * vocabularies the readers navigate. Extension namespaces (w14, a14, wps,
 * x14, p14, ...) are not, so their `mc:Fallback` is used instead.
 */
const UNDERSTOOD_NAMESPACES: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
  "http://schemas.openxmlformats.org/presentationml/2006/main",
  "http://schemas.openxmlformats.org/drawingml/2006/main",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
  "http://purl.oclc.org/ooxml/spreadsheetml/main",
  "http://purl.oclc.org/ooxml/presentationml/main",
  "http://purl.oclc.org/ooxml/drawingml/main",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
]);

/** DrawingML's first extension, of which only the equations are understood. */
export const NS_A14 = "http://schemas.microsoft.com/office/drawing/2010/main";

/** Whether `el` holds an equation of a slide, an `a14:m`, which the Fallback has only a picture of. */
const hasEquation = (el: MutableElement): boolean => {
  const stack = [el];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (next.name === "m" && next.ns === NS_A14) return true;
    stack.push(...next.children);
  }
  return false;
};

type Scope = ReadonlyMap<string, string>;

const BASE_SCOPE: Scope = new Map([["xml", NS_XML]]);

/** Extend `scope` with the element's `xmlns`/`xmlns:p` declarations. */
const withDeclarations = (scope: Scope, attrs: Record<string, string>): Scope => {
  let out: Map<string, string> | undefined;
  // `for…in` rather than `Object.entries`: this runs once per element, and
  // almost every element declares nothing, so nothing should be allocated
  for (const key in attrs) {
    if (key === "xmlns" || key.startsWith("xmlns:")) {
      out ??= new Map(scope);
      out.set(key === "xmlns" ? "" : key.substring(6), attrs[key] ?? "");
    }
  }
  return out ?? scope;
};

/** The children an `mc:AlternateContent` stands for: an understood Choice, else the Fallback. */
const alternateContent = (
  el: MutableElement,
  scopes: WeakMap<XmlElement, Scope>,
): MutableElement[] => {
  for (const branch of el.children) {
    if (branch.ns !== NS_MCE) continue;
    if (branch.name === "Fallback") return branch.children;
    if (branch.name === "Choice") {
      const scope = scopes.get(branch) ?? BASE_SCOPE;
      const requires = (branch.attrs["Requires"] ?? "").split(/\s+/).filter((part) => part !== "");
      const isUnderstood = requires.every((require) => {
        const ns = scope.get(require) ?? "";
        return UNDERSTOOD_NAMESPACES.has(ns) || (ns === NS_A14 && hasEquation(branch));
      });
      if (isUnderstood) return branch.children;
    }
  }
  return [];
};

const failAt = (
  input: string,
  offset: number,
  description: string,
  expected: ReadonlyArray<string> = [],
) =>
  ParseError.fromFailure<string>(
    input,
    new Input.Failure(offset, "Verify", expected, [], false, undefined, description, 0),
    "Cut",
  );

/**
 * Whether `getAttr` may need an element's scope: it does only to choose
 * between attributes that share a local name, so only for several
 * attributes, one of them prefixed (two unprefixed names never share one).
 * A cell's `<c r="A1" t="s">` needs none, and a weak map entry per cell
 * costs the collector (bench/xlsx.bench.ts).
 */
const needsScope = (attrs: Record<string, string>): boolean => {
  let count = 0;
  let prefixed = false;
  for (const key in attrs) {
    count++;
    if (!prefixed && key.includes(":")) prefixed = true;
    if (count > 1 && prefixed) return true;
  }
  return false;
};

/** Parsed elements' in-scope namespace declarations, for `getAttr`. */
const elementScopes = new WeakMap<XmlElement, Scope>();

/**
 * A tree-building failure, found as tokens arrive and turned into a
 * `ParseError` against the input once the whole input has tokenized (so a
 * tokenizing error later in the input still takes precedence, as when the
 * tokens were all read before the tree was built).
 */
interface Pending {
  readonly offset: number;
  readonly description: string;
  readonly expected: ReadonlyArray<string>;
}

type Failure = Pending | undefined;

const pending = (
  offset: number,
  description: string,
  expected: ReadonlyArray<string> = [],
): Pending => ({ offset, description, expected });

interface Frame {
  readonly el: MutableElement;
  readonly raw: string;
  readonly scope: Scope;
  /** Where the element's name starts, when the builder records it (else -1). */
  readonly at: number;
}

/** Where the event being read starts, in the tokenized text. */
type Locate = () => Position;

/**
 * The open elements while events arrive, so that no event outlives its step;
 * the first failure is kept, and later events are only tokenized. `shift` is
 * what the tokenized text lacks of the input (a byte order mark). Recording
 * where each element opens costs a position per element, so that is done only
 * to report a mismatched closing tag found without it.
 */
class TreeBuilder {
  root: MutableElement | undefined = undefined;
  readonly stack: Frame[] = [];
  failure: Failure = undefined;
  /** Whether the first failure is a closing tag that does not match its element. */
  mismatched = false;
  private readonly shift: number;
  private readonly recordOpenings: boolean;

  constructor(shift: number, recordOpenings: boolean) {
    this.shift = shift;
    this.recordOpenings = recordOpenings;
  }

  /** Take one event into the tree, keeping the first failure. */
  step(event: Sax.SaxEvent, locate: Locate): void {
    if (this.failure !== undefined) return;
    // oxlint-disable-next-line effect/prefer-match-over-switch, effect/avoid-direct-tag-checks -- once per event of every part
    switch (event._tag) {
      case "StartElement":
        this.failure = this.open(event, locate);
        break;
      case "EndElement":
        this.failure = this.close(event.name, locate);
        break;
      case "Text":
      case "CData":
        this.failure = this.text(event.data, locate);
        break;
      default:
      // comments, processing instructions, the declaration and the DOCTYPE are not part of the tree
    }
  }

  private get top(): Frame | undefined {
    return this.stack[this.stack.length - 1];
  }

  private at(locate: Locate): number {
    return locate().offset + this.shift;
  }

  private text(data: string, locate: Locate): Failure {
    const top = this.top;
    if (top !== undefined) top.el.text += data;
    else if (data.trim() !== "") {
      const what = this.root === undefined ? "root element" : "end of input";
      return pending(this.at(locate), `expected ${what}`, [what]);
    }
    return undefined;
  }

  private open(
    event: Extract<Sax.SaxEvent, { readonly _tag: "StartElement" }>,
    locate: Locate,
  ): Failure {
    const top = this.top;
    if (top === undefined && this.root !== undefined)
      return pending(this.at(locate), "expected end of input", ["end of input"]);
    const name: string = event.name;
    const attrs: Record<string, string> = {};
    const duplicate = takeAttributes(event.attributes, attrs);
    if (duplicate !== undefined)
      return pending(this.at(locate), `duplicate attribute "${duplicate}"`);
    const scope = withDeclarations(top?.scope ?? BASE_SCOPE, attrs);
    const el: MutableElement = {
      name: localName(name),
      ns: scope.get(prefixOf(name)) ?? "",
      attrs,
      children: [],
      text: "",
    };
    // Scopes are only consulted to disambiguate attributes and resolve
    // mc:Choice requirements, so only the elements that may need one record it.
    if (el.ns === NS_MCE || needsScope(attrs)) elementScopes.set(el, scope);
    if (top === undefined) this.root = el;
    else top.el.children.push(el);
    if (!event.selfClosing)
      this.stack.push({ el, raw: name, scope, at: this.recordOpenings ? this.at(locate) + 1 : -1 });
    else if (isAlternateContent(el) && top !== undefined) top.el.children.pop();
    return undefined;
  }

  private close(name: string, locate: Locate): Failure {
    const top = this.stack.pop();
    if (top === undefined) return pending(this.at(locate), `unexpected closing tag </${name}>`);
    if (top.raw !== name) {
      this.mismatched = true;
      return pending(top.at, `closing tag </${name}> does not match <${top.raw}>`);
    }
    const parent = this.top;
    // Markup Compatibility: replace the AlternateContent with one branch.
    if (parent !== undefined && isAlternateContent(top.el)) {
      parent.el.children.pop();
      parent.el.children.push(...alternateContent(top.el, elementScopes));
    }
    return undefined;
  }

  /** The root element of `input`, or its first failure. */
  finish(input: string): Result.Result<MutableElement, ParseError.ParseError<string>> {
    const failure = this.failure;
    if (failure !== undefined)
      return Result.fail(failAt(input, failure.offset, failure.description, failure.expected));
    const open = this.top;
    if (open !== undefined)
      return Result.fail(
        failAt(input, input.length, `expected closing tag </${open.raw}>`, ["closing tag"]),
      );
    if (this.root === undefined)
      return Result.fail(failAt(input, input.length, "expected root element", ["root element"]));
    return Result.succeed(this.root);
  }
}

const isAlternateContent = (el: MutableElement): boolean =>
  el.ns === NS_MCE && el.name === "AlternateContent";

/**
 * The effect-xml error behind each tokenizing failure. The failure type
 * `ParseError<string>` is public, so the tagged error is kept beside it.
 */
const tokenizerErrors = new WeakMap<ParseError.ParseError<string>, SaxError>();

/** The tagged effect-xml error a tokenizing failure came from, if it came from one. */
export const tokenizerError = (failure: ParseError.ParseError<string>): Option.Option<SaxError> =>
  Option.fromUndefinedOr(tokenizerErrors.get(failure));

/** A tokenizing failure as a `ParseError` against the input: at its offset, or the end if it has none. */
const tokenizingFailure = (
  input: string,
  shift: number,
  error: SaxError,
): ParseError.ParseError<string> => {
  const position = "position" in error ? error.position : Option.none();
  const known = Option.isOption(position) ? position : Option.some(position);
  const failure = failAt(
    input,
    Option.match(known, {
      onNone: () => input.length,
      onSome: ({ offset }) => Math.min(offset + shift, input.length),
    }),
    error.message,
  );
  tokenizerErrors.set(failure, error);
  return failure;
};

/** A document's tree, or its first failure (a tokenizing one before a structural one). Never throws. */
const buildTree = (
  input: string,
  recordOpenings = false,
): Result.Result<MutableElement, ParseError.ParseError<string>> => {
  // a byte order mark belongs to the encoding: the tokenizer would read it as text
  const shift = input.startsWith("\ufeff") ? 1 : 0;
  const tree = new TreeBuilder(shift, recordOpenings);
  // oxlint-disable-next-line effect/effect-run-in-body -- synchronous over a string, inside each reader's own `Effect.try`
  const tokenized = Effect.runSync(
    Effect.result(
      Sax.forEach(
        input.slice(shift),
        (event, locate) => {
          tree.step(event, locate);
        },
        SAX_OPTIONS,
      ),
    ),
  );
  if (Result.isFailure(tokenized))
    return Result.fail(tokenizingFailure(input, shift, tokenized.failure));
  return tree.mismatched && !recordOpenings ? buildTree(input, true) : tree.finish(input);
};

/**
 * Parse an XML document into its root element, or a `ParseError` that points
 * at the problem (line, column and what was expected). Never throws.
 *
 * With `fastContentOf`, the content of the first element of that name (a
 * worksheet's `sheetData`, say: nearly all of a large part) is read by a
 * scanner for simple markup (see {@link fastContent}), and the rest of the
 * document by the parser; anything the scanner does not recognise leaves the
 * whole document to the parser, so the result and every error are the
 * parser's.
 */
export const parseXmlResult = (
  xml: string,
  fastContentOf?: string,
): Result.Result<XmlElement, ParseError.ParseError<string>> =>
  Option.getOrElse(
    fastContentOf === undefined ? Option.none() : parseWithFastContent(xml, fastContentOf),
    () => buildTree(xml),
  );

// ---- the fast content scanner -----------------------------------------------

/** Whether a character may be in a name the fast scanner reads: ASCII letters and digits. */
const isFastNameCode = (code: number): boolean =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);

/** The end of the name at `point` the fast scanner reads (a letter, then letters and digits), or -1. */
const fastNameEnd = (xml: string, point: number): number => {
  const code = xml.charCodeAt(point);
  if (!((code >= 97 && code <= 122) || (code >= 65 && code <= 90))) return -1;
  let sum = point + 1;
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, once per tag of a large part (bench/xlsx.bench.ts)
  while (isFastNameCode(xml.charCodeAt(sum))) sum++;
  return sum;
};

const isSpaceCode = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13;

/** A start tag the fast scanner read: its attributes, the index past it, and whether it is empty. */
interface FastTag {
  readonly attrs: Record<string, string>;
  readonly end: number;
  readonly empty: boolean;
}

/**
 * The attributes of the start tag whose name ends at `point`, as the parser reads
 * them, or none for anything it must judge: a name with a prefix or other
 * characters, `xmlns`, spaces around `=`, a name given twice.
 */
const fastStartTag = (xml: string, point: number): Option.Option<FastTag> => {
  const attrs: Record<string, string> = {};
  let innerIndex = point;
  // oxlint-disable-next-line effect/imperative-loops -- once per attribute of a tag of a large part
  for (;;) {
    const spaced = innerIndex;
    // oxlint-disable-next-line effect/imperative-loops -- a character scan over whitespace
    while (isSpaceCode(xml.charCodeAt(innerIndex))) innerIndex++;
    const code = xml.charCodeAt(innerIndex);
    if (code === 62) return Option.some({ attrs, end: innerIndex + 1, empty: false });
    if (code === 47)
      return xml.charCodeAt(innerIndex + 1) === 62
        ? Option.some({ attrs, end: innerIndex + 2, empty: true })
        : Option.none();
    innerIndex = innerIndex === spaced ? -1 : fastAttribute(xml, innerIndex, attrs);
    if (innerIndex === -1) return Option.none();
  }
};

/**
 * Read the attribute `name="value"` at `innerIndex` into `attrs`: the index past it,
 * or -1 for anything {@link fastStartTag} leaves to the parser.
 */
const fastAttribute = (xml: string, innerIndex: number, attrs: Record<string, string>): number => {
  const nameEnd = fastNameEnd(xml, innerIndex);
  const quote = xml.charCodeAt(nameEnd + 1);
  if (nameEnd === -1 || xml.charCodeAt(nameEnd) !== 61 || (quote !== 34 && quote !== 39)) return -1;
  const close = xml.indexOf(quote === 34 ? '"' : "'", nameEnd + 2);
  const name = xml.slice(innerIndex, nameEnd);
  if (
    close === -1 ||
    name === "xmlns" ||
    Object.hasOwn(attrs, name) ||
    !isPlainValue(xml, nameEnd + 2, close)
  )
    return -1;
  attrs[name] = unescapeXml(xml.slice(nameEnd + 2, close));
  return close + 1;
};

/** The fast scan's open elements, the outermost first. */
interface FastScan {
  readonly stack: Array<MutableElement>;
  p: number;
}

/**
 * Take the markup at `lt` (a `<`) into the scan: a closing tag closes the
 * open element it names, a start tag opens (or, empty, adds) a child of it.
 * False for markup the scanner leaves to the parser: a comment, CDATA, a
 * processing instruction, a prefixed or unusual name, a mismatched tag.
 */
const fastTag = (xml: string, lt: number, scan: FastScan, ns: string): boolean => {
  const top = scan.stack.at(-1);
  if (top === undefined) return false;
  if (xml.charCodeAt(lt + 1) === 47) {
    const nameEnd = fastNameEnd(xml, lt + 2);
    if (nameEnd === -1 || xml.charCodeAt(nameEnd) !== 62) return false;
    if (xml.slice(lt + 2, nameEnd) !== top.name) return false;
    scan.stack.pop();
    scan.p = nameEnd + 1;
    return true;
  }
  const nameEnd = fastNameEnd(xml, lt + 1);
  const tag = nameEnd === -1 ? Option.none<FastTag>() : fastStartTag(xml, nameEnd);
  if (Option.isNone(tag)) return false;
  const el: MutableElement = {
    name: xml.slice(lt + 1, nameEnd),
    ns,
    attrs: tag.value.attrs,
    children: [],
    text: "",
  };
  top.children.push(el);
  if (!tag.value.empty) scan.stack.push(el);
  scan.p = tag.value.end;
  return true;
};

/**
 * The content of `outer` from `from` to its closing tag, read by a scanner
 * for simple markup: elements with plain names (no prefix) in `outer`'s
 * namespace, attributes with plain names, and text, as the parser would build
 * them. None at anything else, for the parser to judge. The index past the
 * closing tag when it succeeds.
 */
const fastContent = (xml: string, from: number, outer: MutableElement): Option.Option<number> => {
  const scan: FastScan = { stack: [outer], p: from };
  // oxlint-disable-next-line effect/imperative-loops -- once per tag of a large part (bench/xlsx.bench.ts)
  while (Array.isReadonlyArrayNonEmpty(scan.stack)) {
    const lt = xml.indexOf("<", scan.p);
    const top = scan.stack.at(-1);
    if (lt === -1 || top === undefined) return Option.none();
    if (lt > scan.p) top.text += unescapeXml(xml.slice(scan.p, lt));
    if (!fastTag(xml, lt, scan, outer.ns)) return Option.none();
  }
  return Option.some(scan.p);
};

/**
 * {@link parseXmlResult} with the content of the first `<name>` element read
 * by {@link fastContent}: the parser reads the document with that content cut
 * out (so the rest is checked as before), and the scanned content is put back
 * into its element. None when the scanner cannot read it, or the cut document
 * does not parse, for the parser to read the whole document instead.
 */
const parseWithFastContent = (
  xml: string,
  name: string,
): Option.Option<Result.Result<XmlElement, ParseError.ParseError<string>>> =>
  Option.map(
    cutAndParse(xml, name, (source, from) => {
      const outer: MutableElement = { name, ns: "", attrs: {}, children: [], text: "" };
      return Option.map(fastContent(source, from, outer), (end) => ({ end, value: outer }));
    }),
    ({ root, target, value: outer }) => {
      setNamespace(outer.children, target.ns);
      target.children = outer.children;
      target.text = outer.text;
      return Result.succeed(root);
    },
  );

/** A content scanner's reading of an element's content: the index past its closing tag, and what it read. */
export interface ScannedContent<A> {
  readonly end: number;
  readonly value: A;
}

/** A document read with one element's content cut out, that element (left empty), and what the scanner read of its content. */
export interface ParsedWithScan<A> {
  readonly root: XmlElement;
  readonly target: XmlElement;
  readonly value: A;
}

/**
 * Read a document whose first `<name>` element's content is read by `scan`
 * (from the index past its start tag to the index past its closing tag), and
 * the rest by the parser, with that content cut out. The cut element comes
 * back empty, beside what `scan` read; a caller checks it is where it expects
 * the content (a direct child of the root, say). None when there is no such
 * element, a comment, CDATA or declaration comes before it, `scan` gives up,
 * or the cut document does not parse, for the caller to parse the whole
 * document instead (so every tree and error is the parser's).
 */
export const parseWithScannedContent: <A>(
  xml: string,
  name: string,
  scan: (xml: string, from: number) => Option.Option<ScannedContent<A>>,
) => Option.Option<ParsedWithScan<A>> = (xml, name, scan) => cutAndParse(xml, name, scan);

// What the scanners do not model of the strict tokenizer is looked for once
// over the content they read, as they run once per cell; content with any of
// it goes to the tokenizer, so the tree and every error are its own.

/** A character XML forbids, or a carriage return (line ends are normalized). */
// oxlint-disable-next-line no-control-regex -- the control characters XML forbids are exactly what it looks for
const CONTROL = /[\0-\x08\x0B\x0C\x0E-\x1F\r\uFFFE\uFFFF]/g;

/** An `&` that starts neither a predefined entity nor a character reference. */
const BAD_REFERENCE = /&(?!(?:lt|gt|amp|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)/g;

/** A numeric character reference, its digits captured (after `x` for hexadecimal). */
const CHAR_REF = /&#(x?)([0-9a-fA-F]+);/g;

/** Whether `code` is a character XML 1.0 allows (its `Char` production). */
const isXmlChar = (code: number): boolean =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

/** Whether `content` holds a reference to a character XML forbids. */
const hasForbiddenReference = (content: string): boolean =>
  Array.fromIterable(content.matchAll(CHAR_REF)).some(
    ([, hex, digits = ""]) => !isXmlChar(Number.parseInt(digits, hex === "x" ? 16 : 10)),
  );

/** Whether `pattern` (global) matches between `from` and `end`, without a copy of a large part. */
const matchesWithin = (pattern: RegExp, xml: string, from: number, end: number): boolean => {
  pattern.lastIndex = from;
  const found = pattern.exec(xml);
  return found !== null && found.index < end;
};

/** Whether `needle` occurs between `from` and `end`. */
const occursWithin = (needle: string, xml: string, from: number, end: number): boolean => {
  const at = xml.indexOf(needle, from);
  return at !== -1 && at < end;
};

/** Whether the content from `from` to `end` holds anything the scanners do not model. */
const hasUnmodelled = (xml: string, from: number, end: number): boolean =>
  matchesWithin(CONTROL, xml, from, end) ||
  occursWithin("]]>", xml, from, end) ||
  (occursWithin("&", xml, from, end) &&
    (matchesWithin(BAD_REFERENCE, xml, from, end) ||
      (occursWithin("&#", xml, from, end) && hasForbiddenReference(xml.slice(from, end)))));

/**
 * Whether the tokenizer reads the attribute value from `start` to `end` as it
 * is written: no `<` (forbidden), and no tab or line feed (read as a space).
 */
export const isPlainValue = (xml: string, start: number, end: number): boolean => {
  // oxlint-disable-next-line effect/imperative-loops -- a character scan, once per attribute of a large part
  for (let index = start; index < end; index++) {
    const code = xml.charCodeAt(index);
    if (code === 60 || code === 9 || code === 10) return false;
  }
  return true;
};

/** {@link parseWithScannedContent}, giving the cut element as the mutable element it is. */
const cutAndParse = <A>(
  xml: string,
  name: string,
  scan: (xml: string, from: number) => Option.Option<ScannedContent<A>>,
): Option.Option<{
  readonly root: XmlElement;
  readonly target: MutableElement;
  readonly value: A;
}> => {
  const start = xml.indexOf(`<${name}`);
  // a comment, CDATA or declaration before it could hide or fake the tag
  if (start === -1 || xml.lastIndexOf("<!", start) !== -1) return Option.none();
  const tag = fastStartTag(xml, start + 1 + name.length);
  if (Option.isNone(tag) || tag.value.empty) return Option.none();
  const scanned = scan(xml, tag.value.end);
  if (Option.isNone(scanned) || hasUnmodelled(xml, tag.value.end, scanned.value.end))
    return Option.none();
  const closeStart = scanned.value.end - name.length - 3;
  const tree = buildTree(xml.slice(0, tag.value.end) + xml.slice(closeStart));
  if (Result.isFailure(tree)) return Option.none();
  const root = tree.success;
  const found = firstNamed(root, name);
  if (Option.isNone(found)) return Option.none();
  const target = found.value;
  // the cut element must be the one scanned: in the namespace the scan gave
  // its children, and still empty
  if (target.ns === NS_MCE || Array.isReadonlyArrayNonEmpty(target.children) || target.text !== "")
    return Option.none();
  return Option.some({ root, target, value: scanned.value.value });
};

/** Give scanned elements, and every element within them, the namespace `ns`. */
const setNamespace = (elements: ReadonlyArray<MutableElement>, ns: string): void => {
  const todo = [...elements];
  // oxlint-disable-next-line effect/imperative-loops -- an explicit-stack walk: a deep tree stays off the call stack
  for (let el = todo.pop(); el !== undefined; el = todo.pop()) {
    el.ns = ns;
    todo.push(...el.children);
  }
};

/** The first element named `name` in document order (a pre-order walk, without recursion). */
const firstNamed = (root: MutableElement, name: string): Option.Option<MutableElement> => {
  const todo: Array<MutableElement> = [root];
  // oxlint-disable-next-line effect/imperative-loops -- an explicit-stack walk: a deep tree stays off the call stack
  for (let el = todo.pop(); el !== undefined; el = todo.pop()) {
    if (el.name === name) return Option.some(el);
    // children pushed last first, so the walk is in document order
    todo.push(...Array.reverse(el.children));
  }
  return Option.none();
};

/**
 * Parse an XML document and return its root element.
 * Throws a positioned `ParseError` on malformed input.
 */
export const parseXml = (xml: string): XmlElement => {
  const result = parseXmlResult(xml);
  if (Result.isSuccess(result)) return result.success;
  throw result.failure;
};

// ============================================================================
// Element queries
// ============================================================================

/** Find the first direct child with the given local name */
export const findChild = (element: XmlElement, name: string): XmlElement | undefined =>
  element.children.find((child) => child.name === name);

/** Find all direct children with the given local name */
export const findChildren = (element: XmlElement, name: string): ReadonlyArray<XmlElement> =>
  element.children.filter((child) => child.name === name);

/** Find all descendants with the given local name (depth-first, document order) */
export const findAll = (element: XmlElement, name: string): ReadonlyArray<XmlElement> => {
  const results: XmlElement[] = [];
  const stack: XmlElement[] = element.children.toReversed();
  while (Array.isReadonlyArrayNonEmpty(stack)) {
    const el = stack.pop()!;
    if (el.name === name) results.push(el);
    for (let count = el.children.length - 1; count >= 0; count--) stack.push(el.children[count]!);
  }
  return results;
};

/**
 * Get an attribute value, matching with or without a namespace prefix. When
 * several prefixed attributes share the local name (`w:val` and `w14:val`),
 * the one in the element's own namespace wins.
 */
export const getAttr = (element: XmlElement, name: string): string | undefined => {
  if (name in element.attrs) {
    return element.attrs[name];
  }
  // Fall back to prefix-insensitive lookup (e.g. "id" matches "r:id")
  const matches = Object.keys(element.attrs).filter((key) => localName(key) === name);
  if (matches.length > 1) {
    const scope = elementScopes.get(element);
    const own = matches.find((key) => scope?.get(prefixOf(key)) === element.ns);
    if (own !== undefined) return element.attrs[own];
  }
  return Array.isReadonlyArrayNonEmpty(matches) ? element.attrs[matches[0]] : undefined;
};
