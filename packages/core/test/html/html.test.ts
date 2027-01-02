import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { describe, expect } from "vite-plus/test";
import { bytes, collectDiagnostics, contentToText, text } from "@thomasfosterau/effect-document/Io";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import {
  Attributes,
  type Block,
  BlockQuote,
  BulletList,
  Code,
  CodeBlock,
  ColSpec,
  DefinitionItem,
  DefinitionList,
  Div,
  document,
  Emph,
  Figure,
  Header,
  Image,
  type Inline,
  LineBlock,
  LineBreak,
  Link,
  Math,
  Note,
  OrderedList,
  Para,
  Plain,
  RawBlock,
  RawInline,
  SmallCaps,
  Span,
  str,
  Strikeout,
  Strong,
  Subscript,
  Superscript,
  Table,
  TableCell,
  TableRow,
  Underline,
} from "@thomasfosterau/effect-document/Document";
import {
  type HtmlFeature,
  type HtmlWriterOptions,
  makeHtmlReader,
  makeHtmlWriter,
} from "../../src/html/index.ts";

const read = (html: string) => makeHtmlReader().read(text(html));
const write = (blocks: ReadonlyArray<Block>, options: HtmlWriterOptions = {}) =>
  Effect.map(
    makeHtmlWriter({ fragment: Option.some(true), ...options }).write(
      trustAs<HtmlFeature>(document(blocks)),
    ),
    (content) => contentToText(content).trimEnd(),
  );

const para = (...content: ReadonlyArray<Inline>) => new Para({ content });
const plain = (...content: ReadonlyArray<Inline>) => new Plain({ content });
const withId = (id: string) => Option.some(Attributes.make({ id: Option.some(id) }));
const link = (url: string, ...content: ReadonlyArray<Inline>) =>
  new Link({ content, target: { url, title: Option.none() } });

type Case = readonly [name: string, html: string, blocks: ReadonlyArray<Block>];

describe("HTML text", () => {
  it.effect.each<Case>([
    [
      "spaces join, and ones at the ends of a line or beside a break are none",
      "<p> a  <b> b </b> c <br> d <!-- x --> e </p>",
      [
        para(
          str("a "),
          new Strong({ content: [str("b")] }),
          str(" c"),
          new LineBreak(),
          str("d e"),
        ),
      ],
    ],
    [
      "spaces that a style keeps are kept",
      '<p>a<span style="white-space: pre-wrap">  b\nc</span></p>',
      [para(str("a  b"), new LineBreak(), str("c"))],
    ],
    [
      "a style's looks are the nodes for them, and an element's own look may be undone",
      '<p><span style="font-weight:700;text-decoration:underline line-through">a</span><b style="font-weight:normal">b</b><i style="font-variant:small-caps">c</i></p>',
      [
        para(
          new Strikeout({
            content: [new Underline({ content: [new Strong({ content: [str("a")] })] })],
          }),
          str("b"),
          new Emph({ content: [new SmallCaps({ content: [str("c")] })] }),
        ),
      ],
    ],
    [
      "text beside blocks is a block of its own, and an element around blocks is in each",
      '<div>a<p>b</p>c</div><a href="u"><h2>d</h2><p>e</p></a>',
      [
        new Div({ content: [plain(str("a")), para(str("b")), plain(str("c"))] }),
        new Header({ level: 2, content: [link("u", str("d"))] }),
        para(link("u", str("e"))),
      ],
    ],
    [
      "code keeps the links and marks in it, but not a highlighter's colours",
      '<p><code>f(<a href="u">b</a><sub>1</sub><span class="k">)  ;</span></code></p>',
      [
        para(
          new Code({ text: "f(" }),
          link("u", new Code({ text: "b" })),
          new Subscript({ content: [new Code({ text: "1" })] }),
          new Code({ text: ") ;" }),
        ),
      ],
    ],
    [
      "an id is kept where a link goes to it",
      '<p id="a">a</p><p id="b">b <a href="#a">c</a></p>',
      [
        para(new Span({ attr: withId("a"), content: [str("a")] })),
        para(str("b "), link("#a", str("c"))),
      ],
    ],
    [
      "equations are their TeX, in any of the forms pages have it in",
      String.raw`<p><span class="math inline">\(a\)</span><span class="katex"><span><math><semantics><mi>b</mi><annotation encoding="application/x-tex">b^2</annotation></semantics></math></span><span>b2</span></span><math display="block" alttext="c"><mi>c</mi></math></p>`,
      [
        para(
          new Math({ mathType: "inline", text: "a" }),
          new Math({ mathType: "inline", text: "b^2" }),
          new Math({ mathType: "display", text: "c" }),
        ),
      ],
    ],
    [
      "MathML that has no TeX is turned into it, and an empty equation is its alternate text",
      `<p><math display="block"><mi>x</mi><mo>=</mo><mfrac><mrow><mo>&minus;</mo><mi>b</mi></mrow><msqrt><mn>2</mn></msqrt></mfrac></math> <math alttext="a squared"></math></p>`,
      [
        para(
          new Math({ mathType: "display", text: String.raw`x=\frac{-b}{\sqrt{2}}` }),
          str(" a squared"),
        ),
      ],
    ],
  ])("%s", ([, html, blocks]) =>
    Effect.map(read(html), (doc) => expect(doc.blocks).toEqual(blocks)),
  );
});

describe("MathML in HTML", () => {
  it.effect.each<readonly [name: string, mathml: string, tex: string]>([
    [
      "brackets that are a pair",
      "<mo>(</mo><mfrac><mi>a</mi><mi>b</mi></mfrac><mo>)</mo>",
      String.raw`\left(\frac{a}{b}\right)`,
    ],
    [
      "brackets that are two pairs",
      "<mo>(</mo><mi>a</mi><mo>)</mo><mo>+</mo><mo>(</mo><mi>b</mi><mo>)</mo>",
      "(a)+(b)",
    ],
    [
      "an element for brackets",
      `<mfenced open="[" close=")"><mi>a</mi><mi>b</mi></mfenced>`,
      "[a,b)",
    ],
    [
      "a name and what it is of",
      "<mi>sin</mi><mo>&ApplyFunction;</mo><mi>x</mi>",
      String.raw`\sin x`,
    ],
    [
      "primes after what has them",
      "<mi>f</mi><mo>&Prime;</mo><msub><mi>′</mi><mn>1</mn></msub>",
      "f'''_1",
    ],
    [
      "scripts before something",
      "<mmultiscripts><mi>X</mi><mi>a</mi><none/><mprescripts/><mi>b</mi><none/></mmultiscripts>",
      "{}_bX_a",
    ],
    [
      "a line over several letters",
      "<mover><mrow><mi>a</mi><mi>b</mi></mrow><mo>¯</mo></mover>",
      String.raw`\overline{ab}`,
    ],
    [
      "an arrow with a name",
      "<mover><mo>→</mo><mi>f</mi></mover>",
      String.raw`\overset{f}{\rightarrow}`,
    ],
    [
      "columns with their sides",
      `<mtable><mtr><mtd style="text-align: right"><mi>a</mi></mtd><mtd columnalign="left"><mo>=</mo></mtd></mtr></mtable>`,
      String.raw`\begin{aligned}a & =\end{aligned}`,
    ],
    [
      "an equation with its number",
      "<mtable><mlabeledtr><mtd><mtext>(1)</mtext></mtd><mtd><mi>E</mi></mtd></mlabeledtr></mtable>",
      String.raw`\begin{matrix}E & \text{(1)}\end{matrix}`,
    ],
    [
      "letters with a style",
      `<mi mathvariant="double-struck">R</mi><mi>ℝ</mi><mi mathvariant="normal">d</mi>`,
      String.raw`\mathbb{RR}\mathrm{d}`,
    ],
  ])("%s", ([, mathml, tex]) =>
    Effect.map(read(`<p><math><mrow>${mathml}</mrow></math></p>`), (doc) =>
      expect(doc.blocks).toEqual([para(new Math({ mathType: "inline", text: tex }))]),
    ),
  );

  it.effect.each<readonly [name: string, options: HtmlWriterOptions, html: string]>([
    [
      "is how equations are written",
      {},
      `<p><math><semantics><mrow><mi>a</mi><mo>&lt;</mo><mn>1</mn></mrow><annotation encoding="application/x-tex">a&lt;1</annotation></semantics></math></p>`,
    ],
    [
      "is not, where a script is to show them",
      { math: Option.some("tex") },
      String.raw`<p><span class="math inline">\(a&lt;1\)</span></p>`,
    ],
  ])("%s", ([, options, html]) =>
    Effect.gen(function* () {
      const blocks = [para(new Math({ mathType: "inline", text: "a<1" }))];
      expect(yield* write(blocks, options)).toBe(html);
      expect((yield* read(html)).blocks).toEqual(blocks);
    }),
  );
});

describe("HTML blocks", () => {
  it.effect.each<Case>([
    [
      "a list's numbering, and what is beside its items",
      '<ol start="3" type="i"><li>a</li><ul><li>b</li></ul><li><p>c</ol>',
      [
        new OrderedList({
          start: Option.some(3),
          numberStyle: Option.some("lower-roman"),
          items: [
            [plain(str("a")), new BulletList({ items: [[plain(str("b"))]] })],
            [para(str("c"))],
          ],
        }),
      ],
    ],
    [
      "terms share the definitions after them, and groups are apart",
      "<dl><dt>a<dt>b<dd>c<dd>d</dd><div><dt>e</dt></div><div><dt>f<dd>g</div></dl>",
      [
        new DefinitionList({
          items: [
            new DefinitionItem({
              term: [str("a"), new LineBreak(), str("b")],
              definitions: [[plain(str("c"))], [plain(str("d"))]],
            }),
            new DefinitionItem({ term: [str("e")], definitions: [] }),
            new DefinitionItem({ term: [str("f")], definitions: [[plain(str("g"))]] }),
          ],
        }),
      ],
    ],
    [
      "code has its language from its class, and its last line's end is no line",
      '<pre><code class="hljs language-ts">a\n<span>b</span>\n</code></pre>',
      [new CodeBlock({ language: Option.some("ts"), text: "a\nb" })],
    ],
    [
      "a figure's caption, and a quotation's source",
      '<figure><img src="a.png" alt="x"><figcaption>c</figcaption></figure><blockquote>q<footer>r</footer></blockquote>',
      [
        new Figure({
          caption: [plain(str("c"))],
          content: [
            plain(new Image({ alt: [str("x")], target: { url: "a.png", title: Option.none() } })),
          ],
        }),
        new BlockQuote({ content: [plain(str("q")), plain(str("r"))] }),
      ],
    ],
    [
      "rows of headings are a table's head, and a span ends with its section",
      '<table><caption>t</caption><colgroup><col style="width:25%"><col></colgroup><tr><th>a<th>b<tr><td rowspan="9">c<td align="right">d<tr><td>e</table>',
      [
        new Table({
          caption: Option.some([str("t")]),
          colSpecs: [new ColSpec({ width: Option.some(0.25) }), new ColSpec({})],
          head: [
            new TableRow({
              cells: [
                new TableCell({ content: [plain(str("a"))] }),
                new TableCell({ content: [plain(str("b"))] }),
              ],
            }),
          ],
          body: [
            new TableRow({
              cells: [
                new TableCell({ rowSpan: Option.some(2), content: [plain(str("c"))] }),
                new TableCell({ align: Option.some("right"), content: [plain(str("d"))] }),
              ],
            }),
            new TableRow({ cells: [new TableCell({ content: [plain(str("e"))] })] }),
          ],
          foot: [],
        }),
      ],
    ],
    [
      "lines of verse, as divs or as Pandoc has them",
      '<div class="line-block"><div>a</div><div><br></div></div><div class="line-block">b<br>c</div>',
      [
        new LineBlock({ lines: [[str("a")], []] }),
        new LineBlock({ lines: [[str("b")], [str("c")]] }),
      ],
    ],
  ])("%s", ([, html, blocks]) =>
    Effect.map(read(html), (doc) => expect(doc.blocks).toEqual(blocks)),
  );

  it.effect("a footnote is where it is referred to, without its link back", () =>
    Effect.map(
      read(
        '<p>a<sup><a href="#n1" id="r1">1</a></sup> b<a href="#n1" role="doc-noteref">1</a></p><section role="doc-endnotes"><hr><ol><li id="n1"><p>c <a href="#r1">back</a></p></li><li id="n2">d</li></ol></section>',
      ),
      ({ blocks }) => {
        const note = new Note({ content: [para(str("c"))] });
        expect(blocks).toEqual([
          para(str("a"), note, str(" b"), note),
          // nothing refers to it
          new OrderedList({ items: [[plain(str("d"))]] }),
        ]);
      },
    ),
  );
});

describe("reading HTML files", () => {
  it.effect.each<readonly [name: string, input: ReadonlyArray<number>, read: string]>([
    ["UTF-8, if that is what it can be", [0xc3, 0xa9], "é"],
    ["what browsers take if not", [0x93, 0xe9, 0x94], "“é”"],
  ])("a page that names no encoding is in %s", ([, input, expected]) =>
    Effect.map(makeHtmlReader().read(bytes(Uint8Array.from(input))), ({ blocks }) =>
      expect(blocks).toEqual([plain(str(expected))]),
    ),
  );

  it.effect("the head's metadata", () =>
    Effect.map(
      read(
        '<html lang="en"><title> A\n b</title><meta name="Author" content="X"><meta name="author" content="Y"><meta name="description" content="d"><p>',
      ),
      ({ meta }) =>
        expect(meta).toEqual({ language: "en", title: "A b", author: "X; Y", description: "d" }),
    ),
  );

  it.effect("what is no text is left out, and said to be", () =>
    Effect.map(
      collectDiagnostics(
        read(
          '<p hidden>a</p><script>b</script><video>c</video><svg><text>d</text></svg><input type="checkbox" checked> e',
        ),
      ),
      ([doc, found]) => {
        expect(doc.blocks).toEqual([plain(str("☒ e"))]);
        expect(found.map(({ code }) => code)).toEqual(
          Array.from({ length: 3 }, () => "html.contentSkipped"),
        );
      },
    ),
  );

  it.effect.each<readonly [name: string, html: string]>([
    ["elements nested too deeply", "<div>".repeat(200_000)],
    [
      "notes that lead to one another",
      `<ol class="footnotes">${Array.from({ length: 3000 }, (_, index) => `<li id="n${index}"><a href="#n${index + 1}">x</a>`).join("")}</ol><a href="#n0">x</a>`,
    ],
  ])("%s fail", ([, html]) =>
    Effect.map(Effect.flip(read(html)), (error) =>
      expect(error.code).toEqual(Option.some("LimitExceeded")),
    ),
  );

  it.effect("notes can't multiply a page without end", () =>
    Effect.map(
      Effect.flip(
        makeHtmlReader({ maxRepeated: Option.some(100) }).read(
          text(
            `<ol class="footnotes"><li id="n">${"<b>a</b>".repeat(50)}</ol>${'<a href="#n">x</a>'.repeat(9)}`,
          ),
        ),
      ),
      (error) => expect(error.code).toEqual(Option.some("LimitExceeded")),
    ),
  );

  it.effect("spans can't ask for more columns than a table could have", () =>
    Effect.map(read(`<table><tr><td colspan="1000">a</table>`), ({ blocks }) =>
      expect(
        blocks.map((block) => (Predicate.isTagged(block, "Table") ? block.colSpecs.length : 0)),
      ).toEqual([101]),
    ),
  );
});

describe("writing HTML", () => {
  const hostile = [
    para(
      new RawInline({ format: "html", text: "<script>a()</script>" }),
      link("java\nscript:b()", str("x")),
      new Span({
        attr: Option.some(
          Attributes.make({
            data: Option.some({ onclick: "c()", style: "d", 'e"><script>': "f" }),
          }),
        ),
        content: [str("</p><script>g()</script>")],
      }),
    ),
    new RawBlock({ format: "html", text: "</template><script>h()</script>" }),
  ];

  it.effect("nothing in a document can run in the page, and it all reads back", () =>
    Effect.gen(function* () {
      const [html, found] = yield* collectDiagnostics(write(hostile));
      expect(html).not.toMatch(/<script|<[^>]* (?:onclick|style|href)=/i);
      expect(found.map(({ code }) => code)).toEqual(["html.rawNotShown", "html.unsafeAddress"]);
      expect((yield* read(html)).blocks).toEqual(hostile);
    }),
  );

  it.effect("a caller may trust a document", () =>
    Effect.map(write(hostile, { unsafe: Option.some(true) }), (html) => {
      expect(html).toContain("<p><script>a()</script>");
      expect(html).toContain('onclick="c()"');
      expect(html).toContain("script:b()");
    }),
  );

  it.effect("a page has the document's metadata and the style sheet given", () =>
    Effect.map(
      makeHtmlWriter({ css: Option.some("p{}</style><script>") }).write(
        trustAs<HtmlFeature>(
          document([para(str("a"))], { title: "<T>", author: "A", language: "fr" }),
        ),
      ),
      (content) =>
        expect(contentToText(content)).toBe(
          `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>&lt;T&gt;</title>
<meta name="author" content="A">
<style>
p{}\\3c /style><script>
</style>
</head>
<body>
<p>a</p>
</body>
</html>
`,
        ),
    ),
  );

  it.effect("spaces a browser would join, and text that looks like markup, read back", () =>
    Effect.gen(function* () {
      const blocks = [
        para(
          str(" a  b\tc &amp; <i>"),
          new Emph({ content: [str(" d")] }),
          new Code({ text: " e  f" }),
          new LineBreak(),
          str(" g"),
        ),
        new CodeBlock({ text: "\na\n" }),
        plain(str("a")),
      ];
      expect((yield* read(yield* write(blocks))).blocks).toEqual(blocks);
    }),
  );

  it.effect("a link in a link, and notes in notes, read back", () =>
    Effect.gen(function* () {
      const inner = new Note({ content: [para(str("b"))] });
      const blocks = [
        para(
          link("u", str("a"), link("v", str("w"))),
          new Superscript({ content: [str("s")] }),
          new Note({ content: [para(str("c"), inner)] }),
          link("x", str("y"), inner),
        ),
      ];
      const html = yield* write(blocks);
      // a parser ends a link where the next starts
      expect(html).not.toMatch(/<a [^>]*>(?:(?!<\/a>)[\s\S])*<a /);
      expect((yield* read(html)).blocks).toEqual(blocks);
    }),
  );
});
