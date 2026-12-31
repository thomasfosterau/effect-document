/** Following a written PDF's dictionaries in tests. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { assert } from "vite-plus/test";
import type { PdfDict, PdfFile, PdfObject } from "../../src/pdf/cos/index.ts";

/** The dictionary `keys` lead to from `dict`, which must be there. */
export const dictAt = (file: PdfFile, dict: PdfDict, ...keys: ReadonlyArray<string>): PdfDict =>
  Array.reduce(keys, dict, (at, key) => {
    const next = file.lookupDict(at, key);
    assert(Option.isSome(next), `no dictionary at ${key}`);
    return next.value;
  });

/** An array entry's items; none when it is absent. */
export const itemsAt = (file: PdfFile, dict: PdfDict, key: string): ReadonlyArray<PdfObject> =>
  Option.match(file.lookupArray(dict, key), {
    onNone: () => [],
    onSome: (pdfArray) => pdfArray.items,
  });
