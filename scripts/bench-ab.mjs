/**
 * Benchmarks this checkout's build against another ref's, the two
 * interleaved: `node scripts/bench-ab.mjs <format>... [--base <ref>]`, a
 * format being the name of a `bench/<format>.bench.ts`. The base is checked
 * out and built in a scratch worktree, which gets a copy of this checkout's
 * benchmark files, so a new benchmark also runs against the base. The
 * comparison itself is in `bench/harness.ts`, whose `BENCH_*` settings apply.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const root = resolve(".");
const SUFFIX = ".bench.ts";
const benchFiles = readdirSync("bench").filter((name) => name.endsWith(".ts"));
const formats = benchFiles
  .filter((benchFile) => benchFile.endsWith(SUFFIX))
  .map((benchFile) => benchFile.slice(0, -SUFFIX.length));

const { values, positionals } = parseArgs({
  // a `--` before the arguments is passed on by some task runners
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { base: { type: "string", default: "origin/trunk" } },
  allowPositionals: true,
});
const unknown = positionals.filter((name) => !formats.includes(name));
if (positionals.length === 0 || unknown.length > 0) {
  console.error(
    `usage: vp run bench:ab <format>... [--base <ref>]\nformats: ${formats.join(", ")}`,
  );
  process.exit(1);
}

const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = git("rev-parse", "--verify", `${values.base}^{commit}`);
const base = join(root, ".claude", "worktrees", `bench-${commit.slice(0, 12)}`);
if (existsSync(base))
  throw new Error(`${base} exists: remove it with \`git worktree remove --force\` first`);

const vp = join(root, "node_modules", ".bin", "vp");
/** Runs `vp` in the base, its output on stderr so that stdout holds only the tables. */
const inBase = (...args) =>
  execFileSync(vp, args, {
    cwd: base,
    env: { ...process.env, VP_GIT_HOOKS: "0" },
    stdio: ["ignore", process.stderr, process.stderr],
  });

try {
  git("worktree", "add", "--detach", base, commit);
  inBase("install", "--frozen-lockfile");
  inBase("run", "-r", "build");
  for (const name of benchFiles) cpSync(join("bench", name), join(base, "bench", name));
  console.log(`Base: ${values.base} (${commit.slice(0, 12)}).`);
  for (const format of positionals)
    execFileSync(process.execPath, ["--expose-gc", join(root, "bench", format + SUFFIX)], {
      cwd: root,
      env: {
        BENCH_TIME: "20000",
        BENCH_PROCESSES: "10",
        ...process.env,
        BENCH_BASE: join(base, "bench"),
      },
      stdio: "inherit",
    });
} finally {
  if (existsSync(base)) git("worktree", "remove", "--force", base);
}
