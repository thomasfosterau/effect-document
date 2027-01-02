/**
 * The digests and ciphers that password-protected PDF and Office files name:
 * MD5, SHA-1, SHA-2, RC4 and AES in CBC mode. Written out, as the readers are
 * synchronous here and run in browsers, whose own are not. Only for reading protected files: none
 * of this resists timing attacks.
 */

import * as Option from "effect/Option";

/** What `make` gives, made when first asked for. */
export const once = <A>(make: () => A): (() => A) => {
  let made: Option.Option<A> = Option.none();
  return () => {
    const value = Option.getOrElse(made, make);
    made = Option.some(value);
    return value;
  };
};

/** `message` padded as MD5 and SHA-2 want it: a one bit, zeros, and its length in bits. */
const padded = (message: Uint8Array, block: 64 | 128, littleEndian: boolean): DataView => {
  const lengthSize = block / 8;
  const size = Math.ceil((message.length + 1 + lengthSize) / block) * block;
  const out = new Uint8Array(size);
  out.set(message);
  out[message.length] = 0x80;
  const view = new DataView(out.buffer);
  const bits = message.length * 8;
  const at = littleEndian ? size - lengthSize : size - 8;
  view.setUint32(littleEndian ? at : at + 4, bits, littleEndian);
  view.setUint32(littleEndian ? at + 4 : at, bits / 2 ** 32, littleEndian);
  return view;
};

// ============================================================================
// MD5 (RFC 1321)
// ============================================================================

const MD5_SHIFTS = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
] as const;

const md5Table = once(() =>
  Int32Array.from({ length: 64 }, (_, index) =>
    Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32),
  ),
);

export const md5 = (message: Uint8Array): Uint8Array => {
  const table = md5Table();
  const view = padded(message, 64, true);
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  for (let at = 0; at < view.byteLength; at += 64) {
    let s0 = state[0]!;
    let s1 = state[1]!;
    let s2 = state[2]!;
    let s3 = state[3]!;
    for (let step = 0; step < 64; step++) {
      const round = step >> 4;
      let mix: number;
      let word: number;
      if (round === 0) {
        mix = (s1 & s2) | (~s1 & s3);
        word = step;
      } else if (round === 1) {
        mix = (s3 & s1) | (~s3 & s2);
        word = (5 * step + 1) & 15;
      } else if (round === 2) {
        mix = s1 ^ s2 ^ s3;
        word = (3 * step + 5) & 15;
      } else {
        mix = s2 ^ (s1 | ~s3);
        word = (7 * step) & 15;
      }
      const sum = (s0 + mix + table[step]! + view.getInt32(at + word * 4, true)) | 0;
      const shift = MD5_SHIFTS[round]![step & 3]!;
      s0 = s3;
      s3 = s2;
      s2 = s1;
      s1 = (s1 + ((sum << shift) | (sum >>> (32 - shift)))) | 0;
    }
    state[0]! += s0;
    state[1]! += s1;
    state[2]! += s2;
    state[3]! += s3;
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((word, index) => out.setInt32(index * 4, word, true));
  return new Uint8Array(out.buffer);
};

/** A word of 32 bits rotated to the right. */
const rotate32 = (word: number, by: number): number => (word >>> by) | (word << (32 - by));

// ============================================================================
// SHA-1 (FIPS 180-4)
// ============================================================================

const SHA1_ROUNDS = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6] as const;

export const sha1 = (message: Uint8Array): Uint8Array => {
  const view = padded(message, 64, false);
  const state = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const words = new Int32Array(80);
  for (let at = 0; at < view.byteLength; at += 64) {
    for (let step = 0; step < 16; step++) words[step] = view.getInt32(at + step * 4);
    for (let step = 16; step < 80; step++)
      words[step] = rotate32(
        words[step - 3]! ^ words[step - 8]! ^ words[step - 14]! ^ words[step - 16]!,
        31,
      );
    let [s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0] = state;
    for (let step = 0; step < 80; step++) {
      const quarter = Math.floor(step / 20);
      const mixed =
        quarter === 0
          ? (s1 & s2) | (~s1 & s3)
          : quarter === 2
            ? (s1 & s2) | (s1 & s3) | (s2 & s3)
            : s1 ^ s2 ^ s3;
      const next = (rotate32(s0, 27) + mixed + s4 + SHA1_ROUNDS[quarter]! + words[step]!) | 0;
      s4 = s3;
      s3 = s2;
      s2 = rotate32(s1, 2);
      s1 = s0;
      s0 = next;
    }
    [s0, s1, s2, s3, s4].forEach((word, index) => {
      state[index]! += word;
    });
  }
  const out = new DataView(new ArrayBuffer(20));
  state.forEach((word, index) => out.setInt32(index * 4, word));
  return new Uint8Array(out.buffer);
};

// ============================================================================
// SHA-2 (FIPS 180-4)
// ============================================================================

const MASK_64 = (1n << 64n) - 1n;

/** The first 64 bits of the fractional part of the `root`th (2nd or 3rd) root of `prime`. */
const rootBits = (prime: bigint, root: 2n | 3n): bigint => {
  const target = prime << (64n * root);
  let low = 0n;
  let high = 1n << 70n;
  while (high - low > 1n) {
    const middle = (low + high) >> 1n;
    if (middle ** root <= target) low = middle;
    else high = middle;
  }
  return low & MASK_64;
};

const firstPrimes = (count: number): ReadonlyArray<bigint> => {
  const primes: bigint[] = [];
  for (let number = 2n; primes.length < count; number++)
    if (primes.every((prime) => number % prime !== 0n)) primes.push(number);
  return primes;
};

const highHalves = (words: ReadonlyArray<bigint>): Int32Array =>
  Int32Array.from(words, (word) => Number(word >> 32n));

/** The high and the low half of each word. */
const halves = (words: ReadonlyArray<bigint>): Int32Array => {
  const out = new DataView(new ArrayBuffer(words.length * 8));
  words.forEach((word, index) => out.setBigUint64(index * 8, word));
  return Int32Array.from({ length: words.length * 2 }, (_, index) => out.getInt32(index * 4));
};

/** The constants of SHA-2: of its rounds, and where SHA-512 and SHA-384 start. SHA-256's are the high halves. */
interface Sha2Constants {
  readonly rounds256: Int32Array;
  readonly rounds512: Int32Array;
  readonly start512: Int32Array;
  readonly start384: Int32Array;
  readonly start256: Int32Array;
}

const constants = once((): Sha2Constants => {
  const primes = firstPrimes(80);
  const rounds = primes.map((prime) => rootBits(prime, 3n));
  const start512 = primes.slice(0, 8).map((prime) => rootBits(prime, 2n));
  return {
    rounds256: highHalves(rounds.slice(0, 64)),
    rounds512: halves(rounds),
    start512: halves(start512),
    start384: halves(primes.slice(8, 16).map((prime) => rootBits(prime, 2n))),
    start256: highHalves(start512),
  };
});

export const sha256 = (message: Uint8Array): Uint8Array => {
  const { rounds256, start256 } = constants();
  const view = padded(message, 64, false);
  const state = start256.slice();
  const words = new Int32Array(64);
  for (let at = 0; at < view.byteLength; at += 64) {
    for (let step = 0; step < 16; step++) words[step] = view.getInt32(at + step * 4);
    for (let step = 16; step < 64; step++) {
      const older = words[step - 15]!;
      const newer = words[step - 2]!;
      const first = rotate32(older, 7) ^ rotate32(older, 18) ^ (older >>> 3);
      const second = rotate32(newer, 17) ^ rotate32(newer, 19) ^ (newer >>> 10);
      words[step] = words[step - 16]! + first + words[step - 7]! + second;
    }
    let [s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, s6 = 0, s7 = 0] = state;
    for (let step = 0; step < 64; step++) {
      const choice = (s4 & s5) ^ (~s4 & s6);
      const high = rotate32(s4, 6) ^ rotate32(s4, 11) ^ rotate32(s4, 25);
      const first = (s7 + high + choice + rounds256[step]! + words[step]!) | 0;
      const low = rotate32(s0, 2) ^ rotate32(s0, 13) ^ rotate32(s0, 22);
      const second = (low + ((s0 & s1) ^ (s0 & s2) ^ (s1 & s2))) | 0;
      s7 = s6;
      s6 = s5;
      s5 = s4;
      s4 = (s3 + first) | 0;
      s3 = s2;
      s2 = s1;
      s1 = s0;
      s0 = (first + second) | 0;
    }
    [s0, s1, s2, s3, s4, s5, s6, s7].forEach((word, index) => {
      state[index]! += word;
    });
  }
  const out = new DataView(new ArrayBuffer(32));
  state.forEach((word, index) => out.setInt32(index * 4, word));
  return new Uint8Array(out.buffer);
};

/** What a sum of low halves, each at least zero, carries over. */
const carried = (low: number): number => (low / 2 ** 32) | 0;

/** The words of a block after its first 16, in place. */
const expand512 = (words: Int32Array): void => {
  for (let at = 32; at < 160; at += 2) {
    const oldHigh = words[at - 30]!;
    const oldLow = words[at - 29]!;
    const newHigh = words[at - 4]!;
    const newLow = words[at - 3]!;
    const firstHigh =
      ((oldHigh >>> 1) | (oldLow << 31)) ^ ((oldHigh >>> 8) | (oldLow << 24)) ^ (oldHigh >>> 7);
    const firstLow =
      ((oldLow >>> 1) | (oldHigh << 31)) ^
      ((oldLow >>> 8) | (oldHigh << 24)) ^
      ((oldLow >>> 7) | (oldHigh << 25));
    const secondHigh =
      ((newHigh >>> 19) | (newLow << 13)) ^ ((newLow >>> 29) | (newHigh << 3)) ^ (newHigh >>> 6);
    const secondLow =
      ((newLow >>> 19) | (newHigh << 13)) ^
      ((newHigh >>> 29) | (newLow << 3)) ^
      ((newLow >>> 6) | (newHigh << 26));
    const low =
      (firstLow >>> 0) + (secondLow >>> 0) + (words[at - 31]! >>> 0) + (words[at - 13]! >>> 0);
    words[at] = firstHigh + secondHigh + words[at - 32]! + words[at - 14]! + carried(low);
    words[at + 1] = low;
  }
};

/** SHA-512 over halves of words, as numbers are many times faster than `BigInt`s: an Office file's key takes 100,000 digests. */
const sha512From = (message: Uint8Array, start: Int32Array, size: number): Uint8Array => {
  const rounds = constants().rounds512;
  const view = padded(message, 128, false);
  const state = start.slice();
  const words = new Int32Array(160);
  // the eight working words, each its high and its low half: the first of them is at `step`, going down
  const work = new Int32Array(160 + 16);
  for (let at = 0; at < view.byteLength; at += 128) {
    for (let index = 0; index < 32; index++) words[index] = view.getInt32(at + index * 4);
    expand512(words);
    work.set(state, 160);
    // a round moves each word one place on, which going down in `work` is for free
    for (let step = 0; step < 160; step += 2) {
      const first = 160 - step;
      const fifth = first + 8;
      const aHigh = work[first]!;
      const aLow = work[first + 1]!;
      const eHigh = work[fifth]!;
      const eLow = work[fifth + 1]!;
      const sumHigh =
        ((eHigh >>> 14) | (eLow << 18)) ^
        ((eHigh >>> 18) | (eLow << 14)) ^
        ((eLow >>> 9) | (eHigh << 23));
      const sumLow =
        ((eLow >>> 14) | (eHigh << 18)) ^
        ((eLow >>> 18) | (eHigh << 14)) ^
        ((eHigh >>> 9) | (eLow << 23));
      const choiceHigh = (eHigh & work[fifth + 2]!) ^ (~eHigh & work[fifth + 4]!);
      const choiceLow = (eLow & work[fifth + 3]!) ^ (~eLow & work[fifth + 5]!);
      const oneLow =
        (work[fifth + 7]! >>> 0) +
        (sumLow >>> 0) +
        (choiceLow >>> 0) +
        (rounds[step + 1]! >>> 0) +
        (words[step + 1]! >>> 0);
      const oneHigh =
        (work[fifth + 6]! + sumHigh + choiceHigh + rounds[step]! + words[step]! + carried(oneLow)) |
        0;
      const spreadHigh =
        ((aHigh >>> 28) | (aLow << 4)) ^
        ((aLow >>> 2) | (aHigh << 30)) ^
        ((aLow >>> 7) | (aHigh << 25));
      const spreadLow =
        ((aLow >>> 28) | (aHigh << 4)) ^
        ((aHigh >>> 2) | (aLow << 30)) ^
        ((aHigh >>> 7) | (aLow << 25));
      const bHigh = work[first + 2]!;
      const bLow = work[first + 3]!;
      const cHigh = work[first + 4]!;
      const cLow = work[first + 5]!;
      const mostHigh = (aHigh & bHigh) ^ (aHigh & cHigh) ^ (bHigh & cHigh);
      const mostLow = (aLow & bLow) ^ (aLow & cLow) ^ (bLow & cLow);
      const newELow = (work[fifth - 1]! >>> 0) + (oneLow >>> 0);
      work[fifth - 2] = work[fifth - 2]! + oneHigh + carried(newELow);
      work[fifth - 1] = newELow;
      const newALow = (oneLow >>> 0) + (spreadLow >>> 0) + (mostLow >>> 0);
      work[first - 2] = oneHigh + spreadHigh + mostHigh + carried(newALow);
      work[first - 1] = newALow;
    }
    for (let index = 0; index < 16; index += 2) {
      const low = (state[index + 1]! >>> 0) + (work[index + 1]! >>> 0);
      state[index] = state[index]! + work[index]! + carried(low);
      state[index + 1] = low;
    }
  }
  const out = new DataView(new ArrayBuffer(64));
  state.forEach((word, index) => out.setInt32(index * 4, word));
  return new Uint8Array(out.buffer, 0, size);
};

export const sha384 = (message: Uint8Array): Uint8Array =>
  sha512From(message, constants().start384, 48);

export const sha512 = (message: Uint8Array): Uint8Array =>
  sha512From(message, constants().start512, 64);

// ============================================================================
// RC4
// ============================================================================

/** RC4, which decrypts what it encrypts. */
export const rc4 = (key: Uint8Array, data: Uint8Array): Uint8Array => {
  const state = Uint8Array.from({ length: 256 }, (_, index) => index);
  let other = 0;
  for (let index = 0; index < 256; index++) {
    const value = state[index]!;
    other = (other + value + key[index % key.length]!) & 0xff;
    state[index] = state[other]!;
    state[other] = value;
  }
  const out = new Uint8Array(data.length);
  let at = 0;
  other = 0;
  for (let index = 0; index < data.length; index++) {
    at = (at + 1) & 0xff;
    const value = state[at]!;
    other = (other + value) & 0xff;
    const swapped = state[other]!;
    state[at] = swapped;
    state[other] = value;
    out[index] = data[index]! ^ state[(value + swapped) & 0xff]!;
  }
  return out;
};

// ============================================================================
// AES in CBC mode (FIPS 197)
// ============================================================================

/** The S-box and its inverse, and for decryption each byte's part of a column with `InvMixColumns` done. */
interface AesTables {
  readonly box: Uint8Array;
  readonly inverse: Uint8Array;
  readonly unmix: Int32Array;
}

/** Twice a byte, in the field AES works in. */
const double = (byte: number): number => ((byte << 1) ^ (byte & 0x80 ? 0x11b : 0)) & 0xff;

const tables = once((): AesTables => {
  const box = new Uint8Array(256);
  const inverse = new Uint8Array(256);
  const unmix = new Int32Array(256);
  // `power` goes through every byte but zero as the powers of 3, `reciprocal` as those of its inverse
  let power = 1;
  let reciprocal = 1;
  do {
    power ^= double(power);
    reciprocal ^= reciprocal << 1;
    reciprocal ^= reciprocal << 2;
    reciprocal ^= reciprocal << 4;
    reciprocal &= 0xff;
    if (reciprocal & 0x80) reciprocal ^= 0x09;
    const spread = reciprocal * 0x101;
    box[power] = 0x63 ^ reciprocal ^ (spread >> 7) ^ (spread >> 6) ^ (spread >> 5) ^ (spread >> 4);
  } while (power !== 1);
  box[0] = 0x63;
  box.forEach((value, byte) => {
    inverse[value] = byte;
  });
  for (let byte = 0; byte < 256; byte++) {
    const two = double(byte);
    const four = double(two);
    const eight = double(four);
    const nine = eight ^ byte;
    unmix[byte] = ((eight ^ four ^ two) << 24) | (nine << 16) | ((nine ^ four) << 8) | (nine ^ two);
  }
  return { box, inverse, unmix };
});

/** The round keys of a key of 16, 24 or 32 bytes, as big-endian words. */
const expandKey = (key: Uint8Array, box: Uint8Array): Int32Array => {
  const keyWords = key.length / 4;
  const view = new DataView(key.buffer, key.byteOffset, key.length);
  const words = new Int32Array(4 * (keyWords + 7));
  const substitute = (word: number): number =>
    (box[word >>> 24]! << 24) |
    (box[(word >>> 16) & 0xff]! << 16) |
    (box[(word >>> 8) & 0xff]! << 8) |
    box[word & 0xff]!;
  let constant = 1;
  for (let index = 0; index < words.length; index++) {
    if (index < keyWords) {
      words[index] = view.getInt32(index * 4);
      continue;
    }
    let word = words[index - 1]!;
    if (index % keyWords === 0) {
      word = substitute((word << 8) | (word >>> 24)) ^ (constant << 24);
      constant = double(constant);
    } else if (keyWords > 6 && index % keyWords === 4) word = substitute(word);
    words[index] = words[index - keyWords]! ^ word;
  }
  return words;
};

/** Decrypt whole blocks; what is left of a cut-short one is dropped, and padding is kept. */
export const aesCbcDecrypt = (key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array => {
  const { box, inverse, unmix } = tables();
  const keys = expandKey(key, box);
  const last = keys.length - 4;
  // the middle round keys with `InvMixColumns` done, so that a round is table lookups alone
  for (let index = 4; index < last; index++) {
    const word = keys[index]!;
    keys[index] =
      unmix[word >>> 24]! ^
      rotate32(unmix[(word >>> 16) & 0xff]!, 8) ^
      rotate32(unmix[(word >>> 8) & 0xff]!, 16) ^
      rotate32(unmix[word & 0xff]!, 24);
  }
  const size = data.length - (data.length % 16);
  const input = new DataView(data.buffer, data.byteOffset, data.length);
  const out = new Uint8Array(size);
  const output = new DataView(out.buffer);
  const chain = new DataView(iv.buffer, iv.byteOffset, 16);
  const before = new Int32Array([0, 4, 8, 12].map((at) => chain.getInt32(at)));
  const column = (b0: number, b1: number, b2: number, b3: number, roundKey: number): number =>
    unmix[inverse[b0 >>> 24]!]! ^
    rotate32(unmix[inverse[(b1 >>> 16) & 0xff]!]!, 8) ^
    rotate32(unmix[inverse[(b2 >>> 8) & 0xff]!]!, 16) ^
    rotate32(unmix[inverse[b3 & 0xff]!]!, 24) ^
    roundKey;
  const lastColumn = (b0: number, b1: number, b2: number, b3: number, roundKey: number): number =>
    ((inverse[b0 >>> 24]! << 24) |
      (inverse[(b1 >>> 16) & 0xff]! << 16) |
      (inverse[(b2 >>> 8) & 0xff]! << 8) |
      inverse[b3 & 0xff]!) ^
    roundKey;
  for (let at = 0; at < size; at += 16) {
    const block0 = input.getInt32(at);
    const block1 = input.getInt32(at + 4);
    const block2 = input.getInt32(at + 8);
    const block3 = input.getInt32(at + 12);
    let s0 = block0 ^ keys[last]!;
    let s1 = block1 ^ keys[last + 1]!;
    let s2 = block2 ^ keys[last + 2]!;
    let s3 = block3 ^ keys[last + 3]!;
    for (let round = last - 4; round > 0; round -= 4) {
      const t0 = column(s0, s3, s2, s1, keys[round]!);
      const t1 = column(s1, s0, s3, s2, keys[round + 1]!);
      const t2 = column(s2, s1, s0, s3, keys[round + 2]!);
      s3 = column(s3, s2, s1, s0, keys[round + 3]!);
      s0 = t0;
      s1 = t1;
      s2 = t2;
    }
    output.setInt32(at, lastColumn(s0, s3, s2, s1, keys[0]!) ^ before[0]!);
    output.setInt32(at + 4, lastColumn(s1, s0, s3, s2, keys[1]!) ^ before[1]!);
    output.setInt32(at + 8, lastColumn(s2, s1, s0, s3, keys[2]!) ^ before[2]!);
    output.setInt32(at + 12, lastColumn(s3, s2, s1, s0, keys[3]!) ^ before[3]!);
    before[0] = block0;
    before[1] = block1;
    before[2] = block2;
    before[3] = block3;
  }
  return out;
};

/** `MixColumns` on a block. */
const mixColumns = (block: Uint8Array): void => {
  for (let at = 0; at < 16; at += 4) {
    const column = block.slice(at, at + 4);
    const all = column[0]! ^ column[1]! ^ column[2]! ^ column[3]!;
    for (let row = 0; row < 4; row++)
      block[at + row]! ^= all ^ double(column[row]! ^ column[(row + 1) & 3]!);
  }
};

/** Encrypt whole blocks, with no padding: what the hash of the newest files asks for. */
export const aesCbcEncrypt = (key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array => {
  const { box } = tables();
  const keys = new DataView(new ArrayBuffer((key.length / 4 + 7) * 16));
  expandKey(key, box).forEach((word, index) => keys.setInt32(index * 4, word));
  const rounds = keys.byteLength / 16 - 1;
  const out = new Uint8Array(data.length);
  const shifted = new Uint8Array(16);
  const state = iv.slice(0, 16);
  const addKey = (round: number): void => {
    for (let index = 0; index < 16; index++) state[index]! ^= keys.getUint8(round * 16 + index);
  };
  for (let at = 0; at < data.length; at += 16) {
    for (let index = 0; index < 16; index++) state[index]! ^= data[at + index]!;
    addKey(0);
    for (let round = 1; round <= rounds; round++) {
      shifted.forEach((_, index) => {
        shifted[index] = box[state[(index * 5) & 15]!]!;
      });
      state.set(shifted);
      if (round < rounds) mixColumns(state);
      addKey(round);
    }
    out.set(state, at);
  }
  return out;
};
