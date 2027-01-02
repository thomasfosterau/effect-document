/**
 * Consumer smoke test: packs the package as `pnpm publish` would, lints the
 * tarball (publint, attw `esm-only`), installs it with its peers from the
 * registry into a scratch project, then imports and type-checks every entry
 * (`nodenext`, `skipLibCheck: false`). Needs the network.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packages = ["core"];
const root = resolve(".");
const bin = (name) => join(root, "node_modules", ".bin", name);
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });

const workspace = readFileSync("pnpm-workspace.yaml", "utf8");
/** A version from the workspace catalog, so the consumer matches the workspace. */
const catalogVersion = (name) => {
  const line = workspace
    .split("\n")
    .find((part) => part.trim().replaceAll('"', "").startsWith(`${name}: `));
  if (line === undefined)
    throw new Error(`no \`${name}\` entry in the pnpm-workspace.yaml catalog`);
  return line.split(": ")[1].trim();
};

const work = mkdtempSync(join(tmpdir(), "effect-document-pack-"));
try {
  const tarballs = [];
  const specifiers = [];
  for (const name of packages) {
    const dir = join(root, "packages", name);
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const packed = JSON.parse(
      execFileSync("pnpm", ["pack", "--json", "--pack-destination", work], {
        cwd: dir,
        encoding: "utf8",
      }),
    );
    const tarball = resolve(work, packed.filename);
    console.log(`\n${manifest.name}: ${tarball}`);
    run(bin("publint"), ["run", tarball, "--strict"], root);
    run(bin("attw"), [tarball, "--profile", "esm-only", "--format", "table-flipped"], root);
    tarballs.push(tarball);
    for (const key of Object.keys(manifest.exports ?? { ".": null })) {
      if (key !== "./package.json") specifiers.push(manifest.name + key.slice(1));
    }
  }

  const consumer = join(work, "consumer");
  run("mkdir", ["-p", consumer], work);
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }, null, 2),
  );
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      `effect@${catalogVersion("effect")}`,
      `@types/node@${catalogVersion("@types/node")}`,
      `@thomasfosterau/effect-parse@${catalogVersion("@thomasfosterau/effect-parse")}`,
      `@thomasfosterau/effect-xml@${catalogVersion("@thomasfosterau/effect-xml")}`,
      ...tarballs,
    ],
    consumer,
  );

  const imports = specifiers
    .map((specifier) => `await import(${JSON.stringify(specifier)});`)
    .join("\n");
  run("node", ["--input-type=module", "-e", imports], consumer);
  console.log(`\nimported ${specifiers.length} entries from Node ${process.version}`);

  writeFileSync(
    join(consumer, "index.ts"),
    specifiers
      .map(
        (specifier, index) =>
          `import * as m${index} from ${JSON.stringify(specifier)};\nvoid m${index};`,
      )
      .join("\n"),
  );
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          module: "nodenext",
          moduleResolution: "nodenext",
          target: "es2022",
          // a Node consumer: effect's own types use `Disposable` and web globals
          lib: ["esnext"],
          types: ["node"],
          strict: true,
          exactOptionalPropertyTypes: true,
          noEmit: true,
          skipLibCheck: false,
        },
        files: ["index.ts"],
      },
      null,
      2,
    ),
  );
  run(bin("tsc"), ["-p", "tsconfig.json"], consumer);
  console.log(`type-checked ${specifiers.length} entries (nodenext, skipLibCheck: false)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
