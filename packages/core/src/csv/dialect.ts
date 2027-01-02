/**
 * CSV dialect configuration - format variations like separators and quoting.
 */
import * as Schema from "effect/Schema";

export const CsvDialect = Schema.Struct({
  separator: Schema.String,
  /** The line break the writer ends rows with. The reader accepts CRLF, LF and CR. */
  linebreak: Schema.String,
  wrapper: Schema.String,
  doubleWrapper: Schema.String,
});
export type CsvDialect = typeof CsvDialect.Type;

/** Standard comma-separated values, written with LF line breaks */
export const StandardDialect: CsvDialect = {
  separator: ",",
  linebreak: "\n",
  wrapper: '"',
  doubleWrapper: '""',
};

/** Comma-separated values written with the CRLF line breaks RFC 4180 specifies */
export const Rfc4180Dialect: CsvDialect = {
  ...StandardDialect,
  linebreak: "\r\n",
};

/** Tab-separated values */
export const TsvDialect: CsvDialect = {
  separator: "\t",
  linebreak: "\n",
  wrapper: '"',
  doubleWrapper: '""',
};
