/**
 * effect-document: one document schema for prose, spreadsheets and
 * presentations, profiles that name the part of it each format supports, and
 * the pipeline that converts between them.
 *
 * Each format has an entry of its own (`/Csv`, `/Xlsx`, `/Docx`, `/Pptx`,
 * `/Rtf`, `/Pdf`, `/Pandoc`, `/Pages`, `/Numbers`, `/Keynote`), so this one
 * loads none of them:
 *
 * ```ts
 * import { Io } from "@thomasfosterau/effect-document";
 * import * as Csv from "@thomasfosterau/effect-document/Csv";
 * import * as Xlsx from "@thomasfosterau/effect-document/Xlsx";
 * const { content } = yield* Io.convert({ from: Csv.format, to: Xlsx.format, input: Io.text("a,b\n1,2") });
 * ```
 */

/** The document: its nodes, their attributes, builders, sheets, slides, resources and JSON codec. */
export * as Document from "./schema/index.ts";

/** Profiles: named subsets of the schema, `Doc<F>`, conformance checks, `widen` and `narrow`. */
export * as Profile from "./profile/index.ts";

/** The built-in profiles (`Csv`, `Spreadsheet`, `Markdown`, `Html`, `Presentation`, `Full`). */
export * as Profiles from "./profile/profiles.ts";

/** Readers, writers and formats, their errors, and `convert`, `detect` and `preview`. */
export * as Io from "./io/index.ts";
