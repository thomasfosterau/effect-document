// oxlint-disable-next-line effect/avoid-node-imports -- node's own ciphers are what these are compared with
import { createCipheriv, createHash } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import {
  aesCbcDecrypt,
  aesCbcEncrypt,
  md5,
  rc4,
  sha1,
  sha256,
  sha384,
  sha512,
} from "../../src/crypto/cipher.ts";

const some = (length: number, seed: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => ((index + 1) * (seed * 2 + 7) * 31) >> 3);

const hex = (data: Uint8Array): string =>
  Array.from(data, (byte) => byte.toString(16).padStart(2, "0")).join("");
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

// every length about a block's end, where the padding goes on to another block
const LENGTHS = [0, 1, 55, 56, 63, 64, 65, 111, 112, 119, 127, 128, 129, 1000];

describe("the ciphers of protected files", () => {
  it.each([
    ["md5", md5],
    ["sha1", sha1],
    ["sha256", sha256],
    ["sha384", sha384],
    ["sha512", sha512],
  ] as const)("%s agrees with node's", (name, digest) => {
    for (const length of LENGTHS) {
      const data = some(length, length);
      expect(hex(digest(data)), `${length} bytes`).toBe(
        createHash(name).update(data).digest("hex"),
      );
    }
  });

  it.each([16, 24, 32])("AES with a key of %i bytes agrees with node's", (size) => {
    const key = some(size, 3);
    const iv = some(16, 5);
    const data = some(16 * 40, 9);
    const cipher = createCipheriv(`aes-${size * 8}-cbc`, key, iv).setAutoPadding(false);
    const encrypted = new Uint8Array([...cipher.update(data), ...cipher.final()]);
    expect(hex(aesCbcEncrypt(key, iv, data))).toBe(hex(encrypted));
    expect(hex(aesCbcDecrypt(key, iv, encrypted))).toBe(hex(data));
    // the view of a larger buffer, and a last block cut short
    const within = new Uint8Array([1, 2, 3, ...encrypted, 4, 5]).subarray(3);
    expect(hex(aesCbcDecrypt(key, iv, within))).toBe(hex(data));
  });

  it("RC4 gives its published values", () => {
    expect(hex(rc4(bytes("Key"), bytes("Plaintext")))).toBe("bbf316e8d940af0ad3");
    expect(hex(rc4(bytes("Secret"), bytes("Attack at dawn")))).toBe("45a01f645fc35b383552544b9bf5");
  });
});
