/**
 * The standard security handler (ISO 32000-2 §7.6): from a password to the key
 * of a protected file, and from that to its strings and streams. Reads every
 * revision, 2 to 6; files protected for the holders of certificates are not read.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import {
  aesCbcDecrypt,
  aesCbcEncrypt,
  md5,
  once,
  rc4,
  sha256,
  sha384,
  sha512,
} from "../../crypto/cipher.ts";
import { concatBytes } from "./bytes.ts";
import {
  type PdfDict,
  type PdfObject,
  dictOf,
  isArray,
  isDict,
  isName,
  isStream,
  isString,
  latin1ToBytes,
  pdfArray,
  pdfDict,
  pdfString,
} from "./objects.ts";

/** How the strings or streams of a file are encrypted: a crypt filter's method. */
type Method = "None" | "V2" | "AESV2" | "AESV3";

/** What `/Encrypt` says, checked. */
interface Protection {
  readonly revision: number;
  /** The bytes in the file's key. */
  readonly keyLength: number;
  readonly owner: Uint8Array;
  readonly user: Uint8Array;
  readonly ownerKey: Uint8Array;
  readonly userKey: Uint8Array;
  readonly permissions: number;
  readonly encryptsMetadata: boolean;
  readonly id: Uint8Array;
  readonly strings: Method;
  readonly streams: Method;
  readonly filters: ReadonlyMap<string, Method>;
}

const EMPTY = new Uint8Array(0);
const EMPTY_KEY = new Uint8Array(16);

const sameBytes = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length && one.every((byte, index) => byte === other[index]);

// ============================================================================
// Passwords
// ============================================================================

/** What a password shorter than 32 bytes is filled up with. */
const PADDING = latin1ToBytes(
  "\x28\xbf\x4e\x5e\x4e\x75\x8a\x41\x64\x00\x4e\x56\xff\xfa\x01\x08" +
    "\x2e\x2e\x00\xb6\xd0\x68\x3e\x80\x2f\x0c\xa9\xfe\x64\x53\x69\x7a",
);

const pad = (password: Uint8Array): Uint8Array => concatBytes([password, PADDING]).slice(0, 32);

/** SASLprep (RFC 4013) as far as it changes a password: what is refused there is no matter here. */
const prepared = (password: string): string =>
  password
    .replace(/[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, " ")
    .replace(
      /\u00ad|\u034f|\u1806|[\u180b-\u180d]|\u200c|\u200d|\u2060|[\ufe00-\ufe0f]|\ufeff/gu,
      "",
    )
    .normalize("NFKC");

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The bytes a password may have been typed in as, the likeliest first. */
const passwordBytes = (password: string, revision: number): ReadonlyArray<Uint8Array> => {
  if (revision >= 5)
    return Array.dedupe([prepared(password), password]).map((text) => utf8(text).slice(0, 127));
  return /^[\0-\xff]*$/.test(password)
    ? [latin1ToBytes(password), utf8(password)]
    : [utf8(password)];
};

// ============================================================================
// The file's key, revisions 2 to 4
// ============================================================================

/** The digest of `bytes`, from revision 3 on 50 times over, cut to the length of a key. */
const stretched = (bytes: Uint8Array, { revision, keyLength }: Protection): Uint8Array => {
  let digest = md5(bytes);
  if (revision >= 3)
    for (let round = 0; round < 50; round++) digest = md5(digest.subarray(0, keyLength));
  return digest.slice(0, keyLength);
};

/** RC4 over again with the key's bytes changed by each of `rounds`. */
const rc4Rounds = (key: Uint8Array, data: Uint8Array, rounds: ReadonlyArray<number>): Uint8Array =>
  rounds.reduce(
    (current, round) =>
      rc4(
        key.map((byte) => byte ^ round),
        current,
      ),
    data,
  );

const ROUNDS = Array.range(0, 19);

/** The key that `password` opens the file with as its user's, if it does. */
const userKeyOf = (password: Uint8Array, protection: Protection): Option.Option<Uint8Array> => {
  const { revision, owner, user, permissions, encryptsMetadata, id } = protection;
  const allowed = new Uint8Array(4);
  new DataView(allowed.buffer).setInt32(0, permissions, true);
  const key = stretched(
    concatBytes([
      pad(password),
      owner.subarray(0, 32),
      allowed,
      id,
      revision >= 4 && !encryptsMetadata ? new Uint8Array(4).fill(0xff) : EMPTY,
    ]),
    protection,
  );
  const check =
    revision === 2 ? rc4(key, PADDING) : rc4Rounds(key, md5(concatBytes([PADDING, id])), ROUNDS);
  return sameBytes(check, user.subarray(0, check.length)) ? Option.some(key) : Option.none();
};

/** The same for a password that may be the owner's, which opens the user's. */
const ownerKeyOf = (password: Uint8Array, protection: Protection): Option.Option<Uint8Array> => {
  const key = stretched(pad(password), protection);
  const owner = protection.owner.subarray(0, 32);
  return userKeyOf(
    protection.revision === 2 ? rc4(key, owner) : rc4Rounds(key, owner, Array.reverse(ROUNDS)),
    protection,
  );
};

// ============================================================================
// The file's key, revisions 5 and 6
// ============================================================================

/** The hash of a password and a salt (§7.6.4.3.4); revision 5 has the plain SHA-256. */
const saltedHash = (
  password: Uint8Array,
  salt: Uint8Array,
  user: Uint8Array,
  revision: number,
): Uint8Array => {
  let key = sha256(concatBytes([password, salt, user]));
  if (revision === 5) return key;
  for (let round = 0, last = 0; round < 64 || last > round - 32; round++) {
    const part = concatBytes([password, key, user]);
    const input = concatBytes(Array.makeBy(64, () => part));
    const encrypted = aesCbcEncrypt(key.subarray(0, 16), key.subarray(16, 32), input);
    // the first 16 bytes as a number, over 3: 256 leaves 1, so their sum does as well
    const kind = encrypted.subarray(0, 16).reduce((total, byte) => total + byte, 0) % 3;
    key = [sha256, sha384, sha512][kind]!(encrypted);
    last = encrypted[encrypted.length - 1]!;
  }
  return key.subarray(0, 32);
};

/** The key one of the two passwords opens, if this is the one. */
const unwrap = (
  password: Uint8Array,
  check: Uint8Array,
  wrapped: Uint8Array,
  user: Uint8Array,
  revision: number,
): Option.Option<Uint8Array> => {
  const hash = (from: number): Uint8Array =>
    saltedHash(password, check.subarray(from, from + 8), user, revision);
  if (!sameBytes(hash(32), check.subarray(0, 32))) return Option.none();
  return Option.some(aesCbcDecrypt(hash(40), new Uint8Array(16), wrapped.subarray(0, 32)));
};

const wrappedKeyOf = (
  password: Uint8Array,
  { user, owner, userKey, ownerKey, revision }: Protection,
): Option.Option<Uint8Array> =>
  Option.orElse(unwrap(password, user, userKey, EMPTY, revision), () =>
    unwrap(password, owner, ownerKey, user.subarray(0, 48), revision),
  );

// ============================================================================
// Reading `/Encrypt`
// ============================================================================

const methodNamed: (name: string) => Option.Option<Method> = Option.liftPredicate(
  (name: string): name is Method => ["None", "V2", "AESV2", "AESV3"].includes(name),
);

/** Follows an indirect reference. */
type Resolve = (object?: PdfObject) => PdfObject;

const numberAt = (dict: PdfDict, key: string, resolve: Resolve): Option.Option<number> =>
  Option.liftPredicate(resolve(dict.entries.get(key)), Predicate.isNumber);

const bytesAt = (dict: PdfDict, key: string, resolve: Resolve): Uint8Array => {
  const value = resolve(dict.entries.get(key));
  return isString(value) ? value.bytes : EMPTY;
};

const nameAt = (dict: PdfDict, key: string, resolve: Resolve): Option.Option<string> => {
  const value = resolve(dict.entries.get(key));
  return isName(value) ? Option.some(value.name) : Option.none();
};

/** The crypt filters of a file, by name; one of a method there is none of is left out. */
const cryptFilters = (encrypt: PdfDict, resolve: Resolve): ReadonlyMap<string, Method> => {
  const filters = dictOf(resolve(encrypt.entries.get("CF")));
  const named = Option.match(filters, {
    onNone: () => [],
    onSome: ({ entries }) =>
      Array.fromIterable(entries).flatMap(([name, entry]) =>
        Option.toArray(
          Option.map(
            Option.flatMap(dictOf(resolve(entry)), (filter) =>
              Option.flatMap(nameAt(filter, "CFM", resolve), methodNamed),
            ),
            (method) => [name, method] as const,
          ),
        ),
      ),
  });
  return new Map<string, Method>([...named, ["Identity", "None"]]);
};

/** The bytes in the key of a file whose `/V` is 4 or less. */
const keyLengthOf = (encrypt: PdfDict, version: number, resolve: Resolve): number => {
  if (version === 1) return 5;
  const bits = Option.getOrElse(numberAt(encrypt, "Length", resolve), () =>
    version === 4 ? 128 : 40,
  );
  // given in bytes by some
  const bytes = bits < 40 ? bits : bits >> 3;
  return Math.min(Math.max(bytes, 5), 16);
};

/** What `/Encrypt` says, or why the file can't be read whatever the password. */
const protectionOf = (
  encrypt: PdfDict,
  id: Uint8Array,
  resolve: Resolve,
): Result.Result<Protection, string> => {
  const handler = Option.getOrElse(nameAt(encrypt, "Filter", resolve), () => "Standard");
  if (handler !== "Standard")
    return Result.fail(
      `it is protected by the ${handler} security handler, which is not supported`,
    );
  const version = Option.getOrElse(numberAt(encrypt, "V", resolve), () => 0);
  const revision = Option.getOrElse(numberAt(encrypt, "R", resolve), () => 0);
  const known = revision >= 5 ? version === 5 : [1, 2, 4].includes(version);
  if (!known || ![2, 3, 4, 5, 6].includes(revision))
    return Result.fail(
      `its encryption (version ${version}, revision ${revision}) is not supported`,
    );
  const filters: ReadonlyMap<string, Method> =
    version < 4 ? new Map() : cryptFilters(encrypt, resolve);
  const methodOf = (key: string): Option.Option<Method> =>
    version < 4
      ? Option.some("V2")
      : Option.fromUndefinedOr(
          filters.get(Option.getOrElse(nameAt(encrypt, key, resolve), () => "Identity")),
        );
  return Result.fromOption(
    Option.map(
      Option.all([methodOf("StrF"), methodOf("StmF")]),
      ([strings, streams]): Protection => ({
        revision,
        keyLength: version === 5 ? 32 : keyLengthOf(encrypt, version, resolve),
        owner: bytesAt(encrypt, "O", resolve),
        user: bytesAt(encrypt, "U", resolve),
        ownerKey: bytesAt(encrypt, "OE", resolve),
        userKey: bytesAt(encrypt, "UE", resolve),
        permissions: Option.getOrElse(numberAt(encrypt, "P", resolve), () => 0),
        encryptsMetadata: resolve(encrypt.entries.get("EncryptMetadata")) !== false,
        id,
        strings,
        streams,
        filters,
      }),
    ),
    () => "it is encrypted in a way that is not supported",
  );
};

// ============================================================================
// Decrypting
// ============================================================================

/** The key of an object's own strings and streams (§7.6.3.1). */
const objectKey = (key: Uint8Array, num: number, gen: number, method: Method): Uint8Array =>
  md5(
    concatBytes([
      key,
      new Uint8Array([num, num >> 8, num >> 16, gen, gen >> 8]),
      method === "AESV2" ? latin1ToBytes("sAlT") : EMPTY,
    ]),
  ).subarray(0, Math.min(key.length + 5, 16));

/** AES data without the vector it starts with and the padding it ends with. */
const unpadded = (key: Uint8Array, data: Uint8Array): Uint8Array => {
  if (data.length < 32) return EMPTY;
  const out = aesCbcDecrypt(key, data.subarray(0, 16), data.subarray(16));
  const padding = out[out.length - 1]!;
  return padding >= 1 && padding <= 16 ? out.subarray(0, out.length - padding) : out;
};

/** The first of a stream's filters, or of their parameters, which may be given alone. */
const first = (value?: PdfObject): PdfObject => (isArray(value) ? value.items[0] : value) ?? null;

/** How a stream is encrypted: as its own `/Crypt` filter says, or as the file's streams are. */
const streamMethod = ({ entries }: PdfDict, protection: Protection): Method => {
  if (isName(first(entries.get("Filter")), "Crypt")) {
    const params = first(entries.get("DecodeParms"));
    const name = isDict(params) ? params.entries.get("Name") : null;
    return protection.filters.get(isName(name) ? name.name : "Identity") ?? "None";
  }
  return !protection.encryptsMetadata && isName(entries.get("Type"), "Metadata")
    ? "None"
    : protection.streams;
};

/** An object as it is stored under `num` and `gen`, with its strings and its stream's data decrypted. */
export type Decrypt = (object: PdfObject, num: number, gen: number) => PdfObject;

const decryptWith = (fileKey: Uint8Array, protection: Protection): Decrypt => {
  // a shorter key with crypt filters is filled up with zeros, which the
  // standard does not say but the files made so need
  const key =
    protection.filters.size > 0 && fileKey.length < 16
      ? concatBytes([fileKey, EMPTY_KEY]).slice(0, 16)
      : fileKey;
  return (object, num, gen) => {
    const cipher = (method: Method): ((data: Uint8Array) => Uint8Array) => {
      if (method === "None") return (data) => data;
      if (method === "AESV3") return (data) => unpadded(key, data);
      const own = once(() => objectKey(key, num, gen, method));
      return (data) => (method === "V2" ? rc4(own(), data) : unpadded(own(), data));
    };
    const decryptString = cipher(protection.strings);
    const walk = (item: PdfObject): PdfObject => {
      if (isString(item)) return pdfString(decryptString(item.bytes), item.hex);
      if (isArray(item)) return pdfArray(item.items.map(walk));
      return isDict(item) ? walkDict(item) : item;
    };
    const walkDict = ({ entries }: PdfDict): PdfDict =>
      pdfDict(new Map(Array.fromIterable(entries).map(([name, value]) => [name, walk(value)])));
    if (!isStream(object)) return walk(object);
    // cross-reference data is never encrypted
    if (isName(object.dict.entries.get("Type"), "XRef")) return object;
    const decryptStream = cipher(streamMethod(object.dict, protection));
    // decrypted when it is first asked for: most images never are
    const data = once(() => decryptStream(object.data));
    return {
      _tag: "Stream",
      dict: walkDict(object.dict),
      get data() {
        return data();
      },
    };
  };
};

/**
 * What reads a file protected as `encrypt` (`/Encrypt`) says with `password`,
 * its user's or its owner's, or why there is none. `id` is the first half of
 * the trailer's `/ID`.
 */
export const makeDecrypt = (
  encrypt: PdfDict,
  id: Uint8Array,
  password: string,
  resolve: Resolve,
): Result.Result<Decrypt, string> =>
  Result.flatMap(protectionOf(encrypt, id, resolve), (protection) => {
    const open = (bytes: Uint8Array): Option.Option<Uint8Array> =>
      protection.revision >= 5
        ? wrappedKeyOf(bytes, protection)
        : Option.orElse(userKeyOf(bytes, protection), () => ownerKeyOf(bytes, protection));
    const { strings, streams } = protection;
    return Option.firstSomeOf(passwordBytes(password, protection.revision).map(open)).pipe(
      // only the files attached to it may be encrypted
      Option.orElse(() =>
        strings === "None" && streams === "None" ? Option.some(EMPTY) : Option.none(),
      ),
      Option.map((key) => decryptWith(key, protection)),
      Result.fromOption(() =>
        password === "" ? "it needs a password" : "the password given does not open it",
      ),
    );
  });
