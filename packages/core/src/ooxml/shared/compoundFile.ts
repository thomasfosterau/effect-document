/**
 * The streams of a Compound File Binary container ([MS-CFB]), which Office
 * puts around a protected package. Every chain of sectors is followed no
 * further than the file has sectors, so a looping one ends.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";

/** The signature of a compound file. */
const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/** Whether `data` starts as a compound file does. */
export const isCompoundFile = (data: Uint8Array): boolean =>
  SIGNATURE.every((byte, index) => data[index] === byte);

/** Sector numbers from here on are not sectors, but marks such as the end of a chain. */
const LAST_SECTOR = 0xfffffffa;
const MINI_SECTOR = 64;
const DIRECTORY_ENTRY = 128;
/** How many of the sectors that hold the allocation table the header names itself. */
const IN_HEADER = 109;

/** Where a chain of sectors is: each sector's place in the file, and the sector after it. */
interface Sectors {
  readonly size: number;
  readonly count: number;
  readonly source: Uint8Array;
  readonly at: (sector: number) => number;
  readonly after: (sector: number) => number;
}

/** A little-endian number at `at`; one past the end is no sector. */
export const wordAt = (data: Uint8Array, at: number): number =>
  at + 4 > data.length
    ? 0xffffffff
    : (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16) | (data[at + 3]! << 24)) >>> 0;

const shortAt = (data: Uint8Array, at: number): number =>
  (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8);

/** The sectors of a chain, from its first. */
const chain = ({ count, after }: Sectors, first: number): ReadonlyArray<number> => {
  const found: Array<number> = [];
  for (let next = first; next < LAST_SECTOR && found.length < count; next = after(next))
    found.push(next);
  return found;
};

/** The bytes of a chain of sectors. */
const read = (sectors: Sectors, first: number): Uint8Array => {
  const { size, source, at } = sectors;
  const found = chain(sectors, first);
  const out = new Uint8Array(found.length * size);
  found.forEach((sector, index) => {
    out.set(source.subarray(at(sector), at(sector) + size), index * size);
  });
  return out;
};

/** The sectors that hold the allocation table: the header's, and a chain of more. */
const tableSectors = (data: Uint8Array, size: number, count: number): ReadonlyArray<number> => {
  const named = Array.makeBy(IN_HEADER, (index) => wordAt(data, 76 + index * 4));
  let next = wordAt(data, 68);
  for (let seen = 0; next < LAST_SECTOR && seen < count; seen++) {
    const at = (next + 1) * size;
    for (let offset = 0; offset < size - 4; offset += 4) named.push(wordAt(data, at + offset));
    next = wordAt(data, at + size - 4);
  }
  return named.filter((sector) => sector < count);
};

const sectorsOf = (data: Uint8Array): Option.Option<Sectors> => {
  const shift = shortAt(data, 30);
  if (shift !== 9 && shift !== 12) return Option.none();
  const size = 2 ** shift;
  const count = Math.ceil(data.length / size);
  const table = tableSectors(data, size, count);
  return Option.some({
    size,
    count,
    source: data,
    at: (sector) => (sector + 1) * size,
    after: (sector) => {
      const inTable = table[Math.floor((sector * 4) / size)];
      return inTable === undefined
        ? LAST_SECTOR
        : wordAt(data, (inTable + 1) * size + ((sector * 4) % size));
    },
  });
};

/** What the directory says of a stream. */
interface Entry {
  readonly name: string;
  readonly first: number;
  readonly size: number;
}

const entriesOf = (directory: Uint8Array): ReadonlyArray<Entry> =>
  Array.makeBy(Math.max(1, directory.length / DIRECTORY_ENTRY), (index) => {
    const at = index * DIRECTORY_ENTRY;
    const length = Math.min(64, shortAt(directory, at + 64));
    return {
      name: new TextDecoder("utf-16le").decode(
        directory.subarray(at, at + Math.max(0, length - 2)),
      ),
      first: wordAt(directory, at + 116),
      size: wordAt(directory, at + 120),
    };
  });

/** A compound file's streams by name; none when it is not one that can be read. */
export const compoundStreams = (
  data: Uint8Array,
): Option.Option<(name: string) => Option.Option<Uint8Array>> =>
  Option.flatMap(Option.filter(Option.some(data), isCompoundFile), (file) =>
    Option.flatMap(sectorsOf(file), (sectors) => {
      const entries = entriesOf(read(sectors, wordAt(file, 48)));
      const [root] = entries;
      if (root === undefined || root.name !== "Root Entry") return Option.none();
      // streams below a size are kept together in the root's, in sectors of their own
      const smallest = wordAt(file, 56);
      const miniTable = read(sectors, wordAt(file, 60));
      const mini = read(sectors, root.first);
      const miniSectors: Sectors = {
        size: MINI_SECTOR,
        count: Math.ceil(mini.length / MINI_SECTOR),
        source: mini,
        at: (sector) => sector * MINI_SECTOR,
        after: (sector) => wordAt(miniTable, sector * 4),
      };
      return Option.some((name) =>
        Option.map(
          Array.findFirst(entries, (entry) => entry.name === name),
          ({ first, size }) =>
            read(size < smallest ? miniSectors : sectors, first).subarray(0, size),
        ),
      );
    }),
  );
