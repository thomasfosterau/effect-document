/**
 * Opening a password-protected package ([MS-OFFCRYPTO]): Office keeps it
 * encrypted in a compound file, with what is needed to test a password and to
 * get the key from it. Reads what Office has written since 2007, "agile" and
 * "standard" encryption; the package's integrity check is not looked at, as a
 * damaged one fails to read as a zip.
 */

import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { aesCbcDecrypt, sha1, sha256, sha384, sha512 } from "../../crypto/cipher.ts";
import { compoundStreams, wordAt } from "./compoundFile.ts";
import { OpcError } from "./opcError.ts";
import { findAll, getAttr, parseXmlResult, type XmlElement } from "./xml.ts";

/** The password Office tries by itself: a file protected with it opens without asking. */
const USUAL_PASSWORD = "VelvetSweatshop";

/** The most digests a file may ask for to get from a password to its key; Office writes 100,000. */
const MAX_SPIN = 1_000_000;

/** How much of a package is encrypted at a time. */
const SEGMENT = 4096;

/** What a key or an initial value shorter than its digest's size is filled up with. */
const FILL = 0x36;

type Digest = (message: Uint8Array) => Uint8Array;

const DIGESTS: ReadonlyMap<string, Digest> = new Map([
  ["SHA1", sha1],
  ["SHA-1", sha1],
  ["SHA256", sha256],
  ["SHA384", sha384],
  ["SHA512", sha512],
]);

/** What the keys of the password's own parts are made with. */
const INPUT_KEY = [0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79];
const VALUE_KEY = [0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e];
const PACKAGE_KEY = [0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6];

const refused = (message: string): OpcError => new OpcError("Encrypted", message);

const unsupported = (what: string): OpcError =>
  refused(`the package is encrypted with ${what}, which is not supported`);

const damaged = (): OpcError => refused("the package is encrypted, and how is not readable");

const joined = (...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((at, part) => {
    out.set(part, at);
    return at + part.length;
  }, 0);
  return out;
};

const littleEndian = (number: number): Uint8Array =>
  Uint8Array.of(number, number >>> 8, number >>> 16, number >>> 24);

const sized = (bytes: Uint8Array, size: number): Uint8Array => {
  const out = new Uint8Array(size).fill(FILL);
  out.set(bytes.subarray(0, size));
  return out;
};

const startsWith = (bytes: Uint8Array, start: Uint8Array): boolean =>
  bytes.length >= start.length && start.every((byte, index) => bytes[index] === byte);

const utf16 = (text: string): Uint8Array => {
  const out = new DataView(new ArrayBuffer(text.length * 2));
  for (let index = 0; index < text.length; index++)
    out.setUint16(index * 2, text.charCodeAt(index), true);
  return new Uint8Array(out.buffer);
};

/** A password's digest, taken again `spin` times to make guessing slow. */
const spun = (password: string, salt: Uint8Array, spin: number, digest: Digest): Uint8Array => {
  let last = digest(joined(salt, utf16(password)));
  const message = new Uint8Array(4 + last.length);
  const count = new DataView(message.buffer);
  for (let index = 0; index < spin; index++) {
    count.setUint32(0, index, true);
    message.set(last, 4);
    last = digest(message);
  }
  return last;
};

/** Opens a package with a password, if it is the right one. */
type Unlock = (password: string) => Option.Option<Uint8Array>;

// ============================================================================
// Agile encryption (Office 2010 and later)
// ============================================================================

/** How some part is encrypted, as attributes of `keyData` or `encryptedKey` say. */
interface Method {
  readonly salt: Uint8Array;
  readonly blockSize: number;
  readonly keySize: number;
  readonly digest: Digest;
}

const numberOf = (el: XmlElement, name: string): number => {
  const value = Number(getAttr(el, name));
  if (!Number.isInteger(value) || value < 0) throw damaged();
  return value;
};

const bytesOf = (el: XmlElement, name: string): Uint8Array =>
  Result.getOrThrowWith(Base64.decode(getAttr(el, name) ?? ""), damaged);

const methodOf = (el: XmlElement): Method => {
  const [cipher, chaining] = [getAttr(el, "cipherAlgorithm"), getAttr(el, "cipherChaining")];
  if (cipher !== "AES" || chaining !== "ChainingModeCBC")
    throw unsupported(`${cipher ?? "no cipher"} in ${chaining ?? "no mode"}`);
  const name = getAttr(el, "hashAlgorithm") ?? "";
  const digest = DIGESTS.get(name);
  if (digest === undefined) throw unsupported(`the digest ${name}`);
  const keyBits = numberOf(el, "keyBits");
  if (![128, 192, 256].includes(keyBits)) throw unsupported(`a key of ${keyBits} bits`);
  return { salt: bytesOf(el, "saltValue"), blockSize: 16, keySize: keyBits / 8, digest };
};

const agile = (info: Uint8Array, data: Uint8Array): Unlock => {
  const parsed = parseXmlResult(new TextDecoder().decode(info.subarray(8)));
  const root = Result.getOrThrowWith(parsed, damaged);
  const [keyData] = findAll(root, "keyData");
  const [own] = findAll(root, "encryptedKey");
  if (keyData === undefined) throw damaged();
  if (own === undefined) throw unsupported("a certificate alone");
  const method = methodOf(keyData);
  const ownMethod = methodOf(own);
  const spin = numberOf(own, "spinCount");
  if (spin > MAX_SPIN)
    throw new OpcError(
      "LimitExceeded",
      `opening the package takes ${spin} digests, over the limit of ${MAX_SPIN}`,
    );
  const size = wordAt(data, 0);
  const segments = data.subarray(8);

  return (password) => {
    const secret = spun(password, ownMethod.salt, spin, ownMethod.digest);
    const part = (name: string, block: ReadonlyArray<number>): Uint8Array =>
      aesCbcDecrypt(
        sized(ownMethod.digest(joined(secret, block)), ownMethod.keySize),
        sized(ownMethod.salt, ownMethod.blockSize),
        bytesOf(own, name),
      );
    const tested = ownMethod.digest(
      part("encryptedVerifierHashInput", INPUT_KEY).subarray(0, ownMethod.salt.length),
    );
    if (!startsWith(part("encryptedVerifierHashValue", VALUE_KEY), tested)) return Option.none();
    const key = sized(part("encryptedKeyValue", PACKAGE_KEY), method.keySize);
    const out = new Uint8Array(segments.length);
    for (let at = 0; at < segments.length; at += SEGMENT) {
      const start = method.digest(joined(method.salt, littleEndian(at / SEGMENT)));
      const segment = segments.subarray(at, at + SEGMENT);
      out.set(aesCbcDecrypt(key, sized(start, method.blockSize), segment), at);
    }
    return Option.some(out.subarray(0, size));
  };
};

// ============================================================================
// Standard encryption (Office 2007)
// ============================================================================

const STANDARD_SPIN = 50_000;
/** The identifiers of AES with keys of 128, 192 and 256 bits. */
const AES = [0x660e, 0x660f, 0x6610];

/** AES on each block by itself: in CBC, each block is joined with the one before it, which is taken out again. */
const aesEcbDecrypt = (key: Uint8Array, data: Uint8Array): Uint8Array => {
  const out = aesCbcDecrypt(key, new Uint8Array(16), data);
  for (let index = 16; index < out.length; index++) out[index]! ^= data[index - 16]!;
  return out;
};

const standard = (info: Uint8Array, data: Uint8Array): Unlock => {
  const verifier = 12 + wordAt(info, 8);
  const algorithm = wordAt(info, 12 + 8);
  if (!AES.includes(algorithm)) throw unsupported("RC4");
  const keySize = 16 + 8 * AES.indexOf(algorithm);
  const at = (offset: number, length: number): Uint8Array =>
    info.subarray(verifier + offset, verifier + offset + length);
  if (wordAt(info, verifier) !== 16 || at(40, 32).length < 32) throw damaged();
  const size = wordAt(data, 0);

  return (password) => {
    const secret = sha1(joined(spun(password, at(4, 16), STANDARD_SPIN, sha1), littleEndian(0)));
    const mixed = (fill: number): Uint8Array =>
      sha1(new Uint8Array(64).fill(fill).map((byte, index) => byte ^ (secret[index] ?? 0)));
    const key = joined(mixed(0x36), mixed(0x5c)).subarray(0, keySize);
    return startsWith(aesEcbDecrypt(key, at(40, 32)), sha1(aesEcbDecrypt(key, at(20, 16))))
      ? Option.some(aesEcbDecrypt(key, data.subarray(8)).subarray(0, size))
      : Option.none();
  };
};

// ============================================================================

const unlockOf = (info: Uint8Array, data: Uint8Array): Unlock => {
  if (info.length < 32 || data.length < 8) throw damaged();
  const [major, minor] = [info[0]!, info[2]!];
  if (major === 4 && minor === 4) return agile(info, data);
  if (minor === 2) return standard(info, data);
  throw unsupported(`version ${major}.${minor} of Office's encryption`);
};

/**
 * The package in a compound file, decrypted with `password`, or with the one
 * Office tries by itself. Throws an {@link OpcError} when neither opens it,
 * and for what is no package at all: the files of Office 97 to 2003.
 */
export const decryptPackage = (
  file: Uint8Array,
  password: Option.Option<Redacted.Redacted>,
): Uint8Array => {
  const streams = compoundStreams(file);
  if (Option.isNone(streams))
    throw refused(
      "a damaged Compound File Binary container: an encrypted (password-protected) Office package, or a legacy binary .xls, .doc or .ppt file",
    );
  const [info, data] = [streams.value("EncryptionInfo"), streams.value("EncryptedPackage")];
  if (Option.isNone(info) || Option.isNone(data))
    throw new OpcError(
      "Unsupported",
      "a Compound File Binary container without an encrypted package, as a legacy binary .xls, .doc or .ppt file is",
    );
  const unlock = unlockOf(info.value, data.value);
  const given = Option.map(password, Redacted.value);
  return Option.getOrThrowWith(
    Option.orElse(Option.flatMap(given, unlock), () => unlock(USUAL_PASSWORD)),
    () =>
      refused(
        Option.isSome(given)
          ? "the package is encrypted, and the password given does not open it"
          : "the package is encrypted, and it needs a password",
      ),
  );
};
