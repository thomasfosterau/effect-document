/**
 * Schema validation of OOXML writer output: every XML part the DOCX,
 * XLSX and PPTX writers produce, for a sample of every feature their writers
 * accept, is validated with `xmllint` against the ECMA-376 transitional
 * schemas (the `ecma-376-schemas` corpus, `vp run corpora:fetch`).
 *
 * Skipped locally when the schemas are not fetched or `xmllint` is missing;
 * under CI (`CI` set) either is a failure, so the check can't silently stop
 * running.
 */
import { layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { unzipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import {
  Attributes,
  Border,
  Borders,
  ColSpec,
  document,
  image,
  math,
  note,
  Picture,
  slide,
  slideShow,
  TableShape,
  para,
  str,
  Style,
  Table,
  table,
  TableCell,
  TableRow,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import * as Docx from "@thomasfosterau/effect-document/Docx";
import * as Pptx from "@thomasfosterau/effect-document/Pptx";
import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
import { type AnyWriter, type Family, writeSamples } from "../samples.ts";
import { DCTERMS_XSD, DC_XSD, XML_XSD } from "./xsd-stubs.ts";

/** The schema, under the ECMA-376 `ref/xsd` directory, for each root-element namespace. */
const SCHEMAS = {
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "wml.xsd",
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "sml.xsd",
  "http://schemas.openxmlformats.org/presentationml/2006/main": "pml.xsd",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "dml-main.xsd",
  "http://schemas.openxmlformats.org/package/2006/relationships": "opc-xsd/opc-relationships.xsd",
  "http://schemas.openxmlformats.org/package/2006/content-types": "opc-xsd/opc-contentTypes.xsd",
  "http://schemas.openxmlformats.org/package/2006/metadata/core-properties":
    "opc-xsd/opc-coreProperties.xsd",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties":
    "shared-documentPropertiesExtended.xsd",
} satisfies Record<string, string>;

type Namespace = keyof typeof SCHEMAS;
const NAMESPACES: ReadonlyArray<string> = Record.keys(SCHEMAS);
const isNamespace = (ns: string): ns is Namespace => NAMESPACES.includes(ns);

/**
 * Errors the ECMA schemas report on output Office itself writes, with why
 * each is accepted. Every other error fails.
 */
const KNOWN_DIVERGENCES: ReadonlyArray<{ readonly pattern: RegExp; readonly why: string }> = [
  {
    // sml.xsd types <t> as a bare ST_Xstring, but Excel writes
    // xml:space="preserve" on it, and it is the only way to keep a shared
    // string's leading or trailing spaces.
    pattern:
      /Element '\{http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main\}t', attribute '\{http:\/\/www\.w3\.org\/XML\/1998\/namespace\}space': The attribute .* is not allowed\./,
    why: "xml:space on SpreadsheetML <t>",
  },
];

/** The writers checked, each with the family its feature samples are built for. */
const WRITERS: ReadonlyArray<{
  readonly id: string;
  readonly writer: AnyWriter;
  readonly family: Family;
}> = [
  { id: "docx", writer: Docx.makeDocxWriter(), family: "prose" },
  { id: "xlsx", writer: Xlsx.makeXlsxWriter(), family: "sheet" },
  { id: "pptx", writer: Pptx.makePptxWriter(), family: "deck" },
];

const Manifest = Schema.Struct({
  corpora: Schema.Array(Schema.Struct({ id: Schema.String, commit: Schema.String })),
});

/** The fetched ECMA-376 schema directory and whether `xmllint` runs, or why the check can't run. */
const environment = Effect.fn("environment")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  const manifest = yield* Schema.decodeEffect(Schema.fromJsonString(Manifest))(
    yield* fs.readFileString(path.join(root, "corpora.json")),
  );
  const pin = Array.findFirst(manifest.corpora, (current) => current.id === "ecma-376-schemas");
  const dir = Option.map(pin, (current) =>
    path.join(root, ".corpora", current.id, current.commit, "ref", "xsd"),
  );
  const fetched = Option.isSome(dir) && (yield* fs.exists(path.join(dir.value, "wml.xsd")));
  const xmllint = yield* spawner.exitCode(ChildProcess.make("xmllint", ["--version"])).pipe(
    Effect.map((code) => code === 0),
    Effect.orElseSucceed(() => false),
  );
  const ci = Option.isSome(yield* Config.option(Config.String("CI")));

  const missing = [
    ...(fetched ? [] : ["the ECMA-376 schemas (run `vp run corpora:fetch`)"]),
    ...(xmllint ? [] : ["xmllint (libxml2-utils)"]),
  ];
  return { schemas: Option.getOrElse(dir, () => ""), missing, ci };
});

/** What the validators need, probed once for the suite. */
class Environment extends Context.Service<
  Environment,
  { readonly schemas: string; readonly missing: ReadonlyArray<string>; readonly ci: boolean }
>()("test/Environment") {
  static readonly layer = Layer.effect(Environment, environment());
}

/** A document's metadata with every key the writers map to the package properties. */
const METADATA = {
  title: "A <title> & more",
  subject: "Subject",
  author: "Ada Lovelace",
  keywords: "one, two",
  description: "Notes",
  lastModifiedBy: "Grace Hopper",
  revision: "7",
  category: "Reports",
  contentStatus: "Draft",
  lang: "en-AU",
  created: "2024-05-06T07:08:09Z",
  modified: "2025-01-02T03:04:05+10:00",
  creator: "My Writer 1.0",
};

/** Every part of a style a table cell keeps. */
const CELL_STYLE = Style.make({
  background: Option.some("#FFEE00"),
  borders: Option.some(
    Borders.make({
      top: Option.some(Border.make({ line: "double", color: Option.some("#102030") })),
      right: Option.some(Border.make({ line: "solid", width: Option.some(0) })),
      bottom: Option.some(Border.make({ line: "dash-dot-dot", width: Option.some(1.5) })),
      left: Option.some(Border.make({ line: "dash-dot" })),
    }),
  ),
  verticalAlign: Option.some("middle"),
  wrap: Option.some(false),
});

/** A table with all the markup a table gets: merged cells, widths, alignment, a caption and a table at a cell's end. */
const MERGED_TABLE = new Table({
  caption: Option.some([str("Caption")]),
  colSpecs: [
    new ColSpec({ width: Option.some(0.25), align: Option.some("right") }),
    new ColSpec({ width: Option.some(0.5) }),
    new ColSpec({}),
  ],
  head: [new TableRow({ cells: [new TableCell({ content: [], colSpan: Option.some(3) })] })],
  body: [
    new TableRow({
      cells: [
        new TableCell({
          attr: Option.some(Attributes.make({ style: Option.some(CELL_STYLE) })),
          content: [para([str("a")])],
          rowSpan: Option.some(2),
        }),
        new TableCell({ content: [table({ rows: [[[para([str("b")])]]] })] }),
      ],
    }),
    new TableRow({ cells: [] }),
  ],
  foot: [],
});

/** Pictures with their files in the package: one in a note, and an SVG, which takes an extension. */
const PICTURES = [
  para([
    image("data:image/svg+xml;base64,PHN2Zy8+", [str("Alt")], "Title"),
    note([para([image("data:image/png;base64,iVBORw0KGgo=", [])])]),
  ]),
];

/** An equation with every structure that is written for one. */
const EQUATION = para([
  math(
    String.raw`\frac{a}{b}\sfrac{1}{2}x_1y^2z_1^2{}_a^bc\sum_{i=1}^nx=\int\limits_Dy=\prod z\lim_{x\to0}\sin x` +
      String.raw`\sqrt[3]{x}\sqrt{y}\left\{x\middle|\frac{1}{2}\right.\begin{pmatrix}1&2\\3\end{pmatrix}\hat{x}` +
      String.raw`\begin{cases}1&2\end{cases}\begin{aligned}a&=b\\&=c\end{aligned}\underline{x}\overbrace{x}^n\underbrace{x}` +
      String.raw`\boxed{x}\overset{a}{=}\mathbf{v}\mathbb{R}\mathrm{d}\text{if }\foo{x}`,
  ),
  math("x", "display"),
]);

/** A slide of the same table and pictures. */
const SHAPES = slideShow([
  slide([
    new TableShape({ table: MERGED_TABLE }),
    new Picture({ src: "data:image/svg+xml;base64,PHN2Zy8+", alt: Option.some("Alt") }),
    new Picture({ src: "https://example.com/a.png" }),
  ]),
]);

/**
 * Namespaces of Microsoft extension parts, which ECMA-376 has no schema for
 * (MS-XLSX's threaded comments and person list): their parts are not
 * validated here, only the ECMA parts around them (the legacy placeholder
 * note, the relationships and the content types). The shapes are checked
 * against the reader and the files Excel writes (`test/ooxml/xlsx/comments.test.ts`).
 */
const EXTENSION_NAMESPACES: ReadonlyArray<string> = [
  "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments",
];

/** The namespace of a part's root element, from its start tag. */
const rootNamespace = (xml: string): Option.Option<string> => {
  const tag = /<(?![?!])(?:([\w.-]+):)?[\w.-]+([^>]*)>/.exec(xml);
  if (tag === null) return Option.none();
  const prefix = tag[1];
  const attrs = tag[2] ?? "";
  const xmlns = new RegExp(`xmlns${prefix === undefined ? "" : `:${prefix}`}="([^"]+)"`).exec(
    attrs,
  );
  return Option.fromNullishOr(xmlns?.[1]);
};

/** A driver schema: the `xml:` (and for core properties, Dublin Core) stand-ins, then the namespace's own schema. */
const driver = (dir: string, ns: Namespace, stubs: string): string => `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:import namespace="http://www.w3.org/XML/1998/namespace" schemaLocation="${stubs}/xml.xsd"/>
  <xs:import namespace="http://purl.org/dc/elements/1.1/" schemaLocation="${stubs}/dc.xsd"/>
  <xs:import namespace="http://purl.org/dc/terms/" schemaLocation="${stubs}/dcterms.xsd"/>
  <xs:import namespace="${ns}" schemaLocation="${dir}/${SCHEMAS[ns]}"/>
</xs:schema>
`;

interface Part {
  /** `<feature>/<part path>`, for messages. */
  readonly name: string;
  readonly xml: string;
}

/** The XML parts (`.xml`, `.rels`) of one written package, named `<feature>/<part path>`. */
const xmlParts = (feature: string, bytes: Uint8Array): ReadonlyArray<Part> =>
  Array.filterMap(Record.toEntries(unzipSync(bytes)), ([path, data]) =>
    /\.(xml|rels)$/.test(path)
      ? Result.succeed({
          name: `${feature}/${path}`,
          xml: new TextDecoder()
            .decode(data)
            // as an app reads it that knows only the schemas
            .replaceAll(
              /<mc:AlternateContent.*?<mc:Fallback>(.*?)<\/mc:Fallback><\/mc:AlternateContent>/gs,
              "$1",
            ),
        })
      : Result.failVoid,
  );

/**
 * Every XML part of every feature sample the writer accepts, grouped by its
 * root element's namespace; parts with no schema here are listed apart.
 */
const partsOf = ({ writer, family }: (typeof WRITERS)[number]) =>
  Effect.gen(function* () {
    const samples = yield* writeSamples(writer, family);
    // the first sample again with every metadata key, so docProps/core.xml and app.xml are validated populated
    const first = Array.head(samples);
    const withMeta = Option.isNone(first)
      ? []
      : yield* Effect.map(
          writer.write(trustAs(document(first.value.doc.blocks, METADATA))),
          (content) =>
            Predicate.isTagged(content, "Bytes") ? xmlParts("metadata", content.bytes) : [],
        );
    const merged =
      family === "prose" || family === "deck"
        ? yield* Effect.map(
            writer.write(
              trustAs(
                document(family === "deck" ? [SHAPES] : [MERGED_TABLE, ...PICTURES, EQUATION]),
              ),
            ),
            (content) =>
              Predicate.isTagged(content, "Bytes")
                ? xmlParts("merged table and pictures", content.bytes)
                : [],
          )
        : [];

    const parts = [
      ...merged,
      ...samples.flatMap(({ feature, bytes }) => xmlParts(feature, bytes)),
      ...withMeta,
    ];
    const unknown = Array.filterMap(parts, (part) => {
      const ns = rootNamespace(part.xml);
      return Option.isSome(ns) && (isNamespace(ns.value) || EXTENSION_NAMESPACES.includes(ns.value))
        ? Result.failVoid
        : Result.succeed(`${part.name} (${Option.getOrElse(ns, () => "no namespace")})`);
    });
    const byNamespace = Array.groupBy(
      Array.filter(parts, (part) => Option.exists(rootNamespace(part.xml), isNamespace)),
      (part) => Option.getOrElse(rootNamespace(part.xml), () => ""),
    );
    return { byNamespace, unknown };
  });

/** Validates parts against one namespace's schema; the errors left after the known divergences. */
const validate = (schemas: string, ns: Namespace, parts: ReadonlyArray<Part>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const tmp = yield* fs.makeTempDirectoryScoped({ prefix: "ooxml-xsd-" });
      yield* fs.writeFileString(path.join(tmp, "xml.xsd"), XML_XSD);
      yield* fs.writeFileString(path.join(tmp, "dc.xsd"), DC_XSD);
      yield* fs.writeFileString(path.join(tmp, "dcterms.xsd"), DCTERMS_XSD);
      const schema = path.join(tmp, "driver.xsd");
      yield* fs.writeFileString(schema, driver(schemas, ns, tmp));
      const files = yield* Effect.forEach(
        parts,
        (part, item) => {
          const file = path.join(tmp, `${item}.xml`);
          return Effect.as(fs.writeFileString(file, part.xml), [file, part.name] as const);
        },
        { concurrency: 8 },
      );
      const output = yield* spawner.string(
        ChildProcess.make("xmllint", [
          "--nonet",
          "--noout",
          "--schema",
          schema,
          ...files.map(([field]) => field),
        ]),
        { includeStderr: true },
      );

      // name the parts, not the scratch files, in what is reported
      const named = files.reduce((text, [file, name]) => text.replaceAll(file, name), output);
      return (
        named
          .split("\n")
          // the per-file "fails to validate" verdicts follow from these lines, so a
          // part whose only errors are known divergences is not failed
          .filter((line) => /Schemas (validity|parser) error|failed to compile/.test(line))
          .filter((line) => !KNOWN_DIVERGENCES.some((data) => data.pattern.test(line)))
      );
    }),
  );

layer(Environment.layer.pipe(Layer.provideMerge(NodeServices.layer)))((it) => {
  describe("OOXML output validates against ECMA-376", () => {
    it.effect("the validators are available", (ctx) =>
      Effect.gen(function* () {
        const { missing, ci } = yield* Environment;
        ctx.skip(!ci && !Array.isReadonlyArrayEmpty(missing));
        expect(missing).toEqual([]);
      }),
    );

    it.effect.each(WRITERS)("$id: every part of every feature sample", (entry, ctx) =>
      Effect.gen(function* () {
        const { schemas, missing, ci } = yield* Environment;
        ctx.skip(!ci && !Array.isReadonlyArrayEmpty(missing));
        const { byNamespace, unknown } = yield* partsOf(entry);
        const invalid = yield* Effect.forEach(
          Record.toEntries(byNamespace),
          ([ns, parts]) => (isNamespace(ns) ? validate(schemas, ns, parts) : Effect.succeed([])),
          { concurrency: 1 },
        );
        const errors = [...unknown.map((input) => `no schema for ${input}`), ...invalid.flat()];
        expect(errors).toEqual([]);
      }),
    );
  });
});
