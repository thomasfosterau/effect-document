/**
 * The writer's structure tree (tagged PDF): the elements it writes, the
 * marked content they own, and the parent tree that maps content back to them.
 */

import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Effect from "effect/Effect";
import { assert, describe, expect } from "vite-plus/test";
import {
  type Block,
  type Meta,
  BlockQuote,
  bulletList,
  codeBlock,
  document,
  header,
  link,
  OrderedList,
  orderedList,
  para,
  plainText,
  str,
  Underline,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { type PdfFeature, makePdfWriter } from "../../src/pdf/index.ts";
import {
  PdfFile,
  type PdfDict,
  type PdfObject,
  bytesToLatin1,
  isArray,
  isDict,
  isName,
  isRef,
  isString,
  parseContentStream,
} from "../../src/pdf/cos/index.ts";
import { dictAt, itemsAt } from "./lookup.ts";

/** The bullet as the writer encodes it (WinAnsiEncoding's code 0o177, which PDF maps to a bullet). */
const BULLET = "\x7f";

const write = (blocks: ReadonlyArray<Block>, meta: Meta = {}) =>
  Effect.gen(function* () {
    const content = yield* makePdfWriter({ compress: Option.some(false) }).write(
      trustAs<PdfFeature>(document(blocks, meta)),
    );

    assert(Predicate.isTagged(content, "Bytes"));
    return PdfFile.open(content.bytes);
  });

/** Each page's marked content: its text by MCID, and the artifacts' operators. */
/** The MCID a `BDC` operator's properties give, or `"other"` for a sequence without one. */
const mcidOf = (props?: PdfObject): number | "other" => {
  const mcid = isDict(props) ? props.entries.get("MCID") : undefined;
  return Predicate.isNumber(mcid) ? mcid : "other";
};

const markedContent = (file: PdfFile) =>
  file.pages().map((page) => {
    const contents = file.resolve(page.dict.entries.get("Contents"));
    assert(Predicate.isTagged(contents, "Stream"));
    // each MCID's text, by MCID
    const texts: Array<string> = [];
    const artifacts: Array<string> = [];
    const open: Array<number | "Artifact" | "other"> = [];
    // text shown outside any marked-content sequence
    let unmarked = 0;
    /** Record an operator shown inside the innermost open sequence. */
    const shown = (op: string, operand?: PdfObject): void => {
      const inside = open[open.length - 1];
      if (inside === "Artifact") artifacts.push(op);
      if (op !== "Tj") return;
      if (inside === undefined) unmarked += 1;
      else if (Predicate.isNumber(inside) && isString(operand))
        texts[inside] = (texts[inside] ?? "") + bytesToLatin1(operand.bytes);
    };
    parseContentStream(file.decode(contents).data).forEach(({ op, operands }) => {
      if (op === "BDC") open.push(mcidOf(operands[1]));
      else if (op === "BMC") open.push(isName(operands[0], "Artifact") ? "Artifact" : "other");
      else if (op === "EMC") open.pop();
      else shown(op, operands[0]);
    });
    expect(open).toEqual([]);
    expect(unmarked).toBe(0);
    return { ref: page.ref, texts, artifacts };
  });

/** A structure element as a plain tree: its type, and its kids as elements, text or links. */
type Shape = { readonly S: string; readonly K: ReadonlyArray<Shape | string> };

const structure = (file: PdfFile): Shape => {
  const pages = markedContent(file);
  const pageOf = (ref?: PdfObject): number =>
    pages.findIndex((page) => isRef(ref) && Option.exists(page.ref, (own) => own.num === ref.num));
  const tree = dictAt(file, file.catalog, "StructTreeRoot");
  const shape = (elem: PdfDict): Shape => {
    const own = pageOf(elem.entries.get("Pg"));
    const resolveResult = file.resolve(elem.entries.get("K"));
    const kids = isArray(resolveResult)
      ? resolveResult.items
      : resolveResult === null
        ? []
        : [resolveResult];
    return {
      S: Option.getOrElse(file.lookupName(elem, "S"), () => "?"),
      K: kids.map((kid): Shape | string => {
        if (Predicate.isNumber(kid)) return pages[own]?.texts[kid] ?? "";
        const data = file.resolve(kid);
        assert(isDict(data));
        const type = file.lookupName(data, "Type");
        if (Option.contains(type, "MCR")) {
          const mcid = Option.getOrElse(file.lookupNumber(data, "MCID"), () => -1);
          return pages[pageOf(data.entries.get("Pg"))]?.texts[mcid] ?? "";
        }
        if (Option.contains(type, "OBJR")) return "[link]";
        return shape(data);
      }),
    };
  };
  return shape(dictAt(file, tree, "K"));
};

describe("the PDF writer's structure tree", () => {
  it.effect("marks the document as tagged", () =>
    Effect.gen(function* () {
      const file = yield* write([para([str("x")])], { lang: "en-AU" });
      expect(dictAt(file, file.catalog, "MarkInfo").entries.get("Marked")).toBe(true);
      const lang = file.lookup(file.catalog, "Lang");
      assert(isString(lang));
      expect(bytesToLatin1(lang.bytes)).toBe("en-AU");
      const [page] = file.pages();
      expect(page?.dict.entries.get("StructParents")).toBe(0);
    }),
  );

  it.effect("tags headings, paragraphs, links, lists, code and quotes", () =>
    Effect.gen(function* () {
      const file = yield* write([
        header(2, [str("Title")]),
        para([str("See "), link([str("here")], "https://example.com"), str(".")]),
        bulletList([[plainText("a")], [para([str("b")]), bulletList([[plainText("c")]])]]),
        new BlockQuote({ content: [para([str("q")])] }),
        new OrderedList({ start: Option.some(3), items: [[plainText("one")]] }),
        codeBlock("x = 1"),
      ]);
      expect(structure(file)).toEqual({
        S: "Document",
        K: [
          { S: "H2", K: ["Title"] },
          { S: "P", K: ["See ", { S: "Link", K: ["here", "[link]"] }, "."] },
          {
            S: "L",
            K: [
              {
                S: "LI",
                K: [
                  { S: "Lbl", K: [BULLET] },
                  { S: "LBody", K: [{ S: "P", K: ["a"] }] },
                ],
              },
              {
                S: "LI",
                K: [
                  { S: "Lbl", K: [BULLET] },
                  {
                    S: "LBody",
                    K: [
                      { S: "P", K: ["b"] },
                      {
                        S: "L",
                        K: [
                          {
                            S: "LI",
                            K: [
                              { S: "Lbl", K: [BULLET] },
                              { S: "LBody", K: [{ S: "P", K: ["c"] }] },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          { S: "BlockQuote", K: [{ S: "P", K: ["q"] }] },
          {
            S: "L",
            K: [
              {
                S: "LI",
                K: [
                  { S: "Lbl", K: ["3."] },
                  { S: "LBody", K: [{ S: "P", K: ["one"] }] },
                ],
              },
            ],
          },
          { S: "Code", K: ["x = 1"] },
        ],
      });
    }),
  );

  it.effect("records list numbering and block placement as attributes", () =>
    Effect.gen(function* () {
      const file = yield* write([
        orderedList([[plainText("a")]]),
        bulletList([[plainText("b")]]),
        codeBlock("c"),
      ]);
      const root = dictAt(file, file.catalog, "StructTreeRoot", "K");
      const kids = itemsAt(file, root, "K").map((key) => file.resolve(key));
      const attr = (index: number, key: string): Option.Option<string> => {
        const elem = kids[index];
        assert(isDict(elem));
        return file.lookupName(dictAt(file, elem, "A"), key);
      };
      expect(attr(0, "ListNumbering")).toEqual(Option.some("Decimal"));
      expect(attr(1, "ListNumbering")).toEqual(Option.some("Disc"));
      expect(attr(2, "Placement")).toEqual(Option.some("Block"));
    }),
  );

  it.effect("the parent tree maps every MCID and link annotation to its element", () =>
    Effect.gen(function* () {
      const words = globalThis.Array.from({ length: 900 }, (_, index) => `word${index}`).join(" ");
      const file = yield* write([
        para([str(words)]),
        para([link([str("a link")], "https://example.com")]),
      ]);
      const pages = markedContent(file);
      expect(pages.length).toBeGreaterThan(1);
      const tree = dictAt(file, file.catalog, "StructTreeRoot");
      const nums = itemsAt(file, dictAt(file, tree, "ParentTree"), "Nums");
      // the number tree's `[key value key value …]` pairs
      const pairs = Array.chunksOf(nums, 2);
      const entry = (key: number) => pairs.find(([value]) => value === key)?.[1];
      /** Whether element `ref`'s kids include MCID `mcid` on page `page`. */
      const owns = (ref: PdfObject, page: number, mcid: number): boolean => {
        const elem = file.resolve(ref);
        assert(isDict(elem));
        const ownPage = elem.entries.get("Pg");
        const kids = itemsAt(file, elem, "K");
        const onPage = (pg?: PdfObject): boolean =>
          isRef(pg) &&
          Option.exists(pages[page]?.ref ?? Option.none(), (own) => own.num === pg.num);
        return kids.some((kid) => {
          if (Predicate.isNumber(kid)) return kid === mcid && onPage(ownPage);
          const resolveResult = file.resolve(kid);
          return (
            isDict(resolveResult) &&
            Option.contains(file.lookupNumber(resolveResult, "MCID"), mcid) &&
            onPage(resolveResult.entries.get("Pg"))
          );
        });
      };
      pages.forEach((page, index) => {
        const owners = entry(index);
        assert(isArray(owners));
        expect(owners.items.length).toBe(page.texts.length);
        owners.items.forEach((owner, mcid) => expect(owns(owner, index, mcid)).toBe(true));
      });
      // the paragraph that runs over a page break has content on both pages
      const first = structure(file).K[0];
      assert(first !== undefined && !Predicate.isString(first));
      expect(first.K.length).toBeGreaterThan(1);
      // (lines are joined without their breaks, so compare the words alone)
      const runs = first.K;
      assert(runs.every(Predicate.isString));
      expect(runs.join("").replace(/\s/g, "")).toBe(words.replace(/\s/g, ""));
      // the link annotation's /StructParent is its Link element's key
      const annots = file.pages().flatMap((page) => itemsAt(file, page.dict, "Annots"));
      expect(annots.length).toBe(1);
      const [annotRef] = annots;
      assert(isRef(annotRef));
      const annot = file.resolve(annotRef);
      assert(isDict(annot));
      const key = file.lookupNumber(annot, "StructParent");
      assert(Option.isSome(key));
      const linkElem = file.resolve(entry(key.value));
      assert(isDict(linkElem));
      expect(file.lookupName(linkElem, "S")).toEqual(Option.some("Link"));
      const objr = itemsAt(file, linkElem, "K")
        .map((value) => file.resolve(value))
        .find(isDict);
      assert(objr !== undefined);
      const obj = objr.entries.get("Obj");
      assert(isRef(obj));
      expect(obj.num).toBe(annotRef.num);
      expect(file.lookupNumber(tree, "ParentTreeNextKey")).toEqual(Option.some(pages.length + 1));
    }),
  );

  it.effect("decoration is an artifact, not content", () =>
    Effect.gen(function* () {
      const file = yield* write([para([new Underline({ content: [str("u")] })])]);
      const [page] = markedContent(file);
      expect(page?.artifacts).toContain("S");
      expect(page?.texts).toEqual(["u"]);
    }),
  );
});
