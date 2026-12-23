/**
 * effect-document: csv
 *
 * CSV/TSV reader and writer: parse CSV text into a single-worksheet document in
 * the CSV profile, render such documents back to CSV, stream rows, and
 * synthesize test data.
 */

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { type Format, ParseError, WriteError } from "../index.ts";
import { Csv } from "../profile/profiles.ts";
import { makeCsvReader, type CsvFeature, type CsvReaderOptions } from "./reader.ts";
import { makeCsvWriter, type CsvWriterOptions } from "./writer.ts";
import { TsvDialect } from "./dialect.ts";
import { sniffCsv, sniffTsv } from "./sniff.ts";

export * from "./dialect.ts";
export { type CsvScanOptions, type ScannedTable, scanCsv, scanCsvStream } from "./scanner.ts";
export * from "./reader.ts";
export * from "./writer.ts";
export * from "./synthesize.ts";
export * from "./sniff.ts";

/** The CSV profile: a single worksheet of text/number/boolean/blank cells. */
export const profile = Csv;

/** Options for the CSV format bundle: its reader's and writer's options. */
export interface CsvFormatOptions {
  readonly reader?: CsvReaderOptions | undefined;
  readonly writer?: CsvWriterOptions | undefined;
}

/** Create a CSV Format bundle with custom reader/writer options. */
export const makeFormat = (options?: CsvFormatOptions): Format<CsvFeature> => ({
  id: "csv",
  sniff: sniffCsv,
  extensions: ["csv"],
  mimeTypes: ["text/csv", "application/csv"],
  readProfile: Csv,
  writeProfile: Csv,
  reader: makeCsvReader(options?.reader),
  writer: makeCsvWriter(options?.writer),
});

/**
 * The CSV format bundle with default options, for use with `convert`:
 *
 * ```ts
 * convert({ from: Csv.format, to: Xlsx.format, input: text("a,b\n1,2") })
 * ```
 */
export const format: Format<CsvFeature> = makeFormat();

const tsvReader = makeCsvReader({ dialect: TsvDialect });
const tsvStream = tsvReader.readStream;
const tsvWriter = makeCsvWriter({ dialect: TsvDialect });

/** A CSV reader's failure on TSV input, naming the format the caller asked for. */
const asTsvParseError = ({ reason, code, position, cause }: ParseError): ParseError =>
  new ParseError({ format: "tsv", reason, code, position, cause });

/** The TSV (tab-separated values) format bundle. */
export const tsvFormat: Format<CsvFeature> = {
  id: "tsv",
  sniff: sniffTsv,
  extensions: ["tsv", "tab"],
  mimeTypes: ["text/tab-separated-values"],
  readProfile: Csv,
  writeProfile: Csv,
  reader: {
    format: "tsv",
    profile: tsvReader.profile,
    read: (input) => Effect.mapError(tsvReader.read(input), asTsvParseError),
    ...(tsvStream && {
      readStream: (input) => Stream.mapError(tsvStream(input), asTsvParseError),
    }),
  },
  writer: {
    format: "tsv",
    profile: tsvWriter.profile,
    write: (doc) =>
      Effect.mapError(
        tsvWriter.write(doc),
        ({ reason, cause }) => new WriteError({ format: "tsv", reason, cause }),
      ),
  },
};
