import * as Option from "effect/Option";
import { it } from "@effect/vitest";
import { assert, describe, expect, test } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { cell, document, header, para, str, strong, worksheet } from "../../src/schema/index.ts";
import { Profiles, collectFeatures, defineProfile } from "../../src/profile/index.ts";

describe("collectFeatures", () => {
  test("reports node + attribute features used", () => {
    const doc = document([header(1, [str("T")]), para([str("x "), strong([str("y")])])]);
    const used = collectFeatures(doc);
    expect(used.has("block.header")).toBe(true);
    expect(used.has("block.para")).toBe(true);
    expect(used.has("inline.strong")).toBe(true);
    expect(used.has("inline.str")).toBe(true);
  });

  test("detects sheet.multiple and cell value features", () => {
    const doc = document([
      worksheet("A", [[cell.number(1)]]),
      worksheet("B", [[cell.boolean(true)]]),
    ]);
    const used = collectFeatures(doc);
    expect(used.has("sheet.worksheet")).toBe(true);
    expect(used.has("sheet.multiple")).toBe(true);
    expect(used.has("cell.number")).toBe(true);
    expect(used.has("cell.boolean")).toBe(true);
  });
});

const mkJson = (cellJson: { readonly _tag: string; readonly value: string }) => ({
  meta: {},
  blocks: [
    {
      _tag: "Worksheet",
      name: "S",
      columns: [],
      merges: [],
      rows: [{ index: 0, cells: [cellJson] }],
    },
  ],
});

describe("profile conformance", () => {
  const csvDoc = document([worksheet("S", [[cell.text("a"), cell.number(1)]])]);
  const richDoc = document([
    worksheet("S", [
      [cell.date(DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-02T00:00:00.000Z")))],
    ]),
    worksheet("S2", [[cell.number(2)]]),
  ]);

  test("is: a conforming document passes", () => {
    expect(Profiles.Csv.is(csvDoc)).toBe(true);
  });

  test("is: an over-rich document fails", () => {
    // dates + multiple sheets are not in the CSV profile
    expect(Profiles.Csv.is(richDoc)).toBe(false);
  });

  it.effect("validate: succeeds and brands a conforming document", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(Profiles.Csv.validate(csvDoc));
      expect(Result.isSuccess(result)).toBe(true);
    }),
  );

  it.effect("validate: fails with the exact unsupported features", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(Profiles.Csv.validate(richDoc));
      expect(Result.isFailure(result)).toBe(true);
      assert(Result.isFailure(result));
      expect(result.failure._tag).toBe("ProfileViolation");
      expect(result.failure.unsupported).toEqual(
        expect.arrayContaining(["cell.date", "sheet.multiple"]),
      );
    }),
  );

  test("profile.schema decodes a conforming document and rejects a rich one", () => {
    const ok = Schema.decodeUnknownResult(Profiles.Csv.schema)(
      mkJson({ _tag: "CellText", value: "a" }),
    );
    const bad = Schema.decodeUnknownResult(Profiles.Csv.schema)(
      mkJson({ _tag: "CellDate", value: "2026-06-26T00:00:00.000Z" }),
    );
    expect(Result.isSuccess(ok)).toBe(true);
    expect(Result.isFailure(bad)).toBe(true);
  });
});

describe("defineProfile", () => {
  test("derives an attribute policy from attr.* features", () => {
    const profile = defineProfile("custom", ["block.para", "inline.str", "attr.id", "attr.style"]);
    expect(profile.attributes).toEqual({ id: true, classes: false, keyValue: false, style: true });
    expect(profile.features.has("block.para")).toBe(true);
  });
});

describe("structural rules (notWithin)", () => {
  const BoldHeadings = defineProfile(
    "bold-headings",
    ["block.para", "block.header", "inline.str", "inline.strong"],
    {
      notWithin: Option.some([
        { feature: "inline.strong", within: "block.header", reason: "bold" },
      ]),
    },
  );

  it.effect("a document that breaks a rule doesn't conform, and validate names the feature", () =>
    Effect.gen(function* () {
      const doc = document([header(1, [strong([str("b")])])]);
      expect(BoldHeadings.is(doc)).toBe(false);
      const result = yield* Effect.result(BoldHeadings.validate(doc));
      assert(Result.isFailure(result));
      expect(result.failure.unsupported).toEqual(["inline.strong"]);
    }),
  );

  test("the feature outside the node conforms", () => {
    expect(BoldHeadings.is(document([para([strong([str("b")])])]))).toBe(true);
  });
});
