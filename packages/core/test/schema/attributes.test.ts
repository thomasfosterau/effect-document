import * as Option from "effect/Option";
import { describe, expect, test } from "vite-plus/test";
import {
  Attributes,
  Style,
  FontProps,
  AttrPolicy,
  policyFeatures,
  usedAttrFeatures,
} from "../../src/schema/index.ts";

describe("usedAttrFeatures", () => {
  test("reports only the populated facets", () => {
    expect(usedAttrFeatures(Option.none())).toEqual([]);
    expect(usedAttrFeatures(Option.some(Attributes.make({})))).toEqual([]);
    expect(
      usedAttrFeatures(
        Option.some(Attributes.make({ classes: Option.some([]), data: Option.some({}) })),
      ),
    ).toEqual([]);
    expect(
      usedAttrFeatures(
        Option.some(
          Attributes.make({
            id: Option.some("x"),
            classes: Option.some(["a"]),
            data: Option.some({ k: "v" }),
            style: Option.some(
              Style.make({ font: Option.some(FontProps.make({ bold: Option.some(true) })) }),
            ),
          }),
        ),
      ),
    ).toEqual(["attr.id", "attr.classes", "attr.keyValue", "attr.style"]);
  });
});

describe("policyFeatures", () => {
  test("lists the facets each built-in policy permits", () => {
    expect(policyFeatures(AttrPolicy.none)).toEqual([]);
    expect(policyFeatures(AttrPolicy.basic)).toEqual(["attr.id", "attr.classes"]);
    expect(policyFeatures(AttrPolicy.rich)).toEqual([
      "attr.id",
      "attr.classes",
      "attr.keyValue",
      "attr.style",
    ]);
  });
});
