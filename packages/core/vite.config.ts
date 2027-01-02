import { packageConfig, type PackageConfigOptions } from "../../vite.package.ts";

/**
 * This package's entry points; the root integration project reuses them.
 * Each format is a subpath (`./Csv`, `./Xlsx`, …) and stays off
 * the root barrel, so a consumer that never imports a format never loads it
 * or its dependency (`fflate`, the optional `@thomasfosterau/effect-parse`
 * peer).
 */
export const options: PackageConfigOptions = {
  url: import.meta.url,
  name: "@thomasfosterau/effect-document",
  entries: {
    index: "src/index.ts",
    Document: "src/schema/index.ts",
    Profile: "src/profile/index.ts",
    Profiles: "src/profile/profiles.ts",
    Io: "src/io/index.ts",
    Csv: "src/csv/index.ts",
    Rtf: "src/rtf/index.ts",
    Pandoc: "src/pandoc/index.ts",
    PandocCli: "src/pandoc/cli.ts",
    Encoding: "src/encoding/index.ts",
    Markdown: "src/markdown/index.ts",
    Html: "src/html/index.ts",
    Jupyter: "src/jupyter/index.ts",
    Epub: "src/epub/index.ts",
    Xlsx: "src/ooxml/xlsx/index.ts",
    Docx: "src/ooxml/docx/index.ts",
    Pptx: "src/ooxml/pptx/index.ts",
    Pdf: "src/pdf/index.ts",
    PdfCos: "src/pdf/cos/index.ts",
    Pages: "src/iwork/pages.ts",
    Numbers: "src/iwork/numbers.ts",
    Keynote: "src/iwork/keynote.ts",
    IworkCodec: "src/iwork/codec.ts",
    // The deprecated family entries. Every other lowercase subpath in package.json
    // points at one of the files above.
    ooxml: "src/ooxml/index.ts",
    iwork: "src/iwork/index.ts",
  },
};

export default packageConfig(options);
