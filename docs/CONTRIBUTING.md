# Contributing

## Workflow

The main branch is `trunk`. Branch off `trunk`, open a pull request into `trunk`, and squash-merge with a conventional prefix (`feat:`, `fix:`, `docs:`, `chore:`).

- **Open a draft PR early**, so others can see the work is taken.
- **Rebase, don't merge.** Rebase onto `origin/trunk`; never merge `trunk` into your branch.
- **File issues** for problems you spot outside your change rather than fixing them in passing or leaving a TODO. Keep issue bodies evergreen: edit them in place as findings and decisions change.
- **Dependabot** keeps dependencies current; update one by hand only when your work needs it or Dependabot can't (see [Dependencies](#dependencies)).

## Toolchain

[Vite+](https://viteplus.dev) (`vp`) manages Node and pnpm; use it rather than calling them directly (`vp exec <bin>`, not `npx`). `vp install` installs dependencies, the git hooks and the Effect-patched `tsc` / `oxlint` (`prepare`). The pre-commit hook ([.vite-hooks/pre-commit](../.vite-hooks/pre-commit)) runs `vp staged` (format with fixes, then lint) and `vp run fallow:audit`.

| Command | What it does |
| --- | --- |
| `vp check` | Format and lint, type-aware |
| `vp run check` | The type gate (`src`, tests, examples, bench) |
| `vp run -r test:unit` | Unit tests; `vp test run test/csv/csv.test.ts` runs one file from `packages/core` |
| `vp run test:integration` | Cross-format suite (`test/integration`) |
| `vp run test:coverage` | Both of those with coverage, failing below the thresholds in `vite.config.ts`; CI runs this |
| `vp run corpora:fetch` | Fetch the public corpora pinned in `corpora.json` into `.corpora/` (network) |
| `vp run test:corpus` | Every reader over every fetched corpus file |
| `vp run test:validate` | Writer output against the ECMA-376 schemas (needs the corpora and `xmllint`) |
| `vp run test:interop` | Writer output opened by LibreOffice, qpdf, pdftotext and pandoc; a missing tool skips unless `INTEROP=1` |
| `vp run -r build` | `vp pack` → `packages/core/dist/` |
| `vp run bundle:budgets` | Checks what each entry costs an app, and that it tree-shakes, against `bundle-budgets.json`; `-- --write` resets the budgets |
| `vp run check:dist` | The built entries reach only the dependencies they may |
| `vp run check:pack` | Pack, lint (publint, attw) and type-check the tarball as a consumer (network); CI only, never the release job |
| `vp run examples` | Run `examples/` against the build |
| `vp run bench` | Benchmarks against other libraries (`bench:<format>` for one) |
| `vp run bench:ab <format>…` | This package's benchmarks against another ref's build (`--base <ref>`, default `origin/trunk`), the two interleaved, as a table to paste into a PR |
| `vp run ci` | Everything CI runs, in the same order |

[Fallow](https://docs.fallow.tools) checks dead code, module boundaries, complexity and duplication; use it to polish your work (`vp run fallow`), as guidance rather than dogma. The pre-commit hook runs `vp run fallow:audit`, which first refreshes the coverage map (`vp run test:coverage`) and fails on coverage below the thresholds, or on findings the change introduces against `origin/trunk`; its zones enforce the format boundaries. Before deleting "unused" code, trace it: `vp exec fallow dead-code --trace <file>:<export>`.

## Coding guidelines

- **Effect.** Use Effect (v4) idioms throughout and prefer Effect's own modules (`Option`, `Array`, `Match`, `Schema`, …) to hand-rolled equivalents; convert existing code where practical. Exceptions: non-Effect APIs (adapt them at the edge) and hot paths where measurement shows plain code is needed (readers and writers run per cell, glyph or XML element; compare with `vp run bench:ab <format>`). Read `node_modules/effect` rather than guessing an API. Lint findings are fixed, not suppressed; a justified exception takes `oxlint-disable-next-line <rule> -- <reason>`.
- **Exports** follow Effect v4's layout: `index.ts` re-exports PascalCase module namespaces (`export * as Csv from "./Csv.ts"`), and each module is also importable through its own PascalCase subpath. The current flat root and lowercase subpaths predate this; new modules follow it.
- **Optional values** are `Option`. An optional member of an options object is `x?: Option.Option<T>`, read with `optionOf` / `settingOr` (`src/io/settings.ts`) and resolved once into a settings object with no optional members; a public return or field that may be absent is `Option.Option<T>`, never `T | null` or `T | undefined`. An optional field of a document node or a tagged error is `optionField(schema)` (`src/schema/attributes.ts`), except an error's `cause`: that is `Error`'s own property, which loggers read. An optional trailing argument of a short constructor (`link(content, url, title?)`) stays plain. Code that runs per cell, glyph or XML element may keep a plain nullable inside, where a benchmark shows the need. `effect/prefer-option-over-null` enforces this; the files that keep plain nullables are listed, with the reason, in `vite.config.ts`. A last parameter that may be left out is `x?: T`.
- **Relative imports** carry `.ts`.
- **Tree shaking.** An app that uses one export must not ship the rest: `vp pack` writes one file per module (`unbundle`), so `export * as X` stays a namespace a bundler can take apart, and `scripts/pure-calls.ts` marks every call a module makes while loading as pure. So a call made for its effect is a statement of its own, never the value of a `const`.
- **Comments.** A file-level comment only when it adds real context, in under 50 words. Doc comments where they help someone reading IntelliSense, adding to the signature rather than restating it. Inline comments only for what the code can't say. Don't reference issues, PRs or CI runs in comments.
- **Tests** follow the shared [testing policy](https://github.com/thomasfosterau/create/blob/trunk/docs/testing.md): they check logic (edge cases, regressions, differential checks of fast paths against the general path). Don't test what the type system or a lint can enforce. Tests import from `vite-plus/test` (never `vitest`), and Effect tests use `@effect/vitest` (`it.effect`, `layer`).
- **The package's boundaries and invariants** are in [packages/core/AGENTS.md](../packages/core/AGENTS.md).

## Before pushing

Run `vp run ci`, or the gates one at a time:

1. `vp check`
2. `vp run check`
3. `vp run -r test:unit` and `vp run test:integration`
4. `vp run corpora:fetch && vp run test:validate && vp run test:corpus` (network; `xmllint`)
5. `vp run -r build && vp run check:dist && vp run bundle:budgets && vp run examples`
6. `vp run check:pack` and `pnpm audit --audit-level high` (network)

Say in the PR body which gates couldn't run. CI ([ci.yml](../.github/workflows/ci.yml)) runs `vp run ci` on Node `lts`, and `vp run ci:node` (the unit, integration and corpus suites, the build and its checks) on `latest`; the `lts` leg also uploads the `coverage/` map that `test:coverage` writes as an artifact and runs `vp exec fallow audit --base origin/trunk` against it, the CI counterpart of the pre-commit fallow gate. The dev container builds only when its inputs change. Workflows pin each action to a full commit SHA with its version in a comment (`uses: actions/checkout@<sha> # v7.0.1`); Dependabot updates both. The `zizmor` job audits the workflows; `uvx zizmor --offline .github` is the same check locally.

## Changesets

Every change to the published package's behaviour or its emitted `.d.ts` (doc comments included, as a `patch`) needs a changeset: `vp exec changeset`. Docs, CI and tooling changes need none. Never version or publish by hand: the Release workflow opens the "chore: version packages" PR and publishes once the owner merges it, with `vp run release` (`check:dist`, then `vp pm publish -r` and `changeset git-tag`; there is no publish script). `vp run release:dry-run` shows what it would publish ([PUBLISHING.md](PUBLISHING.md)).

## Dependencies

Dependabot ([dependabot.yml](../.github/dependabot.yml)) opens `@thomasfosterau/*` updates daily and every other update weekly, on Wednesday morning Melbourne time: the named runtime sets (`effect` and the like) each in one PR, and every other development dependency in the single `toolchain` group. Security updates skip the schedule and open as soon as an advisory lands, one PR each. Vite+ selects Node.js from `.node-version` and pnpm from `packageManager`; pnpm's own switching is off (`runtimeOnFail` / `pmOnFail`), so one version of each is installed and used. `packageManager` also pins pnpm with the SHA-512 of its `pnpm` npm tarball, and Vite+ fails on a mismatch. From pnpm 12 the executable is in the `@pnpm/exe.*` platform package, which the pin does not cover: Vite+ checks that against the registry's `dist.integrity`. After changing the version, print the new pin with `vp pm view pnpm@<v> dist.integrity | cut -d- -f2 | base64 -d | od -An -v -tx1 | tr -d ' \n'` and write it as `pnpm@<v>+sha512.<hex>`.

Every external version is in the `pnpm-workspace.yaml` catalog; package.json files use `catalog:`, `catalog:peers` or `workspace:*`. After editing the catalog, run `vp install` and commit `pnpm-lock.yaml`.

Dependabot groups the sets that must move together, but can't make these moves: make them in a PR from a new branch started from its PR's head (never push to a `dependabot/*` branch, which stops it rebasing), and Dependabot closes its own PR once yours merges.

- **Toolchain** (`vite-plus`): run `vp dlx --package=vite-plus@<v> vp migrate --no-interactive` to re-pin `vite` and `vitest` (and `@vitest/coverage-istanbul` to the same version), then drop the `minimumReleaseAgeExclude` entries it adds. `typescript` / `@typescript/native` move only with an `@effect/tsgo` that supports them.
- **Peer range** (`catalogs.peers.effect`): raise it only when a dependency requires it; it's a breaking change.
- **Security overrides** are raised or dropped as their advisories move.
