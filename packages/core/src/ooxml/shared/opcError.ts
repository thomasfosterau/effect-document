/** The failure of reading an OOXML package. */

/**
 * Why a package can't be read: a broken limit, the wrong kind, a missing part,
 * not a zip at all, a password-protected package that the password given (or
 * none) does not open, or a file of Office 97 to 2003 in its place.
 */
export type OpcErrorKind =
  | "LimitExceeded"
  | "WrongPackageType"
  | "MissingPart"
  | "InvalidContainer"
  | "Encrypted"
  | "Unsupported";

/** A package that breaks a resource limit, isn't the expected kind of package, or isn't a zip. */
export class OpcError extends Error {
  readonly kind: OpcErrorKind;

  constructor(kind: OpcErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}
