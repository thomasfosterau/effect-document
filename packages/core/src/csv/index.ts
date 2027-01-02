/**
 * effect-document: csv
 *
 * CSV/TSV reader and writer: parse CSV text into a single-worksheet document in
 * the CSV profile, render such documents back to CSV, stream rows, and
 * synthesize test data.
 */

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { type Format, DocumentParseError, makeWriter, DocumentWriteError } from "../io/index.ts";
import { Csv } from "../profile/profiles.ts";
import { settingOr } from "../io/settings.ts";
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
  readonly reader?: Option.Option<CsvReaderOptions>;
  readonly writer?: Option.Option<CsvWriterOptions>;
}

/** Create a CSV Format bundle with custom reader/writer options. */
export const makeFormat = (options: CsvFormatOptions = {}): Format<CsvFeature> => ({
  id: "csv",
  sniff: Option.some(sniffCsv),
  extensions: ["csv"],
  mimeTypes: ["text/csv", "application/csv"],
  readProfile: Csv,
  writeProfile: Csv,
  reader: Option.some(makeCsvReader(settingOr(options.reader, {}))),
  writer: Option.some(makeCsvWriter(settingOr(options.writer, {}))),
});

/**
 * The CSV format bundle with default options, for use with `convert`:
 *
 * ```ts
 * convert({ from: Csv.format, to: Xlsx.format, input: text("a,b\n1,2") })
 * ```
 */
export const format: Format<CsvFeature> = makeFormat();

const tsvReader = makeCsvReader({ dialect: Option.some(TsvDialect) });
const tsvWriter = makeCsvWriter({ dialect: Option.some(TsvDialect) });

/** A CSV reader's failure on TSV input, naming the format the caller asked for. */
const asTsvParseError = ({
  reason,
  code,
  position,
  cause,
}: DocumentParseError): DocumentParseError =>
  new DocumentParseError({ format: "tsv", reason, code, position, cause });

/** The TSV (tab-separated values) format bundle. */
export const tsvFormat: Format<CsvFeature> = {
  id: "tsv",
  sniff: Option.some(sniffTsv),
  extensions: ["tsv", "tab"],
  mimeTypes: ["text/tab-separated-values"],
  readProfile: Csv,
  writeProfile: Csv,
  reader: Option.some({
    format: "tsv",
    profile: tsvReader.profile,
    read: (input) => Effect.mapError(tsvReader.read(input), asTsvParseError),
    readStream: Option.map(
      tsvReader.readStream,
      (stream) => (input) => Stream.mapError(stream(input), asTsvParseError),
    ),
  }),
  writer: Option.some(
    makeWriter("tsv", Csv, (doc) =>
      Effect.mapError(
        tsvWriter.write(doc, { trusted: Option.some(true) }),
        ({ reason, cause }) => new DocumentWriteError({ format: "tsv", reason, cause }),
      ),
    ),
  ),
};
