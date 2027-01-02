import * as Record from "effect/Record";
import { it } from "@effect/vitest";
import * as Predicate from "effect/Predicate";
import { assert, describe, expect, test } from "vite-plus/test";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { zipSync } from "fflate";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import {
  bytes,
  collectDiagnostics,
  type Content,
  type DocumentParseError,
} from "@thomasfosterau/effect-document/Io";
import { ComponentPathOrder, openBundle } from "../../src/iwork/bundle.ts";
import { isIworkError } from "../../src/iwork/errors.ts";
import { chunk } from "../../src/iwork/iwa.ts";
import * as Keynote from "../../src/iwork/keynote.ts";
import * as Numbers from "../../src/iwork/numbers.ts";
import * as Pages from "../../src/iwork/pages.ts";
import { bvxContainer, lenField, record, varintField } from "./encode.ts";

const utf8 = (text: string): number[] => globalThis.Array.from(new TextEncoder().encode(text));

/** A one-object `.iwa` holding a `TSWP.StorageArchive` (type 2001) with this text. */
const storageIwa = (id: number, text: string): Uint8Array =>
  chunk(new Uint8Array(record(id, [{ type: 2001, payload: lenField(3, utf8(text)) }])));

/** The reason of the `IworkError` behind a reader's failure. */
const failureReason = (read: Effect.Effect<unknown, DocumentParseError>) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(read);

    return Result.isFailure(result) && isIworkError(result.failure.cause)
      ? result.failure.cause.reason
      : undefined;
  });

const readers = [
  ["keynote", Keynote.makeKeynoteReader()],
  ["pages", Pages.makePagesReader()],
  ["numbers", Numbers.makeNumbersReader()],
] as const;

describe("non-iWork input fails with a typed reason", () => {
  const docx = zipSync({
    "[Content_Types].xml": new Uint8Array(utf8("<Types/>")),
    "word/document.xml": new Uint8Array(utf8("<w:document/>")),
  });

  it.effect.each(readers)("a .docx read as %s is NotIwork", ([, reader]) =>
    Effect.gen(function* () {
      expect(yield* failureReason(reader.read(bytes(docx)))).toBe("NotIwork");
    }),
  );

  it.effect("iWork '09 XML packages are LegacyIwork09Unsupported", () =>
    Effect.gen(function* () {
      const key09 = zipSync({ "index.apxl.gz": new Uint8Array([0x1f, 0x8b]) });
      const pages09 = zipSync({ "index.xml": new Uint8Array(utf8("<sl:document/>")) });
      expect(yield* failureReason(Keynote.makeKeynoteReader().read(bytes(key09)))).toBe(
        "LegacyIwork09Unsupported",
      );
      expect(yield* failureReason(Pages.makePagesReader().read(bytes(pages09)))).toBe(
        "LegacyIwork09Unsupported",
      );
      expect(yield* failureReason(Numbers.makeNumbersReader().read(bytes(pages09)))).toBe(
        "LegacyIwork09Unsupported",
      );
    }),
  );

  test("the codec reports it too", () => {
    const bundle = openBundle(zipSync({ "Index.xml.gz": new Uint8Array([1]) }));
    expect(Result.isFailure(bundle) && bundle.failure.message).toMatch(/iWork '09/);
  });
});

describe("Keynote slide components", () => {
  it.effect("sort numerically, and suffixed components are slides too", () =>
    Effect.gen(function* () {
      const deck = zipSync({
        "Index/Document.iwa": chunk(new Uint8Array(record(1, []))),
        "Index/Slide-10000.iwa": storageIwa(10000, "third"),
        "Index/Slide-8060-2.iwa": storageIwa(8061, "second"),
        "Index/Slide-8060.iwa": storageIwa(8060, "first"),
        "Index/MasterSlide-7880.iwa": storageIwa(7880, "Title Text"),
      });
      const doc = yield* Keynote.makeKeynoteReader().read(bytes(deck));
      const show = doc.blocks[0];
      assert(show !== undefined && Predicate.isTagged(show, "SlideShow"));
      expect(
        show.slides.map((slide) =>
          blocksToText(
            slide.shapes.flatMap((shape) =>
              Predicate.isTagged(shape, "TextBox") ? shape.content : [],
            ),
          ),
        ),
      ).toEqual(["first", "second", "third"]);
    }),
  );

  test("ComponentPathOrder compares digit runs as numbers", () => {
    const paths = [
      "Index/Slide-10000.iwa",
      "Index/Slide-8060-2.iwa",
      "Index/Slide-9.iwa",
      "Index/Slide-8060.iwa",
    ];
    expect(Array.sort(paths, ComponentPathOrder)).toEqual([
      "Index/Slide-9.iwa",
      "Index/Slide-8060.iwa",
      "Index/Slide-8060-2.iwa",
      "Index/Slide-10000.iwa",
    ]);
  });
});

/** A `TN.SheetArchive` object named `name`. */
const sheetObject = (id: number, name: string) => ({
  id,
  type: 2,
  payload: lenField(1, utf8(name)),
});

describe("Numbers sheet order", () => {
  it.effect("follows TN.DocumentArchive.sheets, not component order", () =>
    Effect.gen(function* () {
      // sheet 10 ("Second") is stored first; the document lists sheet 20 ("First") first
      const sheets = [
        sheetObject(10, "Second"),
        sheetObject(30, "Unlisted"),
        sheetObject(20, "First"),
      ];
      const documentArchive = [
        ...lenField(1, varintField(1, 20)),
        ...lenField(1, varintField(1, 10)),
      ];
      const stream = [
        ...sheets.flatMap((sheet) => record(sheet.id, [sheet])),
        ...record(1, [{ type: 1, payload: documentArchive }]),
      ];
      const workbook = zipSync({ "Index/Document.iwa": chunk(new Uint8Array(stream)) });
      const doc = yield* Numbers.makeNumbersReader().read(bytes(workbook));
      expect(
        doc.blocks.map((block) =>
          Predicate.isTagged(block, "Worksheet") ? block.name : undefined,
        ),
      ).toEqual(["First", "Second", "Unlisted"]);
    }),
  );
});

it.effect("a shared document's log of operations is not read as a component", () =>
  Effect.gen(function* () {
    const sheet = record(2, [{ type: 2, payload: lenField(1, utf8("S")) }]);
    const document = record(1, [{ type: 1, payload: lenField(1, varintField(1, 2)) }]);
    const shared = zipSync({
      "Index/Document.iwa": chunk(new Uint8Array([...document, ...sheet])),
      "Index/OperationStorage.iwa": new Uint8Array(utf8("bvxn")),
    });
    const doc = yield* Numbers.makeNumbersReader().read(bytes(shared));
    expect(doc.blocks.length).toBe(1);
  }),
);

const documentAndSheet = () => {
  const sheet = record(2, [{ type: 2, payload: lenField(1, utf8("S")) }]);
  const document = record(1, [{ type: 1, payload: lenField(1, varintField(1, 2)) }]);
  return [...document, ...sheet];
};

describe("LZFSE-container (bvx*) components", () => {
  it.effect("a bvxn (LZVN-compressed) component is decoded", () =>
    Effect.gen(function* () {
      const workbook = zipSync({
        "Index/Document.iwa": bvxContainer(documentAndSheet(), "lzvn"),
      });
      const doc = yield* Numbers.makeNumbersReader().read(bytes(workbook));
      expect(doc.blocks.length).toBe(1);
    }),
  );

  it.effect("a bvx- (raw) component is decoded", () =>
    Effect.gen(function* () {
      const workbook = zipSync({
        "Index/Document.iwa": bvxContainer(documentAndSheet(), "raw"),
      });
      const doc = yield* Numbers.makeNumbersReader().read(bytes(workbook));
      expect(doc.blocks.length).toBe(1);
    }),
  );
});

const packageOf = (components: Record<string, ReadonlyArray<number>>) =>
  bytes(
    zipSync(
      Record.mapEntries(components, (stream, name) => [
        `Index/${name}.iwa`,
        chunk(new Uint8Array(stream)),
      ]),
    ),
  );
const root = (type: number, payload: ReadonlyArray<number>) => record(1, [{ type, payload }]);

/** A storage object of `kind`, or without one. */
const storage = (id: number, text: string, kind?: number) =>
  record(id, [
    {
      type: 2001,
      payload: [...(kind === undefined ? [] : varintField(1, kind)), ...lenField(3, utf8(text))],
    },
  ]);

describe("another iWork app's document", () => {
  const reference = lenField(2, varintField(1, 7));
  const packages = {
    pages: packageOf({ Document: root(10000, []) }),
    keynote: packageOf({ Document: root(1, reference), "Slide-1": record(9, []) }),
    // told from Numbers by its show, as it has no slide component
    slideless: packageOf({ Document: root(1, reference) }),
    numbers: packageOf({ Document: root(1, lenField(1, varintField(1, 7))) }),
  };

  const readWith = {
    pages: (input: Content) => Effect.asVoid(Pages.makePagesReader().read(input)),
    keynote: (input: Content) => Effect.asVoid(Keynote.makeKeynoteReader().read(input)),
    numbers: (input: Content) => Effect.asVoid(Numbers.makeNumbersReader().read(input)),
  };

  it.effect.each([
    ["pages", "keynote"],
    ["pages", "slideless"],
    ["pages", "numbers"],
    ["keynote", "pages"],
    ["keynote", "numbers"],
    ["numbers", "pages"],
    ["numbers", "keynote"],
    ["numbers", "slideless"],
  ] as const)("the %s reader refuses a %s package, naming its app", ([format, other]) =>
    Effect.gen(function* () {
      const read = readWith[format](packages[other]);
      expect(yield* failureReason(read)).toBe("WrongIworkApp");
      const { reason } = yield* Effect.flip(read);
      expect(reason.toLowerCase()).toContain(
        `this is a ${other === "slideless" ? "keynote" : other} document`,
      );
    }),
  );

  it.effect("each reader accepts its own app's package", () =>
    Effect.gen(function* () {
      yield* Pages.makePagesReader().read(packages.pages);
      yield* Keynote.makeKeynoteReader().read(packages.slideless);
      yield* Numbers.makeNumbersReader().read(packages.numbers);
    }),
  );
});

describe("Pages body text", () => {
  /** A Pages package whose root refers to body storage 20, unless `body` is false. */
  const pagesOf = (stream: ReadonlyArray<number>, body = true) =>
    bytes(
      zipSync({
        "Index/Document.iwa": chunk(
          new Uint8Array(
            record(1, [{ type: 10000, payload: body ? lenField(4, varintField(1, 20)) : [] }]),
          ),
        ),
        "Index/DocumentStylesheet.iwa": chunk(new Uint8Array(storage(30, "Template", 3))),
        "Index/Tables/Text.iwa": chunk(new Uint8Array(stream)),
      }),
    );
  const others = [...storage(10, "Header", 1), ...storage(11, "Footnote", 2)];

  it.effect("is the body storage's alone, wherever it is", () =>
    Effect.gen(function* () {
      const input = pagesOf([...others, ...storage(20, "One\nTwo\u0005Three", 0)]);
      const [doc, diagnostics] = yield* collectDiagnostics(Pages.makePagesReader().read(input));
      expect(doc.blocks.map((block) => blocksToText([block]))).toEqual(["One", "Two", "Three"]);
      expect(diagnostics).toEqual([]);
    }),
  );

  it.effect("reports the objects placed in it", () =>
    Effect.gen(function* () {
      const input = pagesOf(storage(20, "Before \uFFFC after\n\uFFFC", 0));
      const [doc, diagnostics] = yield* collectDiagnostics(Pages.makePagesReader().read(input));
      expect(doc.blocks).toHaveLength(1);
      expect(diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.detail])).toEqual([
        [
          "pages.attachmentsSkipped",
          "2 object(s) placed in the text (charts, shapes, movies, missing images) are not read",
        ],
      ]);
    }),
  );

  it.effect("without one, falls back to the text boxes and reports it", () =>
    Effect.gen(function* () {
      const input = pagesOf([...others, ...storage(21, "In a box", 3)], false);
      const [doc, diagnostics] = yield* collectDiagnostics(Pages.makePagesReader().read(input));
      expect(doc.blocks.map((block) => blocksToText([block]))).toEqual(["Template", "In a box"]);
      expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(["pages.noBody"]);
    }),
  );
});
