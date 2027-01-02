/**
 * The HTML writer. What a document holds can't run anything in the page:
 * text and attributes are escaped, addresses that are scripts go in `data-href`
 * and raw HTML in a `template`, which shows nothing, unless `unsafe` is on.
 */

import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  type Attributes,
  AttrValue,
  type Block,
  type CodeBlock,
  type ColSpec,
  type DefinitionList,
  type Figure,
  type Image,
  type Inline,
  inlinesToText,
  type LineBlock,
  type Link,
  type Meta,
  type Note,
  type OrderedList,
  type Quoted,
  type Resources,
  type Table,
  type TableCell,
  type TableRow,
} from "../schema/index.ts";
import {
  type BlockOf,
  type Diagnostic,
  type Doc,
  type InlineOf,
  isNodeIn,
} from "../profile/index.ts";
import { logDiagnostics, makeWriter, text as textContent, type Writer } from "../io/index.ts";
import { metadataDiagnostics, metaText } from "../io/metaDates.ts";
import { type PictureContent, pictureContent } from "../io/pictures.ts";
import { checked, optionOf, setting, settingOr } from "../io/settings.ts";
import type { MathElement } from "../math/element.ts";
import { mathmlOf } from "../math/writeMathml.ts";
import { ADDRESS_ATTRIBUTE, attributeOf, encodeData, JSON_ATTRIBUTE } from "./attributes.ts";
import { META_NAMES, MATH_ENDS } from "./conventions.ts";
import { Html, type HtmlFeature } from "./profile.ts";

/** Options for the HTML writer. */
export const HtmlWriterOptions = Schema.Struct({
  /** Write the content alone, to put in a page, without the `html`, `head` and `body` around it. Default `false`. */
  fragment: setting(Schema.Boolean),
  /** A style sheet for the page. */
  css: setting(Schema.String),
  /**
   * How equations are written: as MathML, which browsers show, with their TeX
   * in it, or as TeX alone, for a script such as MathJax to show. Default `"mathml"`.
   */
  math: setting(Schema.Literals(["mathml", "tex"])),
  /**
   * Write raw HTML, `javascript:` addresses, and `style` and event attributes
   * as they are. Only for a document you trust: they can run scripts in the
   * page. Default `false`.
   */
  unsafe: setting(Schema.Boolean),
});
export type HtmlWriterOptions = typeof HtmlWriterOptions.Type;

// ============================================================================
// Text and attributes
// ============================================================================

const ESCAPES = HashMap.make(
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  // a parser takes them for a line break and for nothing
  ["\r", "&#13;"],
  ["\0", "\uFFFD"],
);

const escaping =
  (characters: RegExp) =>
  (text: string): string =>
    text.replace(characters, (character) =>
      Option.getOrElse(HashMap.get(ESCAPES, character), () => character),
    );

export const escapeText = escaping(/[&<>\r\0]/g);
const escapeValue = escaping(/[&<>"\r\0]/g);

export const attribute = (name: string, value: string): string =>
  ` ${name}="${escapeValue(value)}"`;

const optional = (name: string, value: Option.Option<string>): string =>
  Option.match(value, { onNone: () => "", onSome: (given) => attribute(name, given) });

/** Text whose spaces a browser would join or leave out. */
const PRESERVED = /[ \t\n\f\r]{2}|[\t\f\r]/;
const PRE_WRAP = ' style="white-space:pre-wrap"';

/** Addresses that run, or show a page of the document's making. */
const isUnsafeAddress = (url: string): boolean =>
  // oxlint-disable-next-line no-control-regex -- browsers pass over them in an address
  /^(?:javascript|vbscript|data):/i.test(url.replaceAll(/[\0- \u007f-\u009f]/g, ""));

/** A number of CSS pixels, or a length with a unit, as CSS. */
const cssLength = (value: string): Option.Option<string> =>
  /^\d*\.?\d+(?:in|cm|mm|pt|pc|px|%)$/.test(value) ? Option.some(value) : Option.none();

/** The markup of an equation. */
const mathml = ({ name, attrs, children, text }: MathElement): string =>
  `<${name}${Object.entries(attrs)
    .map(([key, value]) => attribute(key, value))
    .join("")}>${escapeText(text)}${children.map(mathml).join("")}</${name}>`;

/** What of an attribute's keys a caller takes itself. */
type Taken = ReadonlyArray<string>;

const encodeBase64 = Schema.encodeSync(Schema.Uint8ArrayFromBase64);

const valueText = (value: AttrValue): Option.Option<string> =>
  Option.liftPredicate(value, Predicate.isString);

/** How a document's content is written. */
interface ContentSettings {
  readonly resources: Resources;
  readonly isUnsafe: boolean;
  readonly isMathml: boolean;
  /** Where a picture is that has the address `url`, or nothing if it can't be shown. */
  readonly addressOf: (content: PictureContent, url: string) => Option.Option<string>;
}

/** A picture's file in its address. */
const inPage = (content: PictureContent, url: string): Option.Option<string> =>
  Option.some(
    Predicate.isTagged(content, "Address") || url.startsWith("data:")
      ? url
      : `data:${content.resource.mediaType};base64,${encodeBase64(content.resource.bytes)}`,
  );

class HtmlRenderer {
  private readonly settings: ContentSettings;
  private notes: Array<Note> = [];
  /** How many of the notes have their text written. */
  private written = 0;
  /** In a link, which can't have another in it. */
  private isInLink = false;
  /** Whether a browser shows nothing of a space here, at the start of a line or after another. */
  private isSpaced = true;
  missing = 0;
  raw = 0;
  addresses = 0;

  constructor(settings: ContentSettings) {
    this.settings = settings;
  }

  // -- attributes ------------------------------------------------------------

  /** The attributes of a node, `extra` classes first. */
  private attributes(
    element: string,
    attr: Option.Option<Attributes>,
    extra: ReadonlyArray<string> = [],
    taken: Taken = [],
  ): string {
    const given = Option.getOrElse(attr, (): Partial<Attributes> => ({}));
    const classes = [
      ...extra,
      ...Option.getOrElse(given.classes ?? Option.none(), (): ReadonlyArray<string> => []),
    ];
    return (
      optional("id", given.id ?? Option.none()) +
      (Array.isReadonlyArrayEmpty(classes) ? "" : attribute("class", classes.join(" "))) +
      Option.match(given.data ?? Option.none(), {
        onNone: () => "",
        onSome: (data) => this.data(element, data, taken),
      })
    );
  }

  private data(element: string, data: Readonly<Record<string, AttrValue>>, taken: Taken): string {
    const others: Record<string, AttrValue> = {};
    let out = "";
    for (const [key, value] of Object.entries(data)) {
      if (taken.includes(key)) continue;
      const text = valueText(value);
      const isScript = key === "style" || /^on[a-z]+$/.test(key);
      const name = this.settings.isUnsafe && isScript ? key : attributeOf(element, key);
      if (Option.isSome(text) && name !== "") out += attribute(name, text.value);
      else others[key] = value;
    }
    return Record.isEmptyRecord(others) ? out : out + attribute(JSON_ATTRIBUTE, encodeData(others));
  }

  // -- inlines ---------------------------------------------------------------

  private inlines(inlines: ReadonlyArray<Inline>): string {
    let out = "";
    for (const inline of inlines) if (isNodeIn(Html, inline)) out += this.inline(inline);
    return out;
  }

  /** Inlines on lines of their own, where a browser leaves out the spaces they start with. */
  private line(inlines: ReadonlyArray<Inline>): string {
    this.isSpaced = true;
    return this.inlines(inlines);
  }

  /** Text, its spaces kept where a browser would join them. */
  private text(text: string): string {
    const isJoined = this.isSpaced && text.startsWith(" ");
    this.isSpaced = text === "" ? this.isSpaced : text.endsWith(" ");
    return PRESERVED.test(text) || isJoined
      ? `<span${PRE_WRAP}>${escapeText(text)}</span>`
      : escapeText(text);
  }

  private wrapped(element: string, content: ReadonlyArray<Inline>, attributes = ""): string {
    return `<${element}${attributes}>${this.inlines(content)}</${element}>`;
  }

  /** An element with text on lines of its own. */
  private lineIn(element: string, content: ReadonlyArray<Inline>, attributes = ""): string {
    return `<${element}${attributes}>${this.line(content)}</${element}>`;
  }

  private quoted({ quoteType, content }: Quoted): string {
    return this.wrapped(
      "q",
      content,
      quoteType === "double" ? "" : " class=\"single\" style=\"quotes:'‘' '’'\"",
    );
  }

  private link({ attr, target, content }: Link): string {
    const isUnsafe = !this.settings.isUnsafe && isUnsafeAddress(target.url);
    if (isUnsafe) this.addresses += 1;
    const element = this.isInLink ? "span" : "a";
    const name = isUnsafe || this.isInLink ? ADDRESS_ATTRIBUTE : "href";
    const isOutermost = !this.isInLink;
    this.isInLink = true;
    const inside = this.inlines(content);
    if (isOutermost) this.isInLink = false;
    return `<${element}${attribute(name, target.url)}${optional("title", target.title)}${this.attributes("a", attr)}>${inside}</${element}>`;
  }

  /** An image, its file in its address. One that the media bag lacks is its alternate text. */
  private image({ attr, alt, target }: Image): string {
    const words = inlinesToText(alt);
    const address = Option.flatMap(pictureContent(this.settings.resources, target.url), (content) =>
      this.settings.addressOf(content, target.url),
    );
    if (Option.isNone(address)) {
      this.missing += 1;
      return escapeText(words);
    }
    const data = Option.getOrElse(
      Option.flatMap(attr, (given) => given.data),
      (): Readonly<Record<string, AttrValue>> => ({}),
    );
    const styles = (["width", "height"] as const).flatMap((side) => {
      const value = data[side];
      const length =
        value === undefined ? Option.none() : Option.flatMap(valueText(value), cssLength);
      return Option.toArray(Option.map(length, (given) => [side, given] as const));
    });
    const style = styles.map(([side, length]) => `${side}:${length}`).join(";");
    const size = style === "" ? "" : attribute("style", style);
    const others = this.attributes(
      "img",
      attr,
      [],
      styles.map(([side]) => side),
    );
    return `<img${attribute("src", address.value)}${attribute("alt", words)}${optional("title", target.title)}${size}${others}>`;
  }

  private note(note: Note): string {
    this.notes.push(note);
    const number = this.notes.length;
    const isLink = !this.isInLink;
    const element = isLink ? "a" : "span";
    return (
      `<${element} id="fnref${number}" class="footnote-ref" role="doc-noteref" ` +
      `${isLink ? "href" : ADDRESS_ATTRIBUTE}="#fn${number}"><sup>${number}</sup></${element}>`
    );
  }

  /** Content in another format, which a page shows nothing of, or raw HTML. */
  private rawContent(format: string, text: string, kind: "block" | "inline"): string {
    if (format === "html") {
      if (this.settings.isUnsafe) return text;
      this.raw += 1;
    }
    return `<template data-raw="${kind}"${attribute("data-format", format)}>${escapeText(text)}</template>`;
  }

  private space(space: string): string {
    this.isSpaced = true;
    return space;
  }

  /** An inline that is no text. */
  private shown(html: string): string {
    this.isSpaced = false;
    return html;
  }

  private inline(inline: InlineOf<HtmlFeature>): string {
    return Match.valueTags(inline, {
      Str: ({ text }) => this.text(text),
      Space: () => this.space(" "),
      SoftBreak: () => this.space("\n"),
      LineBreak: () => `<br>${this.space("\n")}`,
      Emph: ({ content }) => this.wrapped("em", content),
      Strong: ({ content }) => this.wrapped("strong", content),
      Underline: ({ content }) => this.wrapped("u", content),
      Strikeout: ({ content }) => this.wrapped("s", content),
      Superscript: ({ content }) => this.wrapped("sup", content),
      Subscript: ({ content }) => this.wrapped("sub", content),
      SmallCaps: ({ content }) =>
        this.wrapped("span", content, ' class="smallcaps" style="font-variant:small-caps"'),
      Quoted: (quoted) => this.quoted(quoted),
      Code: ({ attr, text }) =>
        this.shown(
          `<code${this.attributes("code", attr)}${/^\s|\s$/.test(text) || PRESERVED.test(text) ? PRE_WRAP : ""}>${escapeText(text)}</code>`,
        ),
      Math: (equation) => {
        // a reader of MathML takes the space off the ends of its TeX
        if (
          this.settings.isMathml &&
          equation.text !== "" &&
          equation.text.trim() === equation.text
        )
          return this.shown(mathml(mathmlOf(equation)));
        const { mathType, text } = equation;
        const [open, close] = MATH_ENDS[mathType];
        return this.shown(
          `<span class="math ${mathType}">${escapeText(open + text + close)}</span>`,
        );
      },
      RawInline: ({ format, text }) => this.rawContent(format, text, "inline"),
      Link: (link) => this.link(link),
      Image: (image) => this.shown(this.image(image)),
      Note: (note) => this.shown(this.note(note)),
      Span: ({ attr, content }) => this.wrapped("span", content, this.attributes("span", attr)),
    });
  }

  // -- blocks ----------------------------------------------------------------

  /** Blocks on lines of their own. Plain text beside other plain text is a paragraph, so as not to run into it. */
  private blocks(blocks: ReadonlyArray<Block>): string {
    const known = blocks.filter((block) => isNodeIn(Html, block));
    return known
      .map((block, index) => {
        const before = known[index - 1];
        const isApart =
          Predicate.isTagged(block, "Plain") &&
          before !== undefined &&
          Predicate.isTagged(before, "Plain");
        return isApart ? this.lineIn("p", block.content) : this.block(block);
      })
      .join("\n");
  }

  /** Blocks in an element, on lines of their own unless they are one of plain text. */
  private around(element: string, blocks: ReadonlyArray<Block>, attributes = ""): string {
    const [only, ...more] = blocks;
    const isPlain =
      only === undefined || (Array.isReadonlyArrayEmpty(more) && Predicate.isTagged(only, "Plain"));
    const inside = this.blocks(blocks);
    return isPlain
      ? `<${element}${attributes}>${inside}</${element}>`
      : `<${element}${attributes}>\n${inside}\n</${element}>`;
  }

  private items(items: ReadonlyArray<ReadonlyArray<Block>>): string {
    return items.map((item) => `${this.around("li", item)}\n`).join("");
  }

  private orderedList({ attr, start, numberStyle, numberDelim, items }: OrderedList): string {
    const type = Option.flatMap(numberStyle, (style) => HashMap.get(LIST_TYPES, style));
    const own =
      optional("start", Option.map(start, String)) +
      optional("type", type) +
      optional(
        "data-number-style",
        Option.filter(numberStyle, () => Option.isNone(type)),
      ) +
      optional("data-number-delim", numberDelim);
    return `<ol${own}${this.attributes("ol", attr)}>\n${this.items(items)}</ol>`;
  }

  /** A definition list. Terms without a definition would share the next one's, so its groups are then apart. */
  private definitionList({ attr, items }: DefinitionList): string {
    const isGrouped = items.some(({ definitions }) => Array.isReadonlyArrayEmpty(definitions));
    const groups = items.map(({ term, definitions }) => {
      const group = `${this.lineIn("dt", term)}\n${definitions.map((blocks) => `${this.around("dd", blocks)}\n`).join("")}`;
      return isGrouped ? `<div>\n${group}</div>\n` : group;
    });
    return `<dl${this.attributes("dl", attr)}>\n${groups.join("")}</dl>`;
  }

  private codeBlock({ attr, language, text }: CodeBlock): string {
    const name = optional(
      "class",
      Option.map(language, (given) => `language-${given}`),
    );
    // the reader takes a last line break for the end of the last line
    const end = text.endsWith("\n") ? "\n" : "";
    return `<pre${this.attributes("pre", attr)}><code${name}>${escapeText(text)}${end}</code></pre>`;
  }

  private lineBlock({ lines }: LineBlock): string {
    const shown = lines.map((line) => {
      const inside = this.line(line);
      // an empty line has a height only with a break in it, and a last break shows nothing
      return `<div>${inside === "" || inside.endsWith("<br>\n") ? `${inside}<br>` : inside}</div>\n`;
    });
    return `<div class="line-block">\n${shown.join("")}</div>`;
  }

  private figure({ attr, caption, content }: Figure): string {
    const under = Array.isReadonlyArrayEmpty(caption)
      ? ""
      : `\n${this.around("figcaption", caption)}`;
    return `<figure${this.attributes("figure", attr)}>\n${this.blocks(content)}${under}\n</figure>`;
  }

  // -- tables ----------------------------------------------------------------

  private cell(element: "th" | "td", cell: TableCell, column: Option.Option<ColSpec>): string {
    const align = Option.orElse(cell.align, () => Option.flatMap(column, (spec) => spec.align));
    return this.around(
      element,
      cell.content,
      `${spanned("rowspan", cell.rowSpan)}${spanned("colspan", cell.colSpan)}${alignStyle(align)}${this.attributes(element, cell.attr)}`,
    );
  }

  private rows(
    section: "thead" | "tbody" | "tfoot",
    rows: ReadonlyArray<TableRow>,
    colSpecs: ReadonlyArray<ColSpec>,
  ): string {
    if (Array.isReadonlyArrayEmpty(rows)) return "";
    const places = columnsOf(rows);
    const shown = rows.map(
      ({ cells }, row) =>
        `<tr>\n${cells
          .map(
            (cell, index) =>
              `${this.cell(section === "thead" ? "th" : "td", cell, Array.get(colSpecs, places[row]?.[index] ?? index))}\n`,
          )
          .join("")}</tr>\n`,
    );
    return `<${section}>\n${shown.join("")}</${section}>\n`;
  }

  private table({ attr, caption, colSpecs, head, body, foot }: Table): string {
    const title = Option.match(caption, {
      onNone: () => "",
      onSome: (content) => `${this.lineIn("caption", content)}\n`,
    });
    const columns = colSpecs.some(
      ({ align, width }) => Option.isSome(align) || Option.isSome(width),
    )
      ? `<colgroup>\n${colSpecs.map((spec) => `<col${columnStyle(spec)}>\n`).join("")}</colgroup>\n`
      : "";
    return (
      `<table${this.attributes("table", attr)}>\n${title}${columns}` +
      `${this.rows("thead", head, colSpecs)}${this.rows("tbody", body, colSpecs)}${this.rows("tfoot", foot, colSpecs)}</table>`
    );
  }

  private block(block: BlockOf<HtmlFeature>): string {
    return Match.valueTags(block, {
      Plain: ({ content }) => this.line(content),
      Para: ({ content }) => this.lineIn("p", content),
      LineBlock: (lines) => this.lineBlock(lines),
      CodeBlock: (code) => this.codeBlock(code),
      RawBlock: ({ format, text }) => this.rawContent(format, text, "block"),
      BlockQuote: ({ content }) => this.around("blockquote", content),
      OrderedList: (list) => this.orderedList(list),
      BulletList: ({ attr, items }) =>
        `<ul${this.attributes("ul", attr)}>\n${this.items(items)}</ul>`,
      DefinitionList: (list) => this.definitionList(list),
      Header: ({ level, attr, content }) =>
        this.lineIn(`h${level}`, content, this.attributes("h1", attr)),
      HorizontalRule: () => "<hr>",
      Figure: (figure) => this.figure(figure),
      Div: ({ attr, content }) => this.around("div", content, this.attributes("div", attr)),
      Table: (table) => this.table(table),
    });
  }

  /** The markup of blocks and, after them, of their notes. */
  page(blocks: ReadonlyArray<Block>): string {
    this.notes = [];
    this.written = 0;
    const body = this.blocks(blocks);
    return body + this.footnotes();
  }

  /** The text of the notes, those in them included, each with a link back to its place. */
  private footnotes(): string {
    if (Array.isReadonlyArrayEmpty(this.notes)) return "";
    let items = "";
    while (this.written < this.notes.length) {
      const note = this.notes[this.written];
      const number = ++this.written;
      const inside = note === undefined ? "" : this.blocks(note.content);
      items += `<li id="fn${number}">\n${inside}\n<a class="footnote-back" role="doc-backlink" href="#fnref${number}">↩︎</a>\n</li>\n`;
    }
    return `\n<section class="footnotes" role="doc-endnotes">\n<hr>\n<ol>\n${items}</ol>\n</section>`;
  }
}

/** The `type` of an ordered list, by its numbers' style. */
const LIST_TYPES = HashMap.make(
  ["decimal", "1"],
  ["lower-alpha", "a"],
  ["upper-alpha", "A"],
  ["lower-roman", "i"],
  ["upper-roman", "I"],
);

/** An attribute for how many rows or columns a cell covers, if not one. */
const spanned = (name: string, count: Option.Option<number>): string =>
  optional(
    name,
    Option.map(
      Option.filter(count, (given) => given !== 1),
      String,
    ),
  );

const alignStyle = (align: ColSpec["align"]): string =>
  Option.match(
    Option.filter(align, (side) => side !== "default"),
    { onNone: () => "", onSome: (side) => attribute("style", `text-align:${side}`) },
  );

const columnStyle = ({ align, width }: ColSpec): string => {
  const style = [
    ...Option.toArray(
      Option.map(width, (fraction) => `width:${Math.round(fraction * 1e6) / 1e4}%`),
    ),
    ...Option.toArray(
      Option.map(
        Option.filter(align, (side) => side !== "default"),
        (side) => `text-align:${side}`,
      ),
    ),
  ].join(";");
  return style === "" ? "" : attribute("style", style);
};

/** The column each cell of each row starts in, past those that cells above reach down into. */
const columnsOf = (rows: ReadonlyArray<TableRow>): ReadonlyArray<ReadonlyArray<number>> => {
  // how many more rows each column is taken for
  const taken: Array<number> = [];
  return rows.map(({ cells }) => {
    let column = 0;
    const starts = cells.map(({ rowSpan, colSpan }) => {
      while ((taken[column] ?? 0) > 0) column++;
      const start = column;
      const down = Option.getOrElse(rowSpan, () => 1);
      for (let count = Option.getOrElse(colSpan, () => 1); count > 0; count--)
        taken[column++] = down;
      return start;
    });
    for (let index = 0; index < taken.length; index++)
      taken[index] = Math.max(0, (taken[index] ?? 0) - 1);
    return starts;
  });
};

// ============================================================================
// Documents
// ============================================================================

const metaTag = (name: string, content: string): string =>
  `<meta${attribute("name", name)}${attribute("content", content)}>\n`;

const page = (meta: Meta, css: Option.Option<string>, content: string): string => {
  const title = Option.match(metaText(meta, "title"), {
    onNone: () => "",
    onSome: (text) => `<title>${escapeText(text)}</title>\n`,
  });
  const names = META_NAMES.flatMap(([name, key]) =>
    Option.toArray(Option.map(metaText(meta, key), (text) => metaTag(name, text))),
  );
  const style = Option.match(css, {
    onNone: () => "",
    // the only text that would end it
    onSome: (sheet) => `<style>\n${sheet.replaceAll(/<(?=\/style|!--)/gi, "\\3c ")}\n</style>\n`,
  });
  return (
    `<!DOCTYPE html>\n<html${optional("lang", metaText(meta, "lang"))}>\n<head>\n<meta charset="utf-8">\n` +
    `${metaTag("viewport", "width=device-width, initial-scale=1")}${title}${names.join("")}${style}</head>\n` +
    `<body>\n${content}\n</body>\n</html>\n`
  );
};

/** What was written as something else, one diagnostic for each kind. */
const diagnosticsOf = (
  format: string,
  { missing, raw, addresses }: HtmlRenderer,
): ReadonlyArray<Diagnostic> =>
  (
    [
      [
        missing,
        "imageMissing",
        "dropped-content",
        "image(s) written as their alternate text: the document has no file for them that a page can show",
      ],
      [
        raw,
        "rawNotShown",
        "converted",
        "piece(s) of raw HTML kept in the page but not shown: set `unsafe` for a document you trust",
      ],
      [
        addresses,
        "unsafeAddress",
        "converted",
        "link(s) to a script kept in the page but not as links: set `unsafe` for a document you trust",
      ],
    ] as const
  ).flatMap(([count, code, severity, detail]) =>
    count === 0
      ? []
      : [
          {
            format,
            stage: "write" as const,
            code: `${format}.${code}`,
            severity,
            path: [],
            detail: `${count} ${detail}`,
          },
        ],
  );

/** The markup of pages, each with its own notes, and what is to be reported of them. */
export const pagesOf = (
  format: string,
  pages: ReadonlyArray<ReadonlyArray<Block>>,
  settings: ContentSettings,
) => {
  const renderer = new HtmlRenderer(settings);
  const written = pages.map((blocks) => renderer.page(blocks));
  return { pages: written, diagnostics: diagnosticsOf(format, renderer) };
};

/** Create an HTML Writer. */
export const makeHtmlWriter = (given: HtmlWriterOptions = {}): Writer<HtmlFeature> => {
  const options = checked(HtmlWriterOptions, given);
  const isFragment = settingOr(options.fragment, false);
  const write = (doc: Doc<HtmlFeature>) =>
    Effect.suspend(() => {
      const { pages, diagnostics } = pagesOf("html", [doc.blocks], {
        resources: Option.getOrElse(doc.resources, () => ({})),
        isUnsafe: settingOr(options.unsafe, false),
        isMathml: settingOr(options.math, "mathml") === "mathml",
        addressOf: inPage,
      });
      const content = pages.join("");
      return Effect.as(
        logDiagnostics([
          ...diagnostics,
          ...(isFragment ? [] : metadataDiagnostics("html", doc.meta)),
        ]),
        textContent(isFragment ? `${content}\n` : page(doc.meta, optionOf(options.css), content)),
      );
    });
  return makeWriter("html", Html, write);
};

/** An HTML writer, as a service: a program that depends on it can have one provided. */
export class HtmlWriter extends Context.Service<HtmlWriter, Writer<HtmlFeature>>()(
  "@thomasfosterau/effect-document/HtmlWriter",
) {
  /** The HTML writer with its default options. */
  static readonly layer = Layer.sync(HtmlWriter, () => makeHtmlWriter());

  /** An HTML writer with `options`. */
  static readonly layerWith = (options: HtmlWriterOptions): Layer.Layer<HtmlWriter> =>
    Layer.sync(HtmlWriter, () => makeHtmlWriter(options));
}
