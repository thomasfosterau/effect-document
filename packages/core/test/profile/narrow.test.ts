import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import {
  Attributes,
  Style,
  FontProps,
  cell,
  cellAt,
  CellText,
  CodeBlock,
  MergeRange,
  DefinitionItem,
  DefinitionList,
  Emph,
  Header,
  type Block,
  HorizontalRule,
  type Inline,
  LineBreak,
  LineBlock,
  Link,
  Note,
  Placeholder,
  Quoted,
  document,
  header,
  para,
  str,
  strong,
  sheetRow,
  slide,
  table as proseTable,
  Space,
  slideShow,
  textBox,
  worksheet,
  blocksToText,
  SheetColumn,
  SheetRow,
  Table,
  TableCell,
  TableRow,
  isPlainRow,
  rowsOf,
  Worksheet,
} from "../../src/schema/index.ts";
import {
  Profiles,
  collectFeatures,
  defineProfile,
  narrow,
  widen,
} from "../../src/profile/index.ts";

describe("widen", () => {
  test("is an identity at runtime", () => {
    // start from a branded Doc<CsvFeature> (a bare Document has no brand)
    const { document: doc } = narrow(document([worksheet("S", [[cell.text("a")]])]), Profiles.Csv);
    expect(widen(doc)).toBe(doc);
  });
});

describe("narrow: spreadsheet -> csv (the Excel -> CSV case)", () => {
  const excel = document([
    worksheet("Jan", [
      [cell.text("item"), cell.date(DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"))],
      [cell.formula("=A1", "cached"), cell.number(3)],
    ]),
    worksheet("Feb", [[cell.number(9)]]),
  ]);

  test("drops extra sheets, converts dates & formulas, and reports the loss", () => {
    const { document: csv, loss } = narrow(excel, Profiles.Csv);

    // only the first worksheet survives
    const worksheets = csv.blocks.filter((block) => Predicate.isTagged(block, "Worksheet"));
    expect(worksheets).toHaveLength(1);

    // the date became text, the formula became its cached result
    const [firstRow, secondRow] = worksheets[0]!.rows;
    expect(Option.map(cellAt(firstRow!, 1), (sheetCell) => sheetCell._tag)).toEqual(
      Option.some("CellText"),
    );
    expect(cellAt(secondRow!, 0)).toEqual(Option.some(cell.text("cached")));

    // the loss report names exactly what changed
    const features = loss.entries.map((entry) => entry.feature);
    expect(features).toEqual(
      expect.arrayContaining(["sheet.multiple", "cell.date", "cell.formula"]),
    );
    expect(loss.isLossless).toBe(false);

    // and the result actually conforms to the CSV profile
    expect(Profiles.Csv.is(csv)).toBe(true);
  });

  test("a formula's result keeps its type, where the profile has it", () => {
    const doc = document([
      worksheet("S", [[cell.formula("1+1", 2), cell.formula("1/0", cell.error("#DIV/0!"))]]),
    ]);
    const { document: csv, loss } = narrow(doc, Profiles.Csv);
    const [sheet] = csv.blocks;
    assert(Predicate.isTagged(sheet, "Worksheet"));
    expect(rowsOf(sheet)[0]?.cells).toEqual([cell.number(2), cell.text("#DIV/0!")]);
    expect(loss.entries.map((entry) => entry.feature)).toEqual([
      "cell.formula",
      "cell.formula",
      "cell.error",
    ]);
  });

  test("a document already in the target profile narrows losslessly", () => {
    const plain = document([worksheet("S", [[cell.text("a"), cell.number(1)]])]);
    const { loss, document: out } = narrow(plain, Profiles.Csv);
    expect(loss.isLossless).toBe(true);
    expect(Profiles.Csv.is(out)).toBe(true);
  });
});

describe("narrow: prose -> markdown subset", () => {
  test("unwraps unsupported inline formatting to text", () => {
    // Markdown allows strong but not, say, smallCaps; use an attr the profile lacks.
    const doc = document([para([str("hello "), strong([str("world")])])]);
    const { document: md } = narrow(doc, Profiles.Markdown);
    expect(Profiles.Markdown.is(md)).toBe(true);
    expect(blocksToText(md.blocks)).toBe("hello world");
  });

  test("a heading is preserved when the target supports it", () => {
    const doc = document([header(1, [str("Title")])]);
    const { loss, document: md } = narrow(doc, Profiles.Markdown);
    expect(loss.isLossless).toBe(true);
    expect(md.blocks[0]!._tag).toBe("Header");
  });
});

describe("narrow: attributes", () => {
  const attr = Attributes.make({
    id: Option.some("intro"),
    classes: Option.some(["lead"]),
    style: Option.some(
      Style.make({ font: Option.some(FontProps.make({ bold: Option.some(true) })) }),
    ),
    data: Option.some({ source: "import" }),
  });

  test("keeps the facets the target allows and reports each one it drops, in order", () => {
    const doc = document([
      new Header({ level: 1, attr: Option.some(attr), content: [str("Title")] }),
    ]);
    const { document: md, loss } = narrow(doc, Profiles.Markdown);
    const block = md.blocks[0];
    assert(Predicate.isTagged(block, "Header"));
    expect(block.attr).toEqual(
      Option.some(Attributes.make({ id: Option.some("intro"), classes: Option.some(["lead"]) })),
    );
    expect(loss.entries.map((entry) => [entry.feature, entry.action])).toEqual([
      ["attr.style", "dropped"],
      ["attr.keyValue", "dropped"],
    ]);
  });

  test("an attribute set with nothing left is removed entirely", () => {
    const doc = document([
      new Header({
        level: 1,
        attr: Option.some(Attributes.make({ style: attr.style, classes: Option.some([]) })),
        content: [str("T")],
      }),
    ]);
    const { document: md } = narrow(doc, Profiles.Markdown);
    const block = md.blocks[0];
    assert(Predicate.isTagged(block, "Header"));
    expect(block.attr).toEqual(Option.none());
  });
});

describe("narrow: column-level styling", () => {
  // a profile allowing column metadata but not styling
  const Columns = defineProfile("columns", [
    "sheet.worksheet",
    "sheet.columns",
    "cell.text",
    "cell.number",
  ] as const);

  test("strips per-column styles the target can't represent (and reports it)", () => {
    const doc = document([
      new Worksheet({
        name: "S",
        columns: [
          new SheetColumn({
            width: Option.some(10),
            style: Option.some(
              Style.make({ font: Option.some(FontProps.make({ bold: Option.some(true) })) }),
            ),
          }),
        ],
        rows: [sheetRow(0, [cell.text("a")])],
        merges: [],
      }),
    ]);
    const { document: out, loss } = narrow(doc, Columns);
    expect(Columns.is(out)).toBe(true); // must actually conform
    expect(loss.entries.some((entry) => entry.feature === "cell.style")).toBe(true);
  });
});

describe("narrow: hidden rows, columns and worksheets", () => {
  // column and row metadata, but nothing hidden
  const Shown = defineProfile("shown", [
    "sheet.worksheet",
    "sheet.multiple",
    "sheet.columns",
    "cell.text",
  ] as const);

  test("shows what the target can't hide, one loss entry for each kind", () => {
    const hidden = new Worksheet({
      name: "H",
      columns: [
        new SheetColumn({ width: Option.some(10), hidden: Option.some(true) }),
        new SheetColumn({ hidden: Option.some(true) }),
      ],
      rows: [
        new SheetRow({
          index: 0,
          cells: [cell.text("a")],
          hidden: Option.some(true),
          height: Option.some(30),
        }),
      ],
      merges: [],
      visibility: Option.some("veryHidden"),
    });
    const { document: out, loss } = narrow(document([worksheet("S", [["x"]]), hidden]), Shown);
    expect(Shown.is(out)).toBe(true);
    const ws = out.blocks[1];
    assert(Predicate.isTagged(ws, "Worksheet"));
    expect(ws.visibility).toEqual(Option.none());
    expect(ws.columns.map((column) => [column.width, column.hidden])).toEqual([
      [Option.some(10), Option.none()],
      [Option.none(), Option.none()],
    ]);
    const [row] = ws.rows;
    assert(row !== undefined && !isPlainRow(row));
    expect([row.hidden, row.height]).toEqual([Option.none(), Option.some(30)]);
    expect(
      loss.entries.filter((entry) => entry.feature === "sheet.hidden").map((entry) => entry.detail),
    ).toEqual(['hidden worksheet "H" shown', "hidden columns shown", "hidden rows shown"]);
  });

  test("a profile with sheet.hidden keeps all three, losslessly", () => {
    const Hides = defineProfile("hides", [
      "sheet.worksheet",
      "sheet.columns",
      "sheet.hidden",
      "cell.text",
    ] as const);
    const ws = new Worksheet({
      name: "H",
      columns: [new SheetColumn({ hidden: Option.some(true) })],
      rows: [new SheetRow({ index: 0, cells: [cell.text("a")], hidden: Option.some(true) })],
      merges: [],
      visibility: Option.some("hidden"),
    });
    const doc = document([ws]);
    expect(Hides.is(doc)).toBe(true);
    const { document: out, loss } = narrow(doc, Hides);
    expect(out.blocks[0]).toBe(ws);
    expect(loss.isLossless).toBe(true);
  });
});

describe("narrow: spreadsheet -> prose", () => {
  test("converts a worksheet to a prose table", () => {
    const doc = document([worksheet("S", [[cell.text("a"), cell.number(1)]])]);
    const { document: prose, loss } = narrow(doc, Profiles.Markdown);
    expect(prose.blocks[0]!._tag).toBe("Table");
    expect(loss.entries.some((entry) => entry.feature === "sheet.worksheet")).toBe(true);
  });
});

const cellOf = (text: string, rowSpan?: number, colSpan?: number) =>
  new TableCell({
    content: [para([str(text)])],
    rowSpan: Option.fromUndefinedOr(rowSpan),
    colSpan: Option.fromUndefinedOr(colSpan),
  });

describe("narrow: prose tables", () => {
  const merged = document([
    new Table({
      caption: Option.some([str("Sales")]),
      colSpecs: [],
      head: [],
      body: [
        new TableRow({ cells: [cellOf("a", 2, 2), cellOf("b")] }),
        new TableRow({ cells: [cellOf("c")] }),
      ],
      foot: [],
    }),
  ]);

  test("a worksheet keeps the merged cells in place, and reports the caption it loses", () => {
    const { document: out, loss } = narrow(merged, Profiles.Spreadsheet);
    const [sheet] = out.blocks;
    assert(sheet !== undefined && Predicate.isTagged(sheet, "Worksheet"));
    expect(
      sheet.merges.map((merge) => [merge.fromRow, merge.fromCol, merge.toRow, merge.toCol]),
    ).toEqual([[0, 0, 1, 1]]);
    expect(rowsOf(sheet).map((row) => [0, 1, 2].map((code) => cellAt(row, code)))).toEqual([
      [Option.some(cell.text("a")), Option.none(), Option.some(cell.text("b"))],
      [Option.none(), Option.none(), Option.some(cell.text("c"))],
    ]);
    expect(loss.entries.filter((entry) => entry.action === "dropped")).toMatchObject([
      { feature: "block.table", path: [0, "caption"] },
    ]);
  });

  test("paragraphs start with the caption, and leave covered positions empty", () => {
    const Text = defineProfile("text", ["block.para", "inline.str"]);
    const { document: out } = narrow(merged, Text);
    expect(out.blocks.map((block) => blocksToText([block]))).toEqual(["Sales", "a\t\tb", "\t\tc"]);
  });
});

describe("narrow: a worksheet's look in a prose table", () => {
  const look = Style.make({
    font: Option.some(FontProps.make({ bold: Option.some(true) })),
    background: Option.some("#FFEE00"),
    align: Option.some("right"),
    wrap: Option.some(true),
    numberFormat: Option.some("0.0"),
  });
  const sheet = document([
    new Worksheet({
      name: "S",
      columns: [],
      rows: [
        sheetRow(0, [new CellText({ value: "a", style: Option.some(look) }), cell.text("b")]),
        sheetRow(1, [cell.text("hidden"), cell.text("c")]),
      ],
      merges: [
        new MergeRange({ fromRow: 0, fromCol: 0, toRow: 1, toCol: 0 }),
        // over the one before it
        new MergeRange({ fromRow: 1, fromCol: 0, toRow: 1, toCol: 1 }),
      ],
    }),
  ]);

  test("keeps merged cells, alignment, shading and bold, and reports a covered value", () => {
    const { document: out, loss } = narrow(sheet, Profiles.Html);
    const [table] = out.blocks;
    assert(table !== undefined && Predicate.isTagged(table, "Table"));
    expect(table.body.map((row) => row.cells.length)).toEqual([2, 1]);
    expect(table.body[0]?.cells[0]).toMatchObject({
      rowSpan: Option.some(2),
      colSpan: Option.none(),
      align: Option.some("right"),
      attr: Option.some(
        Attributes.make({ style: Option.some(Style.make({ background: look.background })) }),
      ),
      content: [{ content: [strong([str("a")])] }],
    });
    expect(loss.entries.filter((entry) => entry.action === "dropped")).toMatchObject([
      { feature: "cell.text", path: [0, "A2"] },
    ]);
  });

  test("a cell's style and alignment go back to a worksheet", () => {
    const { document: prose } = narrow(sheet, Profiles.Html);
    const [back] = narrow(prose, Profiles.Spreadsheet).document.blocks;
    assert(back !== undefined && Predicate.isTagged(back, "Worksheet"));
    const [row] = rowsOf(back);
    assert(row !== undefined);
    expect(Option.flatMap(cellAt(row, 0), (sheetCell) => sheetCell.style)).toEqual(
      Option.some(Style.make({ background: look.background, align: look.align })),
    );
  });
});

const quoted = (content: Inline) => new Quoted({ quoteType: "double", content: [content] });
const linked = (content: Inline) =>
  new Link({ content: [new Emph({ content: [content] })], target: { url: "u" } });

describe("narrow: structural rules (notWithin)", () => {
  const BoldHeadings = defineProfile(
    "bold-headings",
    ["block.para", "block.header", "inline.str", "inline.space", "inline.strong"],
    {
      notWithin: Option.some([
        { feature: "inline.strong", within: "block.header", reason: "headings are bold" },
      ]),
    },
  );

  test("unwraps a feature inside the node a rule keeps it out of, giving the rule's reason", () => {
    const doc = document([header(1, [str("a "), strong([str("b")])])]);
    const { document: out, loss } = narrow(doc, BoldHeadings);
    expect(out.blocks).toEqual([header(1, [str("a "), str("b")])]);
    expect(loss.isLossless).toBe(false);
    expect(loss.entries).toEqual([
      {
        feature: "inline.strong",
        action: "converted",
        detail: "Strong unwrapped to its text: headings are bold",
        severity: "converted",
        path: [0, 1],
      },
    ]);
    expect(BoldHeadings.is(out)).toBe(true);
  });

  test("a note is a text of its own, out of reach of the rules for what it is in", () => {
    const WithNotes = defineProfile(
      "with-notes",
      ["block.para", "block.header", "inline.str", "inline.strong", "inline.note"],
      {
        notWithin: Option.some([
          { feature: "inline.strong", within: "block.header", reason: "headings are bold" },
          { feature: "inline.note", within: "inline.note", reason: "notes have no notes" },
        ]),
      },
    );
    const bold = para([strong([str("b")])]);
    const kept = document([header(1, [str("a"), new Note({ content: [bold] })])]);
    expect(WithNotes.is(kept)).toBe(true);
    expect(narrow(kept, WithNotes).loss.isLossless).toBe(true);

    const nested = new Note({ content: [para([str("c"), new Note({ content: [bold] })])] });
    const { document: out, loss } = narrow(document([header(1, [nested])]), WithNotes);
    expect(WithNotes.is(document([header(1, [nested])]))).toBe(false);
    expect(out.blocks).toEqual([
      header(1, [
        new Note({
          content: [para([str("c"), new Space({}), str("["), strong([str("b")]), str("]")])],
        }),
      ]),
    ]);
    expect(loss.entries.map(({ detail }) => detail)).toEqual([
      "note converted to text in brackets: notes have no notes",
    ]);
  });

  test("unwraps one inside an inline, whichever the inline is", () => {
    const PlainLinks = defineProfile(
      "plain-links",
      ["block.para", "inline.str", "inline.strong", "inline.emph", "inline.link", "inline.quoted"],
      {
        notWithin: Option.some([
          { feature: "inline.strong", within: "inline.link", reason: "links are bold" },
          { feature: "inline.strong", within: "inline.quoted", reason: "quotations are bold" },
        ]),
      },
    );
    const bold = strong([str("b")]);
    const { document: out, loss } = narrow(
      document([para([linked(bold), quoted(bold), bold])]),
      PlainLinks,
    );
    expect(out.blocks).toEqual([para([linked(str("b")), quoted(str("b")), bold])]);
    expect(loss.entries.map(({ detail }) => detail)).toEqual([
      "Strong unwrapped to its text: links are bold",
      "Strong unwrapped to its text: quotations are bold",
    ]);
    expect(PlainLinks.is(out)).toBe(true);
  });

  test("keeps the feature outside that node", () => {
    const doc = document([para([str("a "), strong([str("b")])])]);
    const { loss } = narrow(doc, BoldHeadings);
    expect(loss.isLossless).toBe(true);
  });

  test("a heading narrowed to a paragraph keeps its Strong", () => {
    const NoHeadings = defineProfile(
      "no-headings",
      ["block.para", "inline.str", "inline.space", "inline.strong"],
      {
        notWithin: Option.some([
          { feature: "inline.strong", within: "block.header", reason: "unused" },
        ]),
      },
    );
    const { document: out } = narrow(document([header(1, [strong([str("b")])])]), NoHeadings);
    expect(out.blocks).toEqual([para([strong([str("b")])])]);
  });
});

/** A deck of one slide holding a placeholder for each of `shapes`. */
const deck = (...shapes: ConstructorParameters<typeof Placeholder>[0][]) =>
  document([slideShow([slide(shapes.map((shape) => new Placeholder(shape)))])]);
/** A title placeholder's fields, holding `content`. */
const title = (content: ConstructorParameters<typeof Placeholder>[0]["content"]) => ({
  placeholderType: "title",
  content,
});

describe("narrow: structural rules (onlyWithin, fieldValues)", () => {
  const Titles = defineProfile(
    "titles",
    [
      "deck.slideShow",
      "shape.textBox",
      "shape.placeholder",
      "block.para",
      "block.header",
      "inline.str",
    ],
    {
      onlyWithin: Option.some([
        {
          feature: "block.header",
          within: "shape.placeholder",
          where: Option.some({ field: "placeholderType", oneOf: ["title"] }),
          reason: "headings are slide titles",
        },
      ]),
      fieldValues: Option.some([
        { feature: "block.header", field: "level", oneOf: [1], reason: "titles have one level" },
      ]),
    },
  );

  test("a level-1 heading in a title placeholder conforms and narrows losslessly", () => {
    const doc = deck(title([header(1, [str("T")])]));
    expect(Titles.is(doc)).toBe(true);
    expect(narrow(doc, Titles).loss.isLossless).toBe(true);
  });

  test("a heading outside the node an onlyWithin rule names breaks it and narrows to a paragraph", () => {
    const doc = deck({ placeholderType: "body", content: [header(1, [str("T")])] });
    expect(Titles.is(doc)).toBe(false);
    const { document: out, loss } = narrow(doc, Titles);
    expect(out).toEqual(deck({ placeholderType: "body", content: [para([str("T")])] }));
    expect(loss.entries).toEqual([
      {
        feature: "block.header",
        action: "converted",
        detail: "heading converted to a paragraph: headings are slide titles",
        severity: "converted",
        path: [0, 0, 0, 0],
      },
    ]);
    expect(Titles.is(out)).toBe(true);
  });

  test("a heading in a text box or at the top level breaks the onlyWithin rule", () => {
    expect(Titles.is(document([slideShow([slide([textBox([header(1, [str("T")])])])])]))).toBe(
      false,
    );
    expect(Titles.is(document([header(1, [str("T")])]))).toBe(false);
  });

  test("a heading at another level breaks the fieldValues rule and narrows to a paragraph", () => {
    const doc = deck(title([header(2, [str("T")])]));
    expect(Titles.is(doc)).toBe(false);
    const { document: out, loss } = narrow(doc, Titles);
    expect(out).toEqual(deck(title([para([str("T")])])));
    expect(loss.entries).toEqual([
      {
        feature: "block.header",
        action: "converted",
        detail: "heading converted to a paragraph: titles have one level",
        severity: "converted",
        path: [0, 0, 0, 0],
      },
    ]);
  });

  it.effect("without rules a profile has none, and validate names the broken rule's feature", () =>
    Effect.gen(function* () {
      const Plain = defineProfile("plain", ["block.para"]);
      expect(Plain.onlyWithin).toEqual([]);
      expect(Plain.fieldValues).toEqual([]);
      const error = yield* Effect.flip(Titles.validate(deck(title([header(3, [str("T")])]))));
      expect(error.unsupported).toEqual(["block.header"]);
    }),
  );
});

const ref = (...content: ReadonlyArray<Inline>) => new Note({ content: [para(content)] });

describe("narrow: content a target has no node for keeps its text", () => {
  const Plain = defineProfile("plain", [
    "block.para",
    "block.horizontalRule",
    "inline.str",
    "inline.space",
    "inline.lineBreak",
    "inline.strong",
  ]);
  const only = (block: Block) => narrow(document([block]), Plain).document.blocks;

  test("notes go to the end of the document, numbered in the order they are met", () => {
    const doc = document([
      para([str("a"), ref(str("first"), ref(strong([str("inner")]))), ref(str("last"))]),
      para([str("b")]),
    ]);
    const { document: out, loss } = narrow(doc, Plain);
    expect(out.blocks).toEqual([
      para([str("a"), str("[1]"), str("[3]")]),
      para([str("b")]),
      new HorizontalRule({}),
      para([str("[1]"), new Space({}), str("first"), str("[2]")]),
      para([str("[2]"), new Space({}), strong([str("inner")])]),
      para([str("[3]"), new Space({}), str("last")]),
    ]);
    expect(Plain.is(out)).toBe(true);
    expect(loss.entries.map(({ path, severity }) => [path, severity])).toEqual([
      [[0, 1], "converted"],
      [[0, 1, 0, 1], "converted"],
      [[0, 2], "converted"],
    ]);
  });

  test("a note whose first block is no paragraph has its number before it", () => {
    const note = new Note({ content: [new HorizontalRule({}), para([str("n")])] });
    expect(only(para([note])).slice(2)).toEqual([
      para([str("[1]"), new Space({})]),
      new HorizontalRule({}),
      para([str("n")]),
    ]);
  });

  test("the notes in a table that becomes text are kept", () => {
    const noted = proseTable({ rows: [[[para([str("a"), ref(str("n"))])]]] });
    expect(blocksToText(only(noted))).toBe("a[1]\n\n[1] n");
    const { document: sheet, loss } = narrow(document([noted]), Profiles.Csv);
    expect(blocksToText(sheet.blocks)).toBe("a [n]");
    expect(loss.entries[0]?.path).toEqual([0, "body", 0, 0, 0, 1]);
  });

  test("the notes of a slide stay on it, each a text in brackets", () => {
    const rows = new CodeBlock({ text: "x\n  y" });
    const show = slideShow([
      slide([textBox([para([str("a"), new Note({ content: [para([str("b")]), rows] })])])]),
    ]);
    const Deck = defineProfile("deck", ["deck.slideShow", "shape.textBox", "block.para"]);
    expect(blocksToText(narrow(document([show]), Deck).document.blocks)).toBe("a [b x y]");
  });
  test("lines stay apart", () => {
    const lines = para([str("a"), new LineBreak({}), str("b")]);
    expect(only(new LineBlock({ lines: [[str("a")], [str("b")]] }))).toEqual([lines]);
    expect(only(new CodeBlock({ text: "a\nb" }))).toEqual([lines]);
  });

  test("a heading is a bold paragraph, and bold once", () => {
    expect(only(header(2, [str("a")]))).toEqual([para([strong([str("a")])])]);
    expect(only(header(2, [strong([str("a")])]))).toEqual([para([strong([str("a")])])]);
  });
});

describe("per-node id facets", () => {
  const HeadingIds = defineProfile("heading-ids", [
    "block.para",
    "block.header",
    "inline.str",
    "inline.link",
    "attr.id.header",
  ]);
  const doc = document([
    new Header({
      level: 1,
      attr: Option.some(Attributes.make({ id: Option.some("top") })),
      content: [str("T")],
    }),
    para([
      new Link({
        attr: Option.some(Attributes.make({ id: Option.some("l") })),
        content: [str("x")],
        target: { url: "#top" },
      }),
    ]),
  ]);

  test("a document's ids are collected per node", () => {
    const used = collectFeatures(doc);
    expect(used.has("attr.id.header")).toBe(true);
    expect(used.has("attr.id.link")).toBe(true);
    expect(used.has("attr.id")).toBe(false);
  });

  test("narrow keeps an id only on the nodes the profile allows it on", () => {
    const { document: out, loss } = narrow(doc, HeadingIds);
    expect(HeadingIds.is(out)).toBe(true);
    const [firstBlock, secondBlock] = out.blocks;
    assert(Predicate.isTagged(firstBlock, "Header") && Predicate.isTagged(secondBlock, "Para"));
    expect(Option.flatMap(firstBlock.attr, (value) => value.id)).toEqual(Option.some("top"));
    const link = secondBlock.content[0];
    assert(Predicate.isTagged(link, "Link"));
    expect(link.attr).toEqual(Option.none());
    expect(loss.entries).toEqual([
      {
        feature: "attr.id.link",
        action: "dropped",
        detail: "format does not support ids on Link nodes",
        severity: "dropped-formatting",
        path: [1, 0],
      },
    ]);
  });

  test("attr.id stands for every per-node facet", () => {
    const Ids = defineProfile("ids", [
      "block.para",
      "block.header",
      "inline.str",
      "inline.link",
      "attr.id",
    ]);
    expect(Ids.features.has("attr.id.link")).toBe(true);
    expect(Ids.is(doc)).toBe(true);
    expect(narrow(doc, Ids).loss.isLossless).toBe(true);
    expect(HeadingIds.is(doc)).toBe(false);
  });

  test("ids on code blocks and definition lists, and their contents, are narrowed too", () => {
    const rich = document([
      new CodeBlock({ attr: Option.some(Attributes.make({ id: Option.some("c") })), text: "x" }),
      new DefinitionList({
        attr: Option.some(Attributes.make({ id: Option.some("d") })),
        items: [
          new DefinitionItem({ term: [strong([str("t")])], definitions: [[para([str("d")])]] }),
        ],
      }),
    ]);
    const { document: out } = narrow(rich, Profiles.Csv);
    expect(Profiles.Csv.is(out)).toBe(true);
  });
});
