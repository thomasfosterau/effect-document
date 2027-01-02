/** The failure of what an encrypted file does not allow. */

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { optionField } from "../../schema/attributes.ts";

/** An operation that cannot handle an encrypted file was given one, or one that its password does not open. */
export class PdfEncryptedError extends Schema.TaggedError<
  PdfEncryptedError,
  { readonly brand: unique symbol }
>()("PdfEncryptedError", {
  operation: Schema.String,
  /** Why the file can't be read. */
  reason: optionField(Schema.String),
}) {
  override get message(): string {
    return Option.match(this.reason, {
      onNone: () => `${this.operation}: encrypted files are not supported`,
      onSome: (reason) => `the PDF is encrypted, and ${reason}`,
    });
  }
}
