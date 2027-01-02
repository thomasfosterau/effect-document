# Publishing

Releases use [Changesets](https://github.com/changesets/changesets) and npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) from [release.yml](../.github/workflows/release.yml).

## Flow

1. A change that affects the published package carries a changeset (`vp exec changeset`).
2. On `trunk`, the Release workflow opens or updates the "chore: version packages" PR (`pnpm run version`: `changeset version`, then `vp fmt` on the changelogs and a lockfile refresh). `.changeset/config.json` sets `"format": false` because Changesets would otherwise call Vite+'s IDE-only `oxfmt` shim, which fails outside an editor.
3. Merging that PR runs three jobs:
   - **Build** (`contents: read`, no `id-token`) installs with `--ignore-scripts` and no cache, runs `vp run check:dist` (which builds), and packs the tarballs and a `publish-plan.json` holding their SHA-256 with `changesets/action/pack`. It fails unless the commit is the merge of the "chore: version packages" PR.
   - **Publish** (the `release` environment, `id-token: write`) installs nothing and restores no cache. It downloads the tarballs into a fresh directory, checks each against its SHA-256, name and version ([verify-release-artifact.ts](../scripts/verify-release-artifact.ts)), and publishes those files with `vp pm publish --ignore-scripts`, skipping versions already on npm. pnpm does the OIDC exchange itself.
   - **Tag** (`contents: write`, no `id-token`) runs only after that succeeds: `changeset git-tag` tags each untagged version, and the action pushes the tags and creates the GitHub releases.

`vp run release:dry-run` builds, runs `check:dist` and lists what would be published, without publishing or tagging. The consumer pack check (`vp run check:pack`) runs in CI only, not in the release, because it installs registry packages. `vp run release` is for the first publish by hand.

## One-time setup

1. **Settings → Actions → General**: allow GitHub Actions to create pull requests.
2. **npm**: publish the first version by hand from a clean `trunk` as `thomasfosterau` (`vp install --frozen-lockfile`, `vp run release:dry-run`, then `vp run release`, then `git push origin --tags`; never from the package directory), then add a trusted publisher for `@thomasfosterau/effect-document` (GitHub Actions, `thomasfosterau/effect-document`, workflow `release.yml`, environment `release`) and remove any automation tokens.
3. **Environment `release`**: deployments from `trunk` only; no required reviewers (merging the version PR is the approval).
4. **`trunk`**: require pull requests and the CI checks `ci (node lts)` and `ci (node latest)`.
5. **Pinned actions**: pin every `uses:` to a full commit SHA with its version in a comment (`@<sha> # v7.0.1`).
