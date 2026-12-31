/**
 * The shared benchmark harness: runs every case of a group many times, one
 * case after another (each warmed up, then sampled for its share of the
 * group's time), and reports the median and best time per run, the throughput over the
 * input's size, each case's ratio to the fastest, and the heap its result
 * holds.
 *
 * Plain Node (no Effect runtime around the timing loop): a case is a
 * function returning a value or a promise, and the harness keeps the value
 * alive so the engine cannot drop the work.
 */

// oxlint-disable-next-line effect/use-command-executor-service -- the harness is plain Node, no Effect runtime around the timing (see above); a child per case is spawned between timings
import { spawnSync } from "node:child_process";
import * as Array from "effect/Array";
import * as Order from "effect/Order";

/** One competitor in a group: a name and the work one timed run does. */
export interface Case {
  readonly name: string;
  readonly run: () => unknown;
}

/** A set of cases doing the same work over the same input. */
export interface Group {
  readonly name: string;
  /** The input's size in bytes, for the throughput column. */
  readonly bytes: number;
  readonly cases: ReadonlyArray<Case>;
  /** The fewest rounds to run, however long they take (default 15). */
  readonly minRounds?: number | undefined;
}

/** How long to keep sampling one group, in milliseconds (`BENCH_TIME`, default 3000). */
const budget = Number(process.env["BENCH_TIME"] ?? 3000);
/** Only groups whose name contains this (`BENCH_FILTER`). */
const filter = process.env["BENCH_FILTER"] ?? "";

/** `global.gc`, when Node runs with `--expose-gc` (the `vp run bench*` tasks do). */
const gc = globalThis.gc;

let sink: unknown;

const time = async (run: () => unknown): Promise<number> => {
  // drop the previous case's result first: kept alive, it would be copied by
  // the collections this case triggers, charging one case for another's output
  sink = undefined;
  const start = performance.now();
  const value = run();
  sink = value instanceof Promise ? await value : value;
  return performance.now() - start;
};

/** The JS heap in use plus the `ArrayBuffer` bytes outside it (a writer's output lives there). */
const heapAndBuffers = (): number => {
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
};

/**
 * The memory one run's result holds, in bytes: the heap after a collection
 * with the result alive, less the heap after one without it. Needs
 * `--expose-gc`; `undefined` without it.
 */
const retained = async (run: () => unknown): Promise<number | undefined> => {
  if (gc === undefined) return undefined;
  // twice each time: one collection can leave the previous one's work unfinished
  sink = undefined;
  gc();
  gc();
  const before = heapAndBuffers();
  const value = run();
  sink = value instanceof Promise ? await value : value;
  gc();
  gc();
  const after = heapAndBuffers();
  sink = undefined;
  return Math.max(0, after - before);
};

const median = (xs: ReadonlyArray<number>): number => {
  const sorted = Array.sort(xs, Order.Number);
  return sorted[Math.floor(sorted.length / 2)]!;
};

const pad = (text: string, count: number) => text.padEnd(count);
const padL = (text: string, count: number) => text.padStart(count);

/**
 * Time one block of a case: a few warm-up runs (the first block only), then
 * samples for at least `minRounds` runs and until `budget` ms have passed (at
 * most 1000). Each block runs one case on its own, not interleaved run by run
 * with the others: interleaved, a case is charged for the collections the
 * garbage of the case before it brings on, which penalises whichever
 * allocates most.
 */
const sampleCase = async (
  current: Case,
  minRounds: number,
  caseBudget: number,
  warm: boolean,
): Promise<Array<number>> => {
  if (warm) for (let index = 0; index < 3; index++) await time(current.run);
  const samples: Array<number> = [];
  const deadline = performance.now() + caseBudget;
  while (samples.length < minRounds || (performance.now() < deadline && samples.length < 1000))
    samples.push(await time(current.run));
  sink = undefined;
  return samples;
};

/**
 * How many blocks each case is sampled in (`BENCH_BLOCKS`, default 5). A
 * machine's speed drifts over a run (a shared VM's by a third or more), and
 * a case sampled in one block takes whatever speed its block ran at: in
 * several short blocks, the cases taking turns (in reverse order every other
 * round, so none always follows the same one), every case meets the drift
 * alike.
 */
const blocks = Math.max(1, Number(process.env["BENCH_BLOCKS"] ?? 5));

/** Every case's samples, the group's time shared between them. */
const sampleGroup = async (
  cases: ReadonlyArray<Case>,
  minRounds: number,
  groupBudget = budget,
): Promise<Array<Array<number>>> => {
  const out: Array<Array<number>> = cases.map(() => []);
  const perBlock = Math.ceil(minRounds / blocks);
  for (let round = 0; round < blocks; round++) {
    const order = round % 2 === 0 ? cases.keys() : [...cases.keys()].toReversed();
    for (const item of order) {
      const current = cases[item]!;
      out[item]!.push(
        ...(await sampleCase(current, perBlock, groupBudget / cases.length / blocks, round === 0)),
      );
    }
  }
  return out;
};

/**
 * Each case's result's memory, measured one case at a time: the median of
 * three readings, as a collection finishing work left by an earlier case can
 * shrink the heap under one reading.
 */
const memory = async (cases: ReadonlyArray<Case>): Promise<Array<number | undefined>> => {
  const out: Array<number | undefined> = [];
  for (const current of cases) {
    const readings: Array<number> = [];
    for (let index = 0; index < 3; index++) {
      const bytes = await retained(current.run);
      if (bytes !== undefined) readings.push(bytes);
    }
    out.push(Array.match(readings, { onEmpty: () => undefined, onNonEmpty: median }));
  }
  return out;
};

const megabytes = (bytes: number | undefined): string =>
  bytes === undefined ? "–" : (bytes / 1e6).toFixed(1);

/** A group's results as a Markdown table. */
const printTable = (
  group: Group,
  samples: ReadonlyArray<ReadonlyArray<number>>,
  heaps: ReadonlyArray<number | undefined>,
): void => {
  const medians = samples.map(median);
  // the mean counts every run's collections: where runs split between ones a
  // scavenge lands in and ones it does not, the median falls on either side of
  // the split, and the mean is what a caller's throughput is
  const means = samples.map(
    (sample) => sample.reduce((total, second) => total + second, 0) / sample.length,
  );
  const fastestMean = Math.min(...means);
  const fastest = Math.min(...medians);
  // the best run is the least disturbed by a noisy machine; its ratio is the steadier one
  const bests = samples.map((sample) => Math.min(...sample));
  const fastestBest = Math.min(...bests);
  const mb = group.bytes / 1e6;
  const runs = samples.map((sample) => sample.length);
  console.log(
    `## ${group.name} (${mb.toFixed(2)} MB, ${Math.min(...runs)}–${Math.max(...runs)} runs a case)\n`,
  );
  console.log(
    `| ${pad("case", 34)} | ${padL("median ms", 10)} | ${padL("mean ms", 9)} | ${padL("best ms", 9)} | ${padL("MB/s", 8)} | ${padL("vs fastest", 10)} | ${padL("mean vs mean", 12)} | ${padL("best vs best", 12)} | ${padL("result MB", 9)} |`,
  );
  console.log(
    `| ${"-".repeat(34)} | ${"-".repeat(9)}: | ${"-".repeat(8)}: | ${"-".repeat(8)}: | ${"-".repeat(7)}: | ${"-".repeat(9)}: | ${"-".repeat(11)}: | ${"-".repeat(11)}: | ${"-".repeat(8)}: |`,
  );
  group.cases.forEach((current, index) => {
    const size = medians[index]!;
    console.log(
      `| ${pad(current.name, 34)} | ${padL(size.toFixed(2), 10)} | ${padL(means[index]!.toFixed(2), 9)} | ${padL(bests[index]!.toFixed(2), 9)} | ${padL((mb / (size / 1000)).toFixed(1), 8)} | ${padL(`${(size / fastest).toFixed(2)}x`, 10)} | ${padL(`${(means[index]! / fastestMean).toFixed(2)}x`, 12)} | ${padL(`${(bests[index]! / fastestBest).toFixed(2)}x`, 12)} | ${padL(megabytes(heaps[index]), 9)} |`,
    );
  });
  console.log("");
};

/**
 * A group, or how to build it. A built group's inputs stay alive while every
 * later group runs, and a large live heap slows the collections that
 * allocation-heavy cases trigger; a group built only when it runs (and
 * dropped after) measures each case against its own inputs only.
 */
export type GroupSource = Group | { readonly name: string; readonly build: () => Group };

const build = (source: GroupSource): Group => ("build" in source ? source.build() : source);

/**
 * Whether each case runs in a process of its own (`BENCH_ISOLATE`, on unless
 * `0`). In one process, a case's speed depends on the cases before it: the
 * type feedback they left on code they share with it (every configuration of
 * a reader runs the same scanner), and the garbage they left in the old
 * generation, both of which this harness measured as a third of a CSV read's
 * time. A fresh process per case is how an application meets one library.
 */
const isolate = process.env["BENCH_ISOLATE"] !== "0";
/** In a child process: the group (among the filtered ones) and case it runs, as `group:case`. */
const child = process.env["BENCH_CHILD"];
/** The prefix of the line a child reports its results on. */
const RESULT = "BENCH_RESULT ";

/** One case's results, as a child process reports them. */
interface CaseResult {
  readonly samples: ReadonlyArray<number>;
  /** The bytes its result holds, or -1 where they cannot be measured (JSON holds no `undefined`). */
  readonly heap: number;
}

/** Run case `index` of a group of `script` in a process of its own, sampled for its share of the group's time. */
const runIsolated = (
  groupIndex: number,
  index: number,
  cases: number,
  script = process.argv[1] ?? "",
): CaseResult => {
  const result = spawnSync(process.execPath, [...process.execArgv, script], {
    env: { ...process.env, BENCH_CHILD: `${groupIndex}:${index}`, BENCH_SHARE: String(cases) },
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const line = result.stdout.split("\n").find((part) => part.startsWith(RESULT));
  if (line === undefined)
    // oxlint-disable-next-line effect/avoid-untagged-errors -- a failed benchmark run ends the script: plain Node, no Effect runtime here
    throw new Error(`benchmark case ${groupIndex}:${index} of ${script} failed:\n${result.stderr}`);
  // oxlint-disable-next-line effect/avoid-direct-json, typescript/no-unsafe-type-assertion, effect/casting-awareness, effect/require-safety-comment-for-type-assertion -- SAFETY: the line is the child's own `JSON.stringify` of a CaseResult, below
  return JSON.parse(line.slice(RESULT.length)) as CaseResult;
};

/**
 * How many processes each case runs in (`BENCH_PROCESSES`, default 3). The
 * cases take turns, a process each, in reverse order every other round, and
 * a case's samples are pooled over its processes: a machine's speed drifts
 * over minutes, and one process a case would give each the speed of its own
 * minute.
 */
const processes = Math.max(1, Number(process.env["BENCH_PROCESSES"] ?? 3));

/** Every case of a group run in {@link processes} processes each, its samples pooled. */
const isolatedRounds = (groupIndex: number, cases: number): ReadonlyArray<CaseResult> => {
  const pooled = Array.makeBy(cases, () => ({ samples: Array.empty<number>(), heap: -1 }));
  const indexes = Array.makeBy(cases, (item) => item);
  for (let round = 0; round < processes; round++)
    for (const item of round % 2 === 0 ? indexes : indexes.toReversed()) {
      // each process takes its share of the case's time
      const result = runIsolated(groupIndex, item, cases * processes);
      const into = pooled[item]!;
      into.samples.push(...result.samples);
      if (into.heap < 0) into.heap = result.heap;
    }
  return pooled;
};

/**
 * The `bench/` directory beside the build to compare this one with
 * (`BENCH_BASE`, which `vp run bench:ab` sets): it holds a copy of these
 * benchmark files, so each case runs the same code against either build.
 */
const baseBench = process.env["BENCH_BASE"];

/** One case's samples from the two builds, a list for each process, in the order they ran. */
interface Compared {
  readonly name: string;
  readonly base: Array<ReadonlyArray<number>>;
  readonly head: Array<ReadonlyArray<number>>;
}

/** This package's cases of a group, run against both builds: one process of each in turn, the first alternating. */
const compareBuilds = (group: Group, groupIndex: number, base: string): ReadonlyArray<Compared> => {
  const script = process.argv[1] ?? "";
  const baseScript = `${base}/${script.split(/[\\/]/).at(-1)}`;
  const ours = group.cases.flatMap(({ name }, index) => {
    const result: Compared = { name, base: [], head: [] };
    return name.startsWith("effect-document") ? [{ index, result }] : [];
  });
  for (let round = 0; round < processes; round++)
    for (const { index, result } of ours) {
      const sides = [
        { script: baseScript, into: result.base },
        { script, into: result.head },
      ];
      for (const side of round % 2 === 0 ? sides : sides.toReversed())
        side.into.push(
          runIsolated(groupIndex, index, ours.length * 2 * processes, side.script).samples,
        );
    }
  return ours.map(({ result }) => result);
};

const percent = (ratio: number): string =>
  `${ratio < 1 ? "−" : "+"}${Math.abs((ratio - 1) * 100).toFixed(1)}%`;

/**
 * An interval for the median of the rounds: the lowest and highest of them,
 * less one at each end from 9 rounds up. It misses the true median about one
 * time in 25 at 9 rounds and one in 50 at 10.
 */
const interval = (xs: ReadonlyArray<number>): readonly [low: number, high: number] => {
  const sorted = Array.sort(xs, Order.Number);
  const trim = sorted.length >= 9 ? 1 : 0;
  return [sorted[trim]!, sorted[sorted.length - 1 - trim]!];
};

/** An {@link interval} as text, each end as `show` puts it. */
const range = (xs: ReadonlyArray<number>, show: (x: number) => string): string =>
  interval(xs).map(show).join(" to ");

/** The median and {@link interval} of `xs`, in milliseconds. */
const ms = (xs: ReadonlyArray<number>): string =>
  `${median(xs).toFixed(2)} (${range(xs, (index) => index.toFixed(2))})`;

/**
 * Both builds' times as a Markdown table. The change is the median over the
 * rounds of head's median over base's, the two having run one after the
 * other; it is called only when its whole interval is on one side of none.
 */
const printComparison = (group: Group, results: ReadonlyArray<Compared>): void => {
  console.log(`## ${group.name} (${(group.bytes / 1e6).toFixed(2)} MB, ${processes} rounds)\n`);
  console.log("| case | base ms (range) | head ms (range) | change in time | change (range) | |");
  console.log("| --- | ---: | ---: | ---: | ---: | --- |");
  for (const { name, base, head } of results) {
    const before = base.map(median);
    const after = head.map(median);
    const ratios = after.map((item, index) => item / before[index]!);
    const [low, high] = interval(ratios);
    // fewer rounds than 6 agree by chance too often to call
    const verdict =
      ratios.length < 6
        ? "too few rounds"
        : high < 1
          ? "faster"
          : low > 1
            ? "slower"
            : "no clear change";
    console.log(
      `| ${name} | ${ms(before)} | ${ms(after)} | ${percent(median(ratios))} | ${range(ratios, percent)} | ${verdict} |`,
    );
  }
  console.log("");
};

/** In a child process: run its one case and report it on stdout. */
const runChild = async (groups: ReadonlyArray<GroupSource>, which: string): Promise<void> => {
  const [value, code] = which.split(":").map(Number);
  const source = groups[value ?? 0];
  const group = source === undefined ? undefined : build(source);
  const one = group?.cases[code ?? 0];
  // oxlint-disable-next-line effect/avoid-untagged-errors -- as above
  if (group === undefined || one === undefined) throw new Error(`no benchmark case ${which}`);
  const share = Number(process.env["BENCH_SHARE"] ?? 1);
  const [samples = []] = await sampleGroup([one], group.minRounds ?? 15, budget / share);
  const [heap] = await memory([one]);
  // oxlint-disable-next-line effect/avoid-direct-json -- the report to the parent process, read back above
  console.log(RESULT + JSON.stringify({ samples, heap: heap ?? -1 }));
};

/** Run each group's cases for {@link budget} ms, each in its own process (see {@link isolate}), and print a table. */
export const runGroups = async (
  title: string,
  groups: ReadonlyArray<GroupSource>,
): Promise<unknown> => {
  const chosen = groups.filter((group) => group.name.includes(filter));
  if (child !== undefined) return runChild(chosen, child);
  console.log(`\n# ${title}\n`);
  for (const [groupIndex, source] of chosen.entries()) {
    const group = build(source);
    if (baseBench !== undefined) {
      printComparison(group, compareBuilds(group, groupIndex, baseBench));
    } else if (isolate) {
      const results = isolatedRounds(groupIndex, group.cases.length);
      printTable(
        group,
        results.map((result) => result.samples),
        results.map((result) => (result.heap < 0 ? undefined : result.heap)),
      );
    } else {
      const samples = await sampleGroup(group.cases, group.minRounds ?? 15);
      printTable(group, samples, await memory(group.cases));
    }
  }
  return sink;
};

/** A deterministic PRNG (mulberry32), so every run benchmarks the same data. */
export const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let product = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  product = (product + Math.imul(product ^ (product >>> 7), 61 | product)) ^ product;
  return ((product ^ (product >>> 14)) >>> 0) / 4294967296;
};
