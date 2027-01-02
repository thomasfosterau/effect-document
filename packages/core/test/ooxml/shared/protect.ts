/**
 * Protects a package with a password, as Office does, for testing what opens
 * it: written from [MS-OFFCRYPTO] and [MS-CFB] with node's own ciphers.
 */

// oxlint-disable-next-line effect/avoid-node-imports -- node's own ciphers are what the reader's are compared with
import { createCipheriv, createHash } from "node:crypto";
import * as Base64 from "effect/encoding/Base64";

const SALT = Uint8Array.from({ length: 16 }, (_, index) => index * 7 + 1);
const PACKAGE_SALT = Uint8Array.from({ length: 16 }, (_, index) => 200 - index);

const join = (...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)));
const le = (...numbers: ReadonlyArray<number>): Uint8Array =>
  new Uint8Array(Uint32Array.from(numbers).buffer);
const utf16 = (text: string): Uint8Array =>
  new Uint8Array(Uint16Array.from({ length: text.length }, (_, at) => text.charCodeAt(at)).buffer);
const digestOf = (name: string, ...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array =>
  new Uint8Array(
    createHash(name)
      .update(join(...parts))
      .digest(),
  );
const fitted = (bytes: Uint8Array, size: number): Uint8Array =>
  join(bytes.subarray(0, size), new Uint8Array(Math.max(0, size - bytes.length)).fill(0x36));
const padded = (bytes: Uint8Array): Uint8Array =>
  join(bytes, new Uint8Array((16 - (bytes.length % 16)) % 16));

const NO_IV = new Uint8Array(0);

const aes = (mode: string, key: Uint8Array, iv: Uint8Array, data: Uint8Array) => {
  const cipher = createCipheriv(`aes-${key.length * 8}-${mode}`, key, iv).setAutoPadding(false);
  return join(cipher.update(padded(data)), cipher.final());
};

/** The streams Office puts a protected package in. */
export interface Protected {
  readonly EncryptionInfo: Uint8Array;
  readonly EncryptedPackage: Uint8Array;
}

/** How {@link agile} protects: a digest by its name here and in the file, a key's bits and how often the password's digest is taken. */
export interface Agile {
  readonly digest: readonly [node: string, office: string];
  readonly keyBits: number;
  readonly spin: number;
}

/** The streams of a package protected as Office 2010 and later do. */
export const agile = (
  data: Uint8Array,
  password: string,
  { digest: [name, office], keyBits, spin }: Agile,
): Protected => {
  const size = keyBits / 8;
  const key = Uint8Array.from({ length: size }, (_, index) => index * 3);
  let secret = digestOf(name, SALT, utf16(password));
  for (let index = 0; index < spin; index++) secret = digestOf(name, le(index), secret);
  const part = (block: ReadonlyArray<number>, value: Uint8Array): string =>
    Base64.encode(aes("cbc", fitted(digestOf(name, secret, block), size), SALT, value));
  const method = (salt: Uint8Array): string =>
    `saltSize="16" blockSize="16" keyBits="${keyBits}" hashSize="${secret.length}" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="${office}" saltValue="${Base64.encode(salt)}"`;
  const input = PACKAGE_SALT.toReversed();
  const info = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<encryption xmlns="http://schemas.microsoft.com/office/2006/encryption" xmlns:p="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><keyData ${method(PACKAGE_SALT)}/><keyEncryptors><keyEncryptor uri="http://schemas.microsoft.com/office/2006/keyEncryptor/password"><p:encryptedKey spinCount="${spin}" ${method(SALT)} encryptedVerifierHashInput="${part([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79], input)}" encryptedVerifierHashValue="${part([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e], digestOf(name, input))}" encryptedKeyValue="${part([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6], key)}"/></keyEncryptor></keyEncryptors></encryption>`;
  const segments = Array.from({ length: Math.ceil(data.length / 4096) }, (_, index) =>
    aes(
      "cbc",
      key,
      fitted(digestOf(name, PACKAGE_SALT, le(index)), 16),
      data.subarray(index * 4096, (index + 1) * 4096),
    ),
  );
  return {
    EncryptionInfo: join([4, 0, 4, 0, 0x40, 0, 0, 0], new TextEncoder().encode(info)),
    EncryptedPackage: join(le(data.length, 0), ...segments),
  };
};

/** The streams of a package protected as Office 2007 does. */
export const standard = (
  data: Uint8Array,
  password: string,
  keyBits: 128 | 192 | 256,
): Protected => {
  let secret = digestOf("sha1", SALT, utf16(password));
  for (let index = 0; index < 50_000; index++) secret = digestOf("sha1", le(index), secret);
  secret = digestOf("sha1", secret, le(0));
  const mixed = (fill: number): Uint8Array =>
    digestOf(
      "sha1",
      new Uint8Array(64).fill(fill).map((byte, index) => byte ^ (secret[index] ?? 0)),
    );
  const key = join(mixed(0x36), mixed(0x5c)).subarray(0, keyBits / 8);
  const algorithm = { 128: 0x660e, 192: 0x660f, 256: 0x6610 }[keyBits];
  const provider = utf16("Microsoft Enhanced RSA and AES Cryptographic Provider\0");
  return {
    EncryptionInfo: join(
      [4, 0, 2, 0],
      le(0x24, 32 + provider.length, 0x24, 0, algorithm, 0x8004, keyBits, 0x18, 0, 0),
      provider,
      le(16),
      SALT,
      aes("ecb", key, NO_IV, PACKAGE_SALT),
      le(20),
      aes("ecb", key, NO_IV, digestOf("sha1", PACKAGE_SALT)),
    ),
    EncryptedPackage: join(le(data.length, 0), aes("ecb", key, NO_IV, data)),
  };
};

const END = 0xfffffffe;
const SECTOR = 512;
const MINI = 64;

const entry = (name: string, type: number, first: number, size: number): Uint8Array => {
  const out = new Uint8Array(128);
  const view = new DataView(out.buffer);
  out.set(utf16(name));
  view.setUint16(64, (name.length + 1) * 2, true);
  out[66] = type;
  view.setUint32(116, first, true);
  view.setUint32(120, size, true);
  return out;
};

const fill = (bytes: Uint8Array, size: number): Uint8Array =>
  join(bytes, new Uint8Array((size - (bytes.length % size)) % size));

/** A compound file of some streams, those under 4,096 bytes in its small sectors. */
export const compoundFile = (
  streams: Readonly<Partial<Protected> & { WordDocument?: Uint8Array }>,
): Uint8Array => {
  const sectors: Array<Uint8Array> = [];
  const table: Array<number> = [];
  /** Adds data to the sectors, and gives the first of them. */
  const add = (data: Uint8Array): number => {
    const first = sectors.length;
    const count = Math.ceil(data.length / SECTOR);
    const whole = fill(data, SECTOR);
    for (let index = 0; index < count; index++) {
      sectors.push(whole.subarray(index * SECTOR, (index + 1) * SECTOR));
      table.push(index === count - 1 ? END : first + index + 1);
    }
    return count === 0 ? END : first;
  };
  let mini = new Uint8Array(0);
  const miniTable: Array<number> = [];
  const entries = Object.entries(streams).map(([name, data]) => {
    if (data.length >= 4096) return entry(name, 2, add(data), data.length);
    const first = mini.length / MINI;
    mini = new Uint8Array(join(mini, fill(data, MINI)));
    for (let next = first + 1; next <= mini.length / MINI; next++)
      miniTable.push(next === mini.length / MINI ? END : next);
    return entry(name, 2, first, data.length);
  });
  const root = entry("Root Entry", 5, add(mini), mini.length);
  const miniAt = add(le(...miniTable));
  const directory = add(join(root, ...entries));
  // the table is in sectors it lists itself
  let size = 0;
  while (size * (SECTOR / 4) < table.length + size) size++;
  const first = sectors.length;
  const whole = [...table, ...Array.from({ length: size }, () => 0xfffffffd)];
  const filled = [
    ...whole,
    ...Array.from({ length: size * (SECTOR / 4) - whole.length }, () => 0xffffffff),
  ];
  const header = new Uint8Array(SECTOR);
  const view = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(26, 3, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, size, true);
  view.setUint32(48, directory, true);
  view.setUint32(56, 4096, true);
  view.setUint32(60, miniAt, true);
  view.setUint32(68, END, true);
  for (let index = 0; index < 109; index++)
    view.setUint32(76 + index * 4, index < size ? first + index : 0xffffffff, true);
  return join(header, ...sectors, le(...filled));
};
