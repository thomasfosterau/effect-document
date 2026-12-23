import { it } from "@effect/vitest";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { zipSync } from "fflate";
import { describe, expect } from "vite-plus/test";
import {
  type Block,
  bulletList,
  bytes,
  collectDiagnostics,
  type Content,
  emph,
  header,
  image,
  type Inline,
  lineBreak,
  link,
  note,
  OrderedList,
  para,
  plain,
  plainText,
  resourceOf,
  smallCaps,
  str,
  strikeout,
  strong,
  subscript,
  superscript,
  Table,
  TableCell,
  TableRow,
  underline,
} from "@thomasfosterau/effect-document";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Pages from "../../src/iwork/pages.ts";
import { ENUMS, FIELDS, TYPE_IDS } from "../../src/iwork/schema.generated.ts";
import { lenField, record, varintField } from "./encode.ts";
import { GAP, merge, reference, stored, tableObjects, type TableSpec, u32, utf8 } from "./table.ts";

const STORAGE = FIELDS["TSWP.StorageArchive"];
const PROPERTIES = FIELDS["TSWP.CharacterStylePropertiesArchive"];
const LABEL = ENUMS["TSWP.ListStyleArchive.LabelType"];
const NUMBER = ENUMS["TSWP.ListStyleArchive.NumberType"];
const SCRIPT = ENUMS["TSWP.CharacterStylePropertiesArchive.SuperscriptType"];
const CAPS = ENUMS["TSWP.CharacterStylePropertiesArchive.CapitalizationType"];

/** An archived object of the message named `type`. */
const object = (id: number, type: keyof typeof TYPE_IDS, payload: ReadonlyArray<number>) =>
  record(id, [{ type: TYPE_IDS[type][0], payload }]);

/** A table's `[index, object]` entries; an entry without an object has none. */
type ObjectEntries = ReadonlyArray<readonly [index: number, id?: number]>;
type NumberEntries = ReadonlyArray<readonly [index: number, first: number]>;

interface StorageSpec {
  readonly paragraphs?: ObjectEntries;
  readonly lists?: ObjectEntries;
  readonly levels?: NumberEntries;
  readonly starts?: NumberEntries;
  readonly characters?: ObjectEntries;
  readonly fields?: ObjectEntries;
  readonly attachments?: ObjectEntries;
  readonly footnotes?: ObjectEntries;
}

const objectTable = (field: number, entries: ObjectEntries = []) =>
  lenField(
    field,
    entries.flatMap(([index, id]) =>
      lenField(1, [...varintField(1, index), ...(id === undefined ? [] : reference(2, id))]),
    ),
  );
const numberTable = (field: number, entries?: NumberEntries) =>
  entries === undefined
    ? []
    : lenField(
        field,
        entries.flatMap(([index, first]) =>
          lenField(1, [...varintField(1, index), ...varintField(2, first), ...varintField(3, 0)]),
        ),
      );

const storage = (id: number, text: string, spec: StorageSpec = {}) =>
  object(id, "TSWP.StorageArchive", [
    ...varintField(STORAGE.kind, ENUMS["TSWP.StorageArchive.KindType"].BODY),
    ...lenField(STORAGE.text, utf8(text)),
    ...objectTable(STORAGE.table_para_style, spec.paragraphs),
    ...numberTable(STORAGE.table_para_data, spec.levels),
    ...objectTable(STORAGE.table_list_style, spec.lists),
    ...objectTable(STORAGE.table_char_style, spec.characters),
    ...objectTable(STORAGE.table_attachment, spec.attachments),
    ...objectTable(STORAGE.table_smartfield, spec.fields),
    ...numberTable(STORAGE.table_para_starts, spec.starts),
    ...objectTable(STORAGE.table_footnote, spec.footnotes),
  ]);

interface StyleSpec {
  readonly identifier?: string;
  readonly name?: string;
  readonly parent?: number;
  readonly properties?: Partial<Record<keyof typeof PROPERTIES, number>>;
}

const base = ({ identifier, name, parent }: StyleSpec) =>
  lenField(1, [
    ...(name === undefined ? [] : lenField(FIELDS["TSS.StyleArchive"].name, utf8(name))),
    ...(identifier === undefined
      ? []
      : lenField(FIELDS["TSS.StyleArchive"].style_identifier, utf8(identifier))),
    ...(parent === undefined ? [] : reference(FIELDS["TSS.StyleArchive"].parent, parent)),
  ]);

const textStyle =
  (type: "TSWP.ParagraphStyleArchive" | "TSWP.CharacterStyleArchive") =>
  (id: number, spec: StyleSpec) =>
    object(id, type, [
      ...base(spec),
      ...lenField(
        FIELDS[type].char_properties,
        Object.entries(PROPERTIES).flatMap(([name, field]) => {
          const value = Object.entries(spec.properties ?? {}).find(([key]) => key === name)?.[1];
          return value === undefined ? [] : varintField(field, value);
        }),
      ),
    ]);
const paragraphStyle = textStyle("TSWP.ParagraphStyleArchive");
const characterStyle = textStyle("TSWP.CharacterStyleArchive");

const listStyle = (
  id: number,
  labels: ReadonlyArray<number>,
  numbers: ReadonlyArray<number> = [],
  parent?: number,
) =>
  object(id, "TSWP.ListStyleArchive", [
    ...base(parent === undefined ? {} : { parent }),
    ...labels.flatMap((n) => varintField(FIELDS["TSWP.ListStyleArchive"].label_types, n)),
    ...numbers.flatMap((n) => varintField(FIELDS["TSWP.ListStyleArchive"].number_types, n)),
  ]);

const attachment = (id: number, drawable: number) =>
  object(id, "TSWP.DrawableAttachmentArchive", reference(1, drawable));
const textBox = (id: number, owned: number) =>
  object(
    id,
    "TSWP.ShapeInfoArchive",
    reference(FIELDS["TSWP.ShapeInfoArchive"].owned_storage, owned),
  );

/** A Pages package whose body is storage 20. */
const pages = (
  objects: ReadonlyArray<ReadonlyArray<number>>,
  files: Record<string, Uint8Array> = {},
): Content =>
  bytes(
    zipSync({
      "Index/Document.iwa": chunk(
        new Uint8Array(record(1, [{ type: 10000, payload: reference(4, 20) }])),
      ),
      "Index/Tables/Text.iwa": chunk(new Uint8Array(objects.flat())),
      ...files,
    }),
  );

const read = (input: Content, lenient = false) =>
  Effect.map(
    collectDiagnostics(Pages.makePagesReader({ lenient: Option.some(lenient) }).read(input)),
    ([doc, diagnostics]) => ({ doc, codes: diagnostics.map((d) => d.code) }),
  );

const blocksOf = (...objects: ReadonlyArray<ReadonlyArray<number>>) =>
  Effect.map(read(pages(objects)), ({ doc }) => doc.blocks);

const text = (value: string): ReadonlyArray<Inline> => [str(value)];

const hyperlink = (id: number, url: string) =>
  object(id, "TSWP.HyperlinkFieldArchive", lenField(2, utf8(url)));

const footnote = (id: number, contained: number) =>
  object(id, "TSWP.FootnoteReferenceAttachmentArchive", reference(2, contained));

const ordered = (
  items: ReadonlyArray<ReadonlyArray<Block>>,
  start: Option.Option<number> = Option.none(),
) =>
  new OrderedList({
    items,
    start,
    numberStyle: Option.some("upper-roman"),
    numberDelim: Option.some("one-paren"),
  });

const picture = (id: number, data: number, alt: string) =>
  object(id, "TSD.ImageArchive", [
    ...lenField(1, lenField(FIELDS["TSD.DrawableArchive"].accessibility_description, utf8(alt))),
    ...lenField(FIELDS["TSD.ImageArchive"].data, varintField(1, data)),
  ]);

const MODEL = FIELDS["TST.TableModelArchive"];

const tables = (spec: TableSpec) =>
  pages([
    tableObjects(100, spec),
    attachment(80, 100),
    storage(20, "\uFFFC", { attachments: [[0, 80]] }),
  ]);

const cellOf = (...content: ReadonlyArray<Block>) => new TableCell({ content });

const size = (rows: number, columns: number) => [
  ...varintField(MODEL.number_of_rows, rows),
  ...varintField(MODEL.number_of_columns, columns),
];

describe("Pages paragraphs", () => {
  it.effect("are headings by their style's identifier, through its variations", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        paragraphStyle(30, { identifier: "text-9-paragraphstyle-Title", name: "Titel" }),
        paragraphStyle(31, {
          identifier: "text-11-paragraphstyle-Heading 1",
          name: "Überschrift",
          properties: { bold: 1 },
        }),
        paragraphStyle(32, { identifier: "text-13-paragraphstyle-Heading 3" }),
        paragraphStyle(33, { parent: 32, properties: { italic: 1 } }),
        paragraphStyle(34, { name: "Heading 9" }),
        paragraphStyle(35, { name: "Heading Red" }),
        // the paragraph after an entry without a style keeps the style before it
        storage(20, "A\nB\nC\nD\nE\nF", {
          paragraphs: [[0, 30], [2, 31], [4, 33], [6, 34], [8, 35], [10]],
        }),
      );
      expect(blocks).toEqual([
        header(1, text("A")),
        header(1, text("B")),
        header(3, text("C")),
        header(6, text("D")),
        para(text("E")),
        para(text("F")),
      ]);
    }),
  );

  it.effect("end their styles' search in a cycle of parents", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        paragraphStyle(30, { parent: 31 }),
        paragraphStyle(31, { parent: 30 }),
        storage(20, "A", { paragraphs: [[0, 30]] }),
      );
      expect(blocks).toEqual([para(text("A"))]);
    }),
  );

  it.effect("keep line breaks, and count characters as UTF-16 units", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        characterStyle(40, { properties: { bold: 1 } }),
        storage(20, "😀 a\u2028bc\n\u2028", { characters: [[0], [3, 40], [6]] }),
      );
      expect(blocks).toEqual([
        para([str("😀 "), strong([str("a"), lineBreak(), str("b")]), str("c")]),
      ]);
    }),
  );
});

describe("Pages character styles", () => {
  const styled = (
    properties: NonNullable<StyleSpec["properties"]>,
    paragraph: NonNullable<StyleSpec["properties"]> = {},
  ) =>
    blocksOf(
      paragraphStyle(30, { properties: paragraph }),
      characterStyle(40, { properties }),
      storage(20, "x", { paragraphs: [[0, 30]], characters: [[0, 40]] }),
    );

  const cases: ReadonlyArray<
    readonly [
      string,
      NonNullable<StyleSpec["properties"]>,
      (content: ReadonlyArray<Inline>) => Inline,
    ]
  > = [
    ["bold", { bold: 1 }, strong],
    ["italic", { italic: 1 }, emph],
    ["underline", { underline: 2 }, underline],
    ["strikethrough", { strikethru: 1 }, strikeout],
    ["superscript", { superscript: SCRIPT.kSuperscript }, superscript],
    ["subscript", { superscript: SCRIPT.kSubscript }, subscript],
    ["small capitals", { capitalization: CAPS.kSmallCaps }, smallCaps],
  ];
  it.effect.each(cases)("read %s", ([, properties, wrap]) =>
    Effect.gen(function* () {
      expect(yield* styled(properties)).toEqual([para([wrap(text("x"))])]);
      // the same from the paragraph's style
      expect(yield* styled({}, properties)).toEqual([para([wrap(text("x"))])]);
    }),
  );

  it.effect("override their paragraph's, and their parents'", () =>
    Effect.gen(function* () {
      expect(yield* styled({ bold: 0 }, { bold: 1, italic: 1 })).toEqual([para([emph(text("x"))])]);
      const blocks = yield* blocksOf(
        characterStyle(40, { properties: { bold: 1, italic: 1 } }),
        characterStyle(41, { parent: 40, properties: { italic: 0 } }),
        storage(20, "x", { characters: [[0, 41]] }),
      );
      expect(blocks).toEqual([para([strong(text("x"))])]);
    }),
  );

  it.effect("leave a heading's own look out, and join runs that look alike", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        paragraphStyle(30, { name: "Heading", properties: { bold: 1 } }),
        characterStyle(40, { properties: { italic: 1 } }),
        characterStyle(41, { properties: { italic: 1, font_size: 1 } }),
        storage(20, "abcd", {
          paragraphs: [[0, 30]],
          characters: [[0], [1, 40], [2, 41], [3]],
        }),
      );
      expect(blocks).toEqual([header(1, [str("a"), emph(text("bc")), str("d")])]);
    }),
  );

  it.effect("are inside links, whose underline is not kept", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        characterStyle(40, { properties: { underline: 1 } }),
        characterStyle(41, { properties: { underline: 1, bold: 1 } }),
        hyperlink(50, "https://a.example"),
        hyperlink(51, "https://b.example"),
        storage(20, "abcde", {
          characters: [
            [0, 40],
            [1, 41],
            [2, 40],
          ],
          fields: [[0, 50], [2, 51], [3], [4, 99]],
        }),
      );
      expect(blocks).toEqual([
        para([
          link([str("a"), strong(text("b"))], "https://a.example"),
          link(text("c"), "https://b.example"),
          underline(text("de")),
        ]),
      ]);
    }),
  );
});

describe("Pages lists", () => {
  const bullets = listStyle(60, [LABEL.kString, LABEL.kImage]);
  const numbered = listStyle(
    61,
    [LABEL.kNumber, LABEL.kNumber],
    [NUMBER.kRomanUpperRightParen, NUMBER.kHiraganaDecimalKind],
  );
  const none = listStyle(62, [LABEL.kNone]);
  it.effect("nest by level, and end at a paragraph without a label", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        bullets,
        none,
        storage(20, "a\nb\nc\nd", {
          lists: [
            [0, 60],
            [6, 62],
          ],
          levels: [
            [0, 0],
            [2, 1],
            [4, 0],
          ],
        }),
      );
      expect(blocks).toEqual([
        bulletList([[plainText("a"), bulletList([[plainText("b")]])], [plainText("c")]]),
        para(text("d")),
      ]);
    }),
  );

  it.effect("are numbered by their style, inherited, from the number they start at", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        numbered,
        listStyle(63, [], [], 61),
        storage(20, "a\nb\nc\nd", {
          lists: [[0, 63]],
          levels: [
            [0, 0],
            [6, 1],
          ],
          starts: [
            [0, 1],
            [2, 0],
            [4, 5],
            [6, 1],
          ],
        }),
      );
      expect(blocks).toEqual([
        ordered([[plainText("a")], [plainText("b")]]),
        ordered([[plainText("c"), new OrderedList({ items: [[plainText("d")]] })]], Option.some(5)),
      ]);
    }),
  );

  it.effect("continue after another paragraph, when the storage says they do", () =>
    Effect.gen(function* () {
      const lists: ObjectEntries = [
        [0, 61],
        [4, 62],
        [6, 61],
      ];
      const continued = yield* blocksOf(
        numbered,
        none,
        storage(20, "a\nb\n-\nc", {
          lists,
          starts: [
            [0, 1],
            [2, 0],
          ],
        }),
      );
      expect(continued.at(-1)).toEqual(ordered([[plainText("c")]], Option.some(3)));
      const unsaid = yield* blocksOf(numbered, none, storage(20, "a\nb\n-\nc", { lists }));
      expect(unsaid.at(-1)).toEqual(ordered([[plainText("c")]]));
    }),
  );

  it.effect("leave numbered headings as headings", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        numbered,
        paragraphStyle(30, { name: "Heading 2" }),
        storage(20, "a", { lists: [[0, 61]], paragraphs: [[0, 30]] }),
      );
      expect(blocks).toEqual([header(2, text("a"))]);
    }),
  );
});

describe("Pages objects placed in the text", () => {
  /** A 1 by 1 GIF. */
  const gif = new Uint8Array([...utf8("GIF89a"), 1, 0, 1, 0, 0, 0, 0]);
  const DATA = FIELDS["TSP.DataInfo"];
  const metadata = (...files: ReadonlyArray<readonly [id: number, name: string]>) =>
    chunk(
      new Uint8Array(
        object(
          2,
          "TSP.PackageMetadata",
          files.flatMap(([id, name]) =>
            lenField(FIELDS["TSP.PackageMetadata"].datas, [
              ...varintField(DATA.identifier, id),
              ...lenField(DATA.preferred_file_name, utf8(`my ${name}`)),
              ...lenField(DATA.file_name, utf8(name)),
            ]),
          ),
        ),
      ),
    );
  it.effect("are images, held as resources", () =>
    Effect.gen(function* () {
      const input = pages(
        [
          picture(70, 5, "A dot"),
          picture(71, 6, ""),
          picture(72, 7, "Lost"),
          attachment(80, 70),
          attachment(81, 71),
          attachment(82, 72),
          storage(20, "a\uFFFC\n\uFFFC\n\uFFFC", {
            attachments: [
              [1, 80],
              [3, 81],
              [5, 82],
            ],
          }),
        ],
        {
          "Index/Metadata.iwa": metadata([5, "dot.gif"], [6, "scan.TIFF"], [7, "lost.png"]),
          "Data/dot.gif": gif,
          "Data/scan.TIFF": new Uint8Array([1, 2]),
        },
      );
      const { doc, codes } = yield* read(input);
      expect(codes).toEqual(["pages.attachmentsSkipped"]);
      const urls = doc.blocks.flatMap((b) =>
        Predicate.isTagged(b, "Para")
          ? b.content.flatMap((i) => (Predicate.isTagged(i, "Image") ? [i.target.url] : []))
          : [],
      );
      expect(doc.blocks).toEqual([
        para([str("a"), image(urls[0] ?? "", text("A dot"))]),
        para([image(urls[1] ?? "", text(""))]),
      ]);
      expect(
        urls.map((url) =>
          Option.map(resourceOf(doc, url), (r) => [r.mediaType, Option.getOrNull(r.filename)]),
        ),
      ).toEqual([
        Option.some(["image/gif", "my dot.gif"]),
        Option.some(["image/tiff", "my scan.TIFF"]),
      ]);
    }),
  );

  it.effect("are text boxes, read once and in place, in their list item too", () =>
    Effect.gen(function* () {
      const { doc, codes } = yield* read(
        pages([
          listStyle(60, [LABEL.kString]),
          textBox(70, 21),
          textBox(71, 22),
          attachment(80, 70),
          attachment(81, 71),
          // the box in the second one is the second one itself
          storage(21, "In a list"),
          storage(22, "In the text\n\uFFFC", { attachments: [[12, 81]] }),
          listStyle(62, [LABEL.kNone]),
          storage(20, "a\uFFFC\nb\uFFFC\nc", {
            lists: [
              [0, 60],
              [3, 62],
            ],
            attachments: [
              [1, 80],
              [4, 81],
            ],
          }),
        ]),
      );
      expect(doc.blocks).toEqual([
        bulletList([[plainText("a"), para(text("In a list"))]]),
        para(text("b")),
        para(text("In the text")),
        para(text("c")),
      ]);
      expect(codes).toEqual(["pages.attachmentsSkipped"]);
    }),
  );

  it.effect("are footnotes, whatever character marks them", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        footnote(80, 21),
        footnote(81, 22),
        storage(21, "\u000EFirst"),
        storage(22, "Second"),
        storage(20, "a\u000Eb\uFFFC", {
          footnotes: [
            [1, 80],
            [3, 81],
          ],
        }),
      );
      expect(blocks).toEqual([
        para([str("a"), note([para(text("First"))]), str("b"), note([para(text("Second"))])]),
      ]);
    }),
  );

  const TEXT = stored(3, 0x8, u32(1));
  const RICH = stored(9, 0x10, u32(1));
  it.effect("are tables, with their headers, name, empty cells and styled text", () =>
    Effect.gen(function* () {
      const { doc, codes } = yield* read(
        tables({
          name: "Costs",
          rows: [
            [TEXT, []],
            [RICH, TEXT],
            [[], []],
            [TEXT, TEXT],
          ].map((row) => row.map((cell) => (Arr.isReadonlyArrayEmpty(cell) ? stored(0, 0) : cell))),
          model: [
            ...varintField(MODEL.table_name_enabled, 1),
            ...varintField(MODEL.number_of_header_rows, 1),
            ...varintField(MODEL.number_of_footer_rows, 1),
          ],
        }),
      );
      const one = () => cellOf(plainText("one"));
      expect(doc.blocks).toEqual([
        new Table({
          caption: Option.some(text("Costs")),
          colSpecs: [],
          head: [new TableRow({ cells: [one(), cellOf()] })],
          body: [
            new TableRow({ cells: [cellOf(para(text("a")), para(text("b"))), one()] }),
            new TableRow({ cells: [cellOf(), cellOf()] }),
          ],
          foot: [new TableRow({ cells: [one(), one()] })],
        }),
      ]);
      // the object placed in the rich text cell, which names nothing
      expect(codes).toEqual(["pages.attachmentsSkipped"]);
    }),
  );

  it.effect("are tables whose merged cells span, the ones they cover left out", () =>
    Effect.gen(function* () {
      const { doc } = yield* read(
        tables({
          rows: [
            [TEXT, GAP, TEXT],
            [GAP, GAP, TEXT],
          ],
          model: lenField(MODEL.merge_owner, lenField(2, merge([0, 1], [0, 1]))),
        }),
      );
      const one = [plainText("one")];
      const merged = new TableCell({
        rowSpan: Option.some(2),
        colSpan: Option.some(2),
        content: one,
      });
      expect(doc.blocks).toEqual([
        new Table({
          colSpecs: [],
          head: [],
          body: [
            new TableRow({ cells: [merged, cellOf(...one)] }),
            new TableRow({ cells: [cellOf(...one)] }),
          ],
          foot: [],
        }),
      ]);
    }),
  );

  it.effect("are tables without the empty cells around a huge one's", () =>
    Effect.gen(function* () {
      const { doc } = yield* read(
        tables({ rows: [[TEXT], [GAP, TEXT]], model: size(1_000_000, 1000) }),
      );
      expect(doc.blocks).toEqual([
        new Table({
          colSpecs: [],
          head: [],
          body: [
            new TableRow({ cells: [cellOf(plainText("one")), cellOf()] }),
            new TableRow({ cells: [cellOf(), cellOf(plainText("one"))] }),
          ],
          foot: [],
        }),
      ]);
    }),
  );

  it.effect("are left out when malformed, if lenient", () =>
    Effect.gen(function* () {
      const broken = tables({ rows: [[stored(3, 0x8)]] });
      const failure = yield* Effect.flip(read(broken));
      expect(failure.reason).toContain("Truncated");
      const { doc, codes } = yield* read(broken, true);
      expect(doc.blocks).toEqual([]);
      expect(codes).toEqual(["pages.tableMalformed"]);
    }),
  );
});

// `plain` is the lead block of a list item made of more than text
describe("Pages list items", () => {
  it.effect("keep their styling", () =>
    Effect.gen(function* () {
      const blocks = yield* blocksOf(
        listStyle(60, [LABEL.kString]),
        characterStyle(40, { properties: { bold: 1 } }),
        storage(20, "ab", { lists: [[0, 60]], characters: [[0, 40], [1]] }),
      );
      expect(blocks).toEqual([bulletList([[plain([strong(text("a")), str("b")])]])]);
    }),
  );
});
