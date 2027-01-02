/** ZIP archives, as the formats that are one read and write them: within limits, and the same bytes every time. */

import * as MutableHashSet from "effect/MutableHashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { strToU8, unzipSync, type Zippable, zipSync } from "fflate";
import { limitSetting, settingOr } from "../io/settings.ts";

/** Limits against zip bombs; any left out (or `none`) take their default. */
export const ZipLimits = Schema.Struct({
  /** The most entries the zip may list. Defaults to 10,000. */
  maxEntries: limitSetting,
  /** The largest uncompressed size of any one part read. Defaults to 256 MiB. */
  maxEntrySize: limitSetting,
  /** The most uncompressed bytes inflated for the parts read, in total. Defaults to 512 MiB. */
  maxTotalSize: limitSetting,
});
export type ZipLimits = typeof ZipLimits.Type;

/** {@link ZipLimits} with every limit filled in. */
export interface ResolvedZipLimits {
  readonly maxEntries: number;
  readonly maxEntrySize: number;
  readonly maxTotalSize: number;
}

/** Fill in every limit left out with its default. */
export const resolvedLimits = (limits: ZipLimits): ResolvedZipLimits => ({
  maxEntries: settingOr(limits.maxEntries, 10_000),
  maxEntrySize: settingOr(limits.maxEntrySize, 256 * 1024 * 1024),
  maxTotalSize: settingOr(limits.maxTotalSize, 512 * 1024 * 1024),
});

/** Why an archive can't be read. */
export class ZipError extends Error {
  readonly kind: "LimitExceeded" | "InvalidContainer";

  constructor(kind: ZipError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

interface Entry {
  readonly name: string;
  readonly originalSize: number;
}

/** The end-of-central-directory signature, `PK\x05\x06`. */
const EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06];

/** How far from the end the end-of-central-directory record can start: its 22 bytes plus a comment of up to 64 KiB. */
const EOCD_SEARCH = 22 + 0xffff;

/** Whether `sig` is at offset `at` of `bytes`. */
const signatureAt = (bytes: Uint8Array, at: number, sig: ReadonlyArray<number>): boolean =>
  sig.every((value, index) => bytes[at + index] === value);

/** Whether an archive is without its central directory, which fflate would only call "invalid zip data". */
const isCutShort = (data: Uint8Array): boolean => {
  const tail = data.subarray(Math.max(0, data.length - EOCD_SEARCH));
  return (
    signatureAt(data, 0, [0x50, 0x4b]) &&
    !tail.some((_, index) => signatureAt(tail, index, EOCD_SIGNATURE))
  );
};

/** Whether `bytes` opens as a zip: a local file header, or an empty archive's end record. */
export const isZip = (bytes: Uint8Array): boolean =>
  bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);

/** The key that an entry is found by: its name, in lower case. */
const keyOf = (name: string): string => name.toLowerCase();

/**
 * The entries of an archive, each inflated when it is first read, and found
 * by its name in any case. Throws a {@link ZipError}.
 */
export class ZipReader {
  private readonly data: Uint8Array;
  private readonly entries = new Map<string, Entry>();
  private readonly cache = new Map<string, Uint8Array>();
  private readonly limits: ResolvedZipLimits;
  private inflated = 0;

  constructor(data: Uint8Array, limits: ZipLimits = {}) {
    this.data = data;
    this.limits = resolvedLimits(limits);
    const { maxEntries } = this.limits;
    if (isCutShort(data))
      throw new ZipError(
        "InvalidContainer",
        "a zip without its central directory (truncated, or written as a stream and never finished)",
      );
    // list the central directory without inflating anything
    const listed = Result.try({
      try: () =>
        unzipSync(data, {
          filter: ({ name, originalSize }) => {
            if (this.entries.size >= maxEntries)
              throw new ZipError("LimitExceeded", `more than ${maxEntries} zip entries`);
            this.entries.set(keyOf(name), { name, originalSize });
            return false;
          },
        }),
      catch: (cause) =>
        cause instanceof ZipError
          ? cause
          : new ZipError("InvalidContainer", `not a readable zip: ${String(cause)}`),
    });
    if (Result.isFailure(listed)) throw listed.failure;
  }

  /** Count what an entry inflates to, before it is: fflate never inflates past its declared size. */
  private charge({ name, originalSize }: Entry): void {
    const { maxEntrySize, maxTotalSize } = this.limits;
    if (originalSize > maxEntrySize)
      throw new ZipError(
        "LimitExceeded",
        `${name} is ${originalSize} bytes uncompressed, over the ${maxEntrySize}-byte limit`,
      );
    if (this.inflated + originalSize > maxTotalSize)
      throw new ZipError(
        "LimitExceeded",
        `the parts read exceed the ${maxTotalSize}-byte total limit`,
      );
    this.inflated += originalSize;
  }

  /** An entry's bytes, or none if there is no such entry. */
  bytes(name: string): Option.Option<Uint8Array> {
    const key = keyOf(name);
    if (!this.entries.has(key)) return Option.none();
    this.prefetch([name]);
    return Option.fromUndefinedOr(this.cache.get(key));
  }

  /**
   * Inflate several entries in one pass over the directory, which reading one
   * alone goes through as well. Any that are absent or already read are passed
   * over.
   */
  prefetch(names: ReadonlyArray<string>): void {
    const wanted = MutableHashSet.fromIterable(
      names.map(keyOf).filter((key) => this.entries.has(key) && !this.cache.has(key)),
    );
    if (MutableHashSet.size(wanted) === 0) return;
    const found = unzipSync(this.data, {
      filter: (file) => {
        const key = keyOf(file.name);
        // of two entries with one name, the last is the one that counts
        if (!MutableHashSet.has(wanted, key) || this.entries.get(key)?.name !== file.name)
          return false;
        this.charge(file);
        return true;
      },
    });
    Record.toEntries(found).forEach(([name, data]) => this.cache.set(keyOf(name), data));
  }
}

/**
 * The timestamp written into archives, so that the same document gives the
 * same bytes: 1980-01-01 00:00, the DOS epoch. fflate takes an entry's time
 * from the date's *local* fields, so this is built from local fields, afresh
 * for each archive: the same fields in every time zone, even when the zone
 * changes while the program runs.
 */
const zipMtime = (): Date =>
  // oxlint-disable-next-line effect/use-clock-service -- a fixed epoch, not the current time
  new Date(1980, 0, 1, 0, 0, 0);

/** How hard to compress. */
export const CompressionLevel = Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
export type CompressionLevel = typeof CompressionLevel.Type;

/** An archive of `files`, in their order; those in `stored` are not compressed. */
export const zipOf = (
  files: Readonly<Record<string, string | Uint8Array>>,
  level: CompressionLevel,
  stored: ReadonlyArray<string> = [],
): Uint8Array => {
  const entries: Zippable = {};
  for (const [name, content] of Object.entries(files))
    entries[name] = [
      Predicate.isString(content) ? strToU8(content) : content,
      { level: stored.includes(name) ? 0 : level },
    ];
  return zipSync(entries, { mtime: zipMtime() });
};
