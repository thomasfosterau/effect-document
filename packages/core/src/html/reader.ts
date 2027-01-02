/**
 * The HTML reader. effect-xml builds the tree a browser would, whatever the
 * markup, and this turns it into a document: elements that say what something
 * is become nodes, and the ones that only lay it out give way to what is in them.
 */

import type { HtmlElement, HtmlNode } from "@thomasfosterau/effect-xml/Html";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  Attributes,
  AttrValue,
  type Block,
  BlockQuote,
  BulletList,
  Code,
  CodeBlock,
  DEFAULT_MAX_NESTING_DEPTH,
  DefinitionItem,
  DefinitionList,
  Div,
  document,
  Figure,
  Header,
  HorizontalRule,
  Image,
  type Inline,
  LineBlock,
  LineBreak,
  Link,
  Note,
  OrderedList,
  Para,
  Plain,
  Quoted,
  RawBlock,
  RawInline,
  Span,
  str,
} from "../schema/index.ts";
import { type Doc, trustAs } from "../profile/index.ts";
import {
  type Content,
  DocumentParseError,
  limitNestingDepth,
  logDiagnostics,
  makeReader,
  type Reader,
} from "../io/index.ts";
import { MediaBag, pictureContent } from "../io/pictures.ts";
import { checked, limitSetting, settingOr } from "../io/settings.ts";
import { skippedContent } from "../io/skipped.ts";
import { decodeData, JSON_ATTRIBUTE, keyOf } from "./attributes.ts";
import { Line } from "./inlines.ts";
import { Html, type HtmlFeature } from "./profile.ts";
import { styleOf, stylesOf } from "./styles.ts";
import { exceeded, parsePage } from "./parse.ts";
import { metaOf } from "./meta.ts";
import { mathOf } from "./equations.ts";
import { numberingOf } from "./lists.ts";
import {
  asItIs,
  CODES,
  isElement,
  isHidden,
  isMark,
  isPreserving,
  languageOf,
  lookingLike,
  nonEmpty,
  SKIPPED,
  textOf,
  type Wrap,
  wrapping,
  WRAPS,
} from "./elements.ts";
import { type CellContent, tableOf } from "./tables.ts";
import {
  addressOf,
  attributeValue,
  hasClass,
  isHtml,
  isNoteSection,
  Page,
  wordsIn,
} from "./tree.ts";

/** Options for the HTML reader. */
export const HtmlReaderOptions = Schema.Struct({
  /** The deepest nesting read; a deeper document fails with a `"LimitExceeded"` error. Default 128. */
  maxDepth: limitSetting,
  /**
   * How many elements a page may gain by notes that are referred to more than
   * once, as each reference has the note's text. Default 1,000,000.
   */
  maxRepeated: limitSetting,
});
export type HtmlReaderOptions = typeof HtmlReaderOptions.Type;

const DEFAULT_MAX_REPEATED = 1_000_000;

// ============================================================================
// The page
// ============================================================================

/** Where blocks are read to: the line of text that is being read, which the next block ends. */
interface Flow {
  readonly out: Array<Block>;
  line: Line;
  /** What the text here is: a paragraph, or text in an element that says nothing of it. */
  readonly isPara: boolean;
}

/** Each run of texts as one. */
const joined = (pieces: ReadonlyArray<Inline | string>): ReadonlyArray<Inline | string> => {
  const out: Array<Inline | string> = [];
  let text = "";
  for (const piece of pieces) {
    if (Predicate.isString(piece)) {
      text += piece;
      continue;
    }
    if (text !== "") out.push(text);
    text = "";
    out.push(piece);
  }
  if (text !== "") out.push(text);
  return out;
};

const isCaption = (node: HtmlNode): boolean => isElement(node) && node.name === "figcaption";

/** An item of a definition list, as it is read. */
interface Definition {
  readonly term: Array<Inline>;
  readonly definitions: Array<ReadonlyArray<Block>>;
}

class PageReader {
  private readonly page: Page;
  private readonly settings: PageSettings;
  readonly skipped: Array<string> = [];
  /** What the elements around a block make of its text. */
  private wraps: ReadonlyArray<Wrap> = [];
  /** Whether spaces are kept as they are. */
  private isExact = false;
  /** The notes that are being read, and the ones that have been. */
  private readonly within = new Set<HtmlElement>();
  private readonly used = new Set<HtmlElement>();
  private repeated = 0;

  constructor(page: Page, settings: PageSettings) {
    this.page = page;
    this.settings = settings;
  }

  // -- attributes ------------------------------------------------------------

  /** The attributes of a node, but for the classes and keys it has a field for. */
  private attributes(
    el: HtmlElement,
    isOwnClass: (name: string) => boolean = () => false,
  ): Option.Option<Attributes> {
    const classes = wordsIn(el, "class").filter((name) => !isOwnClass(name));
    const data: Record<string, AttrValue> = {};
    // a link the writer could not make one
    const kind = el.attributes.some(({ name }) => name === "data-href") ? "a" : el.name;
    for (const { name, value } of el.attributes) {
      const key = keyOf(kind, name);
      if (key !== "") data[key] = value;
      else if (name === JSON_ATTRIBUTE) Object.assign(data, decodeData(value));
    }
    const attributes = Attributes.make({
      id: nonEmpty(attributeValue(el, "id")),
      classes: Option.liftPredicate(classes, Array.isReadonlyArrayNonEmpty),
      data: Option.liftPredicate(data, (found) => !Record.isEmptyRecord(found)),
    });
    return Option.liftPredicate(
      attributes,
      ({ id, classes: names, data: found }) =>
        Option.isSome(id) || Option.isSome(names) || Option.isSome(found),
    );
  }

  /** The id of an element whose node has none, if a link goes to it. */
  private target(el: HtmlElement): Option.Option<Attributes> {
    const id = attributeValue(el, "id");
    return id !== "" && this.page.linked.has(id)
      ? Option.some(Attributes.make({ id: Option.some(id) }))
      : Option.none();
  }

  private skip(kind: string): void {
    if (kind !== "") this.skipped.push(kind);
  }

  // -- inlines ---------------------------------------------------------------

  /** What is on the line, in what the elements around it make of it. */
  private finish(line: Line): ReadonlyArray<Inline> {
    const content = line.take();
    return Array.isReadonlyArrayEmpty(content)
      ? content
      : this.wraps.reduceRight((inside, wrap) => wrap(inside), content);
  }

  /** The content of an element that holds text only: of blocks in it, each is on a line of its own. */
  private inlines(nodes: ReadonlyArray<HtmlNode>): ReadonlyArray<Inline> {
    const line = new Line();
    this.inlinesInto(nodes, line);
    return this.finish(line);
  }

  private inlinesInto(nodes: ReadonlyArray<HtmlNode>, line: Line): void {
    for (const node of nodes) {
      if (Predicate.isTagged(node, "HtmlText")) this.text(node.data, line);
      else if (isElement(node)) {
        const isBlock = this.page.isBlock(node);
        if (isBlock) line.text(" ");
        this.inline(node, line);
        if (isBlock) line.text(" ");
      }
    }
  }

  private text(data: string, line: Line): void {
    if (this.isExact) line.exact(data);
    else line.text(data);
  }

  /** The inlines of an element, as it makes nodes of them. */
  private wrapped(el: HtmlElement, wrap: Wrap, line: Line): void {
    const inner = new Line(line);
    const isExact = this.isExact;
    this.isExact = isExact || isPreserving(el);
    this.inlinesInto(el.children, inner);
    this.isExact = isExact;
    line.nest(inner, wrap);
  }

  private inline(el: HtmlElement, line: Line): void {
    if (this.special(el, line)) return;
    if (el.name === "br") line.push(new LineBreak());
    else if (el.name === "wbr") line.text("\u200b");
    else if (el.name === "img") this.image(el, line);
    else if (HashSet.has(CODES, el.name)) this.code(el, line);
    else if (el.name === "rt") {
      line.text("(");
      this.wrapped(el, asItIs, line);
      line.text(")");
    } else this.wrapped(el, this.wrapOf(el), line);
  }

  /** An element that is no text of its own: a note, an equation, or something left out. Whether it is one. */
  private special(el: HtmlElement, line: Line): boolean {
    const isLeftOut = this.leaveOut(el) || this.page.isBacklink(el);
    return isLeftOut || this.note(el, line) || this.equation(el, line) || this.control(el, line);
  }

  /** Whether an element is left out, which is then noted. */
  private leaveOut(el: HtmlElement): boolean {
    if (isHidden(el)) {
      this.skip("hidden elements");
      return true;
    }
    if (el.namespace === "svg") {
      this.skip("drawings");
      return true;
    }
    if (el.name === "template" && attributeValue(el, "data-raw") !== "") return false;
    const kind = isHtml(el) ? HashMap.get(SKIPPED, el.name) : Option.none<string>();
    if (Option.isSome(kind)) this.skip(kind.value);
    return Option.isSome(kind);
  }

  /** A check box, which is the character of one, or another control, which is left out. */
  private control(el: HtmlElement, line: Line): boolean {
    if (el.name === "template") {
      line.push(
        new RawInline({ format: attributeValue(el, "data-format"), text: this.rawText(el) }),
      );
      return true;
    }
    if (el.name !== "input") return false;
    const type = attributeValue(el, "type").toLowerCase();
    if (type === "checkbox")
      line.text(el.attributes.some(({ name }) => name === "checked") ? "☒" : "☐");
    else if (type !== "hidden") this.skip("form controls");
    return true;
  }

  private rawText(el: HtmlElement): string {
    return Option.match(el.content, {
      onNone: () => "",
      onSome: ({ children }) =>
        children.map((node) => (Predicate.isTagged(node, "HtmlText") ? node.data : "")).join(""),
    });
  }

  /** What an element makes of its text: its own node, in the looks that its style gives. */
  private wrapOf(el: HtmlElement): Wrap {
    return lookingLike(el, () => this.ownWrap(el));
  }

  private ownWrap(el: HtmlElement): Wrap {
    const known = HashMap.get(WRAPS, el.name);
    if (Option.isSome(known)) return known.value;
    if (el.name === "q")
      return wrapping(
        (content) =>
          new Quoted({ quoteType: hasClass(el, "single") ? "single" : "double", content }),
      );
    const url = addressOf(el);
    const isLink = el.attributes.some(({ name }) => name === "href" || name === "data-href");
    if (isLink) return (content) => [this.link(el, url, content)];
    const attr = this.spanAttributes(el);
    return Option.isNone(attr) ? asItIs : (content) => [new Span({ attr, content })];
  }

  private link(el: HtmlElement, url: string, content: ReadonlyArray<Inline>): Inline {
    return new Link({
      attr: this.attributes(el),
      content,
      target: { url, title: nonEmpty(attributeValue(el, "title")) },
    });
  }

  /** The attributes that make a `Span` of an element: any of a `span` or `mark`, and only the id of another. */
  private spanAttributes(el: HtmlElement): Option.Option<Attributes> {
    if (el.name === "a") {
      const name = attributeValue(el, "id") || attributeValue(el, "name");
      return Option.map(nonEmpty(name), (id) => Attributes.make({ id: Option.some(id) }));
    }
    if (el.name === "mark") {
      const attr = Option.getOrElse(this.attributes(el), () => Attributes.make({}));
      const classes = Option.getOrElse(attr.classes, (): ReadonlyArray<string> => []);
      return Option.some(
        Attributes.make({ ...attr, classes: Option.some(Array.dedupe(["mark", ...classes])) }),
      );
    }
    if (el.name === "span") return this.attributes(el, (name) => name === "smallcaps");
    if (el.name === "abbr" && attributeValue(el, "title") !== "") return this.attributes(el);
    return this.target(el);
  }

  /** Code. What is in it that is more than text, such as a link, has the code in it. */
  private code(el: HtmlElement, line: Line): void {
    const own = el.name === "code" ? [] : [el.name];
    const given = this.attributes(el);
    const classes = Option.getOrElse(
      Option.flatMap(given, (found) => found.classes),
      (): ReadonlyArray<string> => [],
    );
    const attr = Array.isReadonlyArrayEmpty(own)
      ? given
      : Option.some(
          Attributes.make({
            ...Option.getOrElse(given, () => Attributes.make({})),
            classes: Option.some(Array.appendAll(own, classes)),
          }),
        );
    const isExact = this.isExact || isPreserving(el);
    const nodesOf = (pieces: ReadonlyArray<Inline | string>): ReadonlyArray<Inline> =>
      pieces.map((piece) =>
        Predicate.isString(piece)
          ? new Code({ attr, text: isExact ? piece : piece.replaceAll(/[ \t\n\f\r]+/g, " ") })
          : piece,
      );
    nodesOf(this.codePieces(el, nodesOf)).forEach((inline) => line.push(inline));
  }

  /** The text of code, and what else is in it. */
  private codePieces(
    parent: HtmlElement,
    nodesOf: (pieces: ReadonlyArray<Inline | string>) => ReadonlyArray<Inline>,
  ): ReadonlyArray<Inline | string> {
    return joined(
      parent.children.flatMap((node): ReadonlyArray<Inline | string> => {
        if (Predicate.isTagged(node, "HtmlText")) return [node.data];
        if (!isElement(node)) return [];
        if (node.name === "br") return ["\n"];
        const inner = new Line();
        if (node.name === "img") this.image(node, inner);
        else if (!this.special(node, inner)) {
          const inside = this.codePieces(node, nodesOf);
          return isMark(node) ? this.wrapOf(node)(nodesOf(inside)) : inside;
        }
        return inner.take();
      }),
    );
  }

  /** An image: a file that is in its address goes in the media bag. */
  private image(el: HtmlElement, line: Line): void {
    // what a page that loads its images late has them in
    const url = (attributeValue(el, "src") || attributeValue(el, "data-src")).trim();
    const alt = attributeValue(el, "alt");
    const styles = stylesOf(attributeValue(el, "style"));
    const sides = (["width", "height"] as const).flatMap((side) =>
      Option.toArray(
        Option.map(
          Option.filter(nonEmpty(styleOf(styles, side)), (length) =>
            /^[\d.]+(?:[a-z]+|%)$/.test(length),
          ),
          (length): readonly [string, AttrValue] => [side, length],
        ),
      ),
    );
    const own = this.attributes(el);
    const attr = Array.isReadonlyArrayEmpty(sides)
      ? own
      : Option.some(
          Attributes.make({
            ...Option.getOrElse(own, () => Attributes.make({})),
            data: Option.some({
              ...Option.getOrElse(
                Option.flatMap(own, ({ data }) => data),
                () => ({}),
              ),
              ...Object.fromEntries(sides),
            }),
          }),
        );
    line.push(
      new Image({
        attr,
        alt: alt === "" ? [] : [str(alt)],
        target: { url: this.file(url), title: nonEmpty(attributeValue(el, "title")) },
      }),
    );
  }

  /** The address of a picture, in the document's media bag if it is the file itself. */
  private file(url: string): string {
    const found = url.startsWith("data:") ? pictureContent({}, url) : Option.none();
    return Option.isSome(found) && Predicate.isTagged(found.value, "File")
      ? this.settings.media.add(found.value.resource)
      : url;
  }

  // -- equations -------------------------------------------------------------

  /** An equation, or the text there is instead if it is empty. Whether the element is one. */
  private equation(el: HtmlElement, line: Line): boolean {
    const found = mathOf(el, this.page.isBlock(el));
    if (Option.isSome(found)) line.push(found.value);
    else if (el.namespace === "mathml") {
      line.text(attributeValue(el, "alttext") || textOf(el));
    }
    return Option.isSome(found) || el.namespace === "mathml";
  }

  // -- notes -----------------------------------------------------------------

  /** A reference to a note, which is the note itself. Whether the element is one. */
  private note(el: HtmlElement, line: Line): boolean {
    const found = this.page.noteAt(el);
    if (Option.isNone(found)) return false;
    const { el: text, size } = found.value;
    // a note that refers to itself
    if (this.within.has(text)) return true;
    if (this.within.size >= this.settings.maxDepth)
      throw exceeded(
        this.settings.format,
        `Notes are nested deeper than ${this.settings.maxDepth} levels (maxDepth)`,
      );
    if (this.used.has(text)) this.repeat(size);
    this.used.add(text);
    this.within.add(text);
    const wraps = this.wraps;
    this.wraps = [];
    const content = this.blocks(text.children);
    this.wraps = wraps;
    this.within.delete(text);
    line.push(new Note({ content }));
    return true;
  }

  private repeat(size: number): void {
    this.repeated += size;
    if (this.repeated > this.settings.maxRepeated)
      throw exceeded(
        this.settings.format,
        `Notes repeat more than ${this.settings.maxRepeated} elements (maxRepeated)`,
      );
  }

  // -- blocks ----------------------------------------------------------------

  /** The blocks of an element, its text as it is or as paragraphs. */
  blocks(nodes: ReadonlyArray<HtmlNode>, isPara = false): ReadonlyArray<Block> {
    const flow: Flow = { out: [], line: new Line(), isPara };
    this.flow(nodes, flow);
    this.endLine(flow);
    return flow.out;
  }

  private endLine(flow: Flow): void {
    const content = this.finish(flow.line);
    flow.line = new Line();
    if (Array.isReadonlyArrayNonEmpty(content))
      flow.out.push(flow.isPara ? new Para({ content }) : new Plain({ content }));
  }

  private flow(nodes: ReadonlyArray<HtmlNode>, flow: Flow): void {
    for (const node of nodes) {
      if (Predicate.isTagged(node, "HtmlText")) this.text(node.data, flow.line);
      else if (isElement(node)) {
        if (node.name === "template" && attributeValue(node, "data-raw") === "block") {
          this.endLine(flow);
          flow.out.push(
            new RawBlock({ format: attributeValue(node, "data-format"), text: this.rawText(node) }),
          );
        } else if (!this.page.isBlock(node)) this.inline(node, flow.line);
        else if (!this.leaveOut(node)) this.block(node, flow);
      }
    }
  }

  /** A block, or an element with blocks in it, whose text is then in what the element makes of it. */
  private block(el: HtmlElement, flow: Flow): void {
    this.endLine(flow);
    const read = HashMap.get(BLOCK_READERS, isHtml(el) ? el.name : "");
    if (Option.isSome(read)) {
      for (const block of read.value(this, el)) flow.out.push(block);
      return;
    }
    const [wraps, isExact] = [this.wraps, this.isExact];
    this.isExact = isExact || isPreserving(el);
    const isText =
      !isHtml(el) || HashMap.has(WRAPS, el.name) || /^(?:a|q|span|font|mark)$/.test(el.name);
    if (isText) this.wraps = [...wraps, this.wrapOf(el)];
    this.flow(el.children, flow);
    this.endLine(flow);
    this.wraps = wraps;
    this.isExact = isExact;
  }

  /** Blocks in a `Div` with the id of their element, if a link goes there. */
  private targeted(el: HtmlElement, content: ReadonlyArray<Block>): ReadonlyArray<Block> {
    const attr = this.target(el);
    return Option.isNone(attr) ? content : [new Div({ attr, content })];
  }

  para(el: HtmlElement): ReadonlyArray<Block> {
    const attr = this.target(el);
    if (Option.isNone(attr)) return this.blocks(el.children, true);
    const wraps = this.wraps;
    this.wraps = [...wraps, (content) => [new Span({ attr, content })]];
    const blocks = this.blocks(el.children, true);
    this.wraps = wraps;
    return blocks;
  }

  header(el: HtmlElement, level: number): ReadonlyArray<Block> {
    return [new Header({ level, attr: this.attributes(el), content: this.inlines(el.children) })];
  }

  quote(el: HtmlElement): ReadonlyArray<Block> {
    return this.targeted(el, [new BlockQuote({ content: this.blocks(el.children) })]);
  }

  /** A `div` or `section`: one that is a part of the page's own making gives way to what is in it. */
  div(el: HtmlElement): ReadonlyArray<Block> {
    if (isNoteSection(el)) return this.unreferred(el);
    if (this.page.isReferred(el)) return [];
    if (hasClass(el, "line-block")) return [this.lineBlock(el)];
    const attr = this.attributes(el);
    const content = this.blocks(el.children);
    // Pandoc's own around highlighted code
    const isCode = hasClass(el, "sourceCode") && content.length === 1;
    if (isCode && content.every(Predicate.isTagged("CodeBlock"))) return content;
    return [new Div({ attr, content })];
  }

  /** What is in a section of notes that nothing refers to. */
  private unreferred(el: HtmlElement): ReadonlyArray<Block> {
    return this.blocks(el.children.filter((node) => !isElement(node) || node.name !== "hr"));
  }

  aside(el: HtmlElement): ReadonlyArray<Block> {
    if (this.page.isReferred(el)) return [];
    return isNoteSection(el) ? this.unreferred(el) : this.targeted(el, this.blocks(el.children));
  }

  /** Lines each in a `div`, or ended by breaks, as Pandoc writes them. */
  private lineBlock(el: HtmlElement): Block {
    const rows = el.elements.filter(({ name }) => name === "div");
    if (Array.isReadonlyArrayNonEmpty(rows))
      return new LineBlock({
        lines: rows.map((row) => {
          const line = this.inlines(row.children);
          const last = line.at(-1);
          // it only gives the line its height
          return last !== undefined && Predicate.isTagged(last, "LineBreak")
            ? line.slice(0, -1)
            : line;
        }),
      });
    const lines: Array<Array<Inline>> = [[]];
    for (const inline of this.inlines(el.children)) {
      if (Predicate.isTagged(inline, "LineBreak")) lines.push([]);
      else lines.at(-1)?.push(inline);
    }
    return new LineBlock({ lines });
  }

  /** The items of a list. What is beside them belongs to the one before it. */
  private items(el: HtmlElement): ReadonlyArray<ReadonlyArray<Block>> {
    const items: Array<Array<Block>> = [];
    for (const node of el.children) {
      if (isElement(node) && node.name === "li") {
        if (!this.page.isReferred(node) && !this.leaveOut(node))
          items.push([...this.targeted(node, this.blocks(node.children))]);
        continue;
      }
      const beside = this.blocks([node]);
      const last = items.at(-1);
      if (last !== undefined) for (const block of beside) last.push(block);
      else if (Array.isReadonlyArrayNonEmpty(beside)) items.push([...beside]);
    }
    return items;
  }

  bulletList(el: HtmlElement): ReadonlyArray<Block> {
    const items = this.items(el);
    return Array.isReadonlyArrayEmpty(items)
      ? []
      : [new BulletList({ attr: this.attributes(el), items })];
  }

  orderedList(el: HtmlElement): ReadonlyArray<Block> {
    const items = this.items(el);
    if (Array.isReadonlyArrayEmpty(items)) return [];
    return [
      new OrderedList({
        attr: this.attributes(el),
        ...numberingOf(el),
        items,
      }),
    ];
  }

  /** A definition list. Terms right after one another share what follows. */
  definitionList(el: HtmlElement): ReadonlyArray<Block> {
    const items: Array<Definition> = [];
    // its items may be in groups, each in a `div`
    for (const node of el.children) {
      const isGroup = isElement(node) && node.name === "div" && !isHidden(node);
      if (isGroup) {
        const group: Array<Definition> = [];
        for (const child of node.children) this.definition(child, group);
        for (const item of group) items.push(item);
      } else this.definition(node, items);
    }
    return Array.isReadonlyArrayEmpty(items)
      ? []
      : [
          new DefinitionList({
            attr: this.attributes(el),
            items: items.map((item) => new DefinitionItem(item)),
          }),
        ];
  }

  /** What a part of a definition list adds to its items. Anything but a term is a definition. */
  private definition(node: HtmlNode, items: Array<Definition>): void {
    if (isElement(node) && node.name === "dt") {
      this.term(node, items);
      return;
    }
    const isDefinition = isElement(node) && node.name === "dd" && !isHidden(node);
    const content = this.blocks([node]);
    if (!isDefinition && Array.isReadonlyArrayEmpty(content)) return;
    const definition = isDefinition ? this.targeted(node, content) : content;
    const last = items.at(-1);
    if (last === undefined) items.push({ term: [], definitions: [definition] });
    else last.definitions.push(definition);
  }

  private term(el: HtmlElement, items: Array<Definition>): void {
    const attr = this.target(el);
    const content = this.inlines(el.children);
    const term = Option.isNone(attr) ? content : [new Span({ attr, content })];
    const last = items.at(-1);
    if (last === undefined || Array.isReadonlyArrayNonEmpty(last.definitions))
      items.push({ term: [...term], definitions: [] });
    else {
      last.term.push(new LineBreak());
      for (const inline of term) last.term.push(inline);
    }
  }

  codeBlock(el: HtmlElement): ReadonlyArray<Block> {
    const inner = Option.filter(
      Option.fromUndefinedOr(el.elements[0]),
      ({ name }) => name === "code" && el.elements.length === 1,
    );
    const classes = Option.match(inner, {
      onNone: () => [],
      onSome: (code) => wordsIn(code, "class"),
    });
    const own = wordsIn(el, "class");
    // Pandoc has the language right after a class of its own
    const highlighted = own.includes("sourceCode")
      ? Array.findFirst(own, (name) => name !== "sourceCode")
      : Option.none<string>();
    const language = languageOf([...classes, ...own]).pipe(Option.orElse(() => highlighted));
    return [
      new CodeBlock({
        attr: this.attributes(
          el,
          (name) =>
            /^lang(?:uage)?-/.test(name) ||
            name === "sourceCode" ||
            Option.contains(highlighted, name),
        ),
        language,
        // the last line ends like the others, and no line follows
        text: textOf(el).replace(/\n$/, ""),
      }),
    ];
  }

  figure(el: HtmlElement): ReadonlyArray<Block> {
    return [
      new Figure({
        attr: this.attributes(el),
        caption: el.childElements("figcaption").flatMap((caption) => this.blocks(caption.children)),
        content: this.blocks(el.children.filter((node) => !isCaption(node))),
      }),
    ];
  }

  table(el: HtmlElement): ReadonlyArray<Block> {
    const cell = (found: HtmlElement): CellContent => ({
      attr: this.attributes(found),
      content: this.blocks(found.children),
    });
    return [
      tableOf(
        el,
        this.attributes(el),
        el.childElements("caption").flatMap((caption) => this.inlines(caption.children)),
        cell,
      ),
    ];
  }
}

/** How each block is read; any other element gives way to what is in it. */
const BLOCK_READERS = HashMap.fromIterable<
  string,
  (reader: PageReader, el: HtmlElement) => ReadonlyArray<Block>
>([
  ["p", (reader, el) => reader.para(el)],
  ["summary", (reader, el) => reader.para(el)],
  ["legend", (reader, el) => reader.para(el)],
  ["h1", (reader, el) => reader.header(el, 1)],
  ["h2", (reader, el) => reader.header(el, 2)],
  ["h3", (reader, el) => reader.header(el, 3)],
  ["h4", (reader, el) => reader.header(el, 4)],
  ["h5", (reader, el) => reader.header(el, 5)],
  ["h6", (reader, el) => reader.header(el, 6)],
  ["blockquote", (reader, el) => reader.quote(el)],
  ["div", (reader, el) => reader.div(el)],
  ["section", (reader, el) => reader.div(el)],
  ["aside", (reader, el) => reader.aside(el)],
  ["ul", (reader, el) => reader.bulletList(el)],
  ["menu", (reader, el) => reader.bulletList(el)],
  ["dir", (reader, el) => reader.bulletList(el)],
  ["ol", (reader, el) => reader.orderedList(el)],
  ["dl", (reader, el) => reader.definitionList(el)],
  ["hr", () => [new HorizontalRule()]],
  ["pre", (reader, el) => reader.codeBlock(el)],
  ["listing", (reader, el) => reader.codeBlock(el)],
  ["xmp", (reader, el) => reader.codeBlock(el)],
  ["plaintext", (reader, el) => reader.codeBlock(el)],
  ["figure", (reader, el) => reader.figure(el)],
  ["table", (reader, el) => reader.table(el)],
]);

/** How a page is read. */
interface PageSettings {
  /** The format that the page is part of, for what is reported. */
  readonly format: string;
  readonly maxDepth: number;
  readonly maxRepeated: number;
  /** Where the page's pictures go. */
  readonly media: MediaBag;
}

/** How much a reader of pages reads, by its options. */
export const pageLimits = (options: HtmlReaderOptions) => ({
  maxDepth: settingOr(options.maxDepth, DEFAULT_MAX_NESTING_DEPTH),
  maxRepeated: settingOr(options.maxRepeated, DEFAULT_MAX_REPEATED),
});

/** The blocks of a page, given its `html` element. */
export const readPage = Effect.fnUntraced(function* (root: HtmlElement, settings: PageSettings) {
  const { format } = settings;
  const { blocks, skipped } = yield* Effect.try({
    try: () => {
      const reader = new PageReader(new Page(root), settings);
      const read = root.childElements("body").flatMap((body) => reader.blocks(body.children));
      return { blocks: read, skipped: reader.skipped };
    },
    catch: (cause) =>
      cause instanceof DocumentParseError
        ? cause
        : new DocumentParseError({
            format,
            reason: `Failed to read ${format}: ${String(cause)}`,
            cause,
          }),
  });
  yield* logDiagnostics(skippedContent(format, skipped));

  return blocks;
});

/** Create an HTML Reader. */
export const makeHtmlReader = (given: HtmlReaderOptions = {}): Reader<HtmlFeature> => {
  const limits = pageLimits(checked(HtmlReaderOptions, given));
  const read = Effect.fnUntraced(function* (input: Content) {
    const root = yield* parsePage(input, limits.maxDepth, "html");
    const media = new MediaBag();
    const blocks = yield* readPage(root, { ...limits, format: "html", media });
    const doc: Doc<HtmlFeature> = trustAs(document(blocks, metaOf(root), media.resources));
    return yield* limitNestingDepth("html", doc, limits.maxDepth);
  });
  return makeReader({ format: "html", profile: Html, readStream: Option.none(), read });
};

/** An HTML reader, as a service: a program that depends on it can have one provided. */
export class HtmlReader extends Context.Service<HtmlReader, Reader<HtmlFeature>>()(
  "@thomasfosterau/effect-document/HtmlReader",
) {
  /** The HTML reader with its default options. */
  static readonly layer = Layer.sync(HtmlReader, () => makeHtmlReader());

  /** An HTML reader with `options`. */
  static readonly layerWith = (options: HtmlReaderOptions): Layer.Layer<HtmlReader> =>
    Layer.sync(HtmlReader, () => makeHtmlReader(options));
}
