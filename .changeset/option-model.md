---
"@thomasfosterau/effect-document": minor
---

**Breaking:** the optional fields of document nodes are `Option`s.

- Every optional field of a node, and of `Attributes`, `Style`, `FontProps`, `Target`, `Resource` and `Document`, is an `Option`: `new Header({ level: 1, content })` has `attr: Option.none()`, and `language: "ts"` becomes `language: Option.some("ts")`. A field left out of a constructor is none. The JSON form is unchanged, so documents already encoded decode as before.
- `Attributes`, `Style` and `FontProps` are records with every facet present: build them with `Attributes.make({ id: Option.some("intro") })`, which fills in the rest.
- A node always has all of its keys, so `"attr" in node` and `Object.hasOwn(node, "comments")` no longer say whether the field is set.
- `ColSpec.width` is an `Option<number>` and `ColWidth` is a number: `null` and `undefined` both meant the default width, which is now none. `null` in JSON still decodes.
- `cellOf`, `cellAt` and `featureOfTag` return an `Option`, `usedAttrFeatures` takes one, and `ProseTableRegion.caption` is one.
- `table`'s `caption` and `headers`, `DenseRowsOptions`, `ProfileOptions` (`notWithin`, `onlyWithin`, `fieldValues`, `whole`) and `OnlyWithin.where` take an `Option`.
- The short constructors keep plain optional arguments: `link(content, url, "title")`, `codeBlock(text, "ts")`, `sheetRow(0, cells, 20)`.

New: `optionField`, which declares such a field, and the types `AttributesEncoded` and `StyleEncoded`.
