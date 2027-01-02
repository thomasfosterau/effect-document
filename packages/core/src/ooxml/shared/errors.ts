/**
 * Mapping OOXML package and XML failures to the toolkit's `DocumentParseError`, keeping
 * the part name and the line/column of malformed XML.
 */

import * as Option from "effect/Option";
import { DocumentParseError, type ParseErrorCode, SourcePosition } from "../../io/index.ts";
import { ZipError } from "../../zip/archive.ts";
import { XmlPartError } from "./opc.ts";
import { OpcError, type OpcErrorKind } from "./opcError.ts";

/** The `DocumentParseError` code of each package failure. */
const OPC_CODE = {
  LimitExceeded: "LimitExceeded",
  WrongPackageType: "WrongFormat",
  MissingPart: "MissingPart",
  InvalidContainer: "InvalidContainer",
  Encrypted: "Encrypted",
  Unsupported: "Unsupported",
} as const satisfies Record<OpcErrorKind, ParseErrorCode>;

/** A reader's `DocumentParseError` for anything thrown while reading an OOXML package. */
export const ooxmlParseError = (format: string, cause: unknown): DocumentParseError => {
  if (cause instanceof XmlPartError) {
    const { line, column } = cause.failure.position;
    return new DocumentParseError({
      format,
      reason: cause.message,
      code: Option.some("MalformedXml"),
      position: Option.some(
        SourcePosition.make({
          row: Option.some(line),
          column: Option.some(column),
          part: Option.some(cause.part),
        }),
      ),
      cause,
    });
  }
  if (cause instanceof OpcError || cause instanceof ZipError) {
    return new DocumentParseError({
      format,
      reason: `${cause.kind}: ${cause.message}`,
      code: Option.some(OPC_CODE[cause.kind]),
      cause,
    });
  }
  return new DocumentParseError({
    format,
    reason: `Failed to parse ${format}: ${String(cause)}`,
    cause,
  });
};
