# Security

## Reporting a vulnerability

Report vulnerabilities privately through GitHub's [Report a vulnerability](https://github.com/thomasfosterau/effect-document/security/advisories/new) form, not a public issue. Include a description, reproduction steps and the affected version.

## Untrusted input

The readers parse files from anywhere and are written to fail, not hang or crash, on malformed input: every reader returns a `DocumentParseError` rather than throwing, the PDF object layer bounds recursion and repairs rather than trusts cross-reference data, and encrypted iWork files are refused. Encrypted PDF, DOCX, XLSX and PPTX files open only with their password; the ciphers for that (`src/crypto`) are for reading alone, and don't resist timing attacks. Zip containers are inflated under limits: the OOXML (`OpcLimits`) and iWork (`BundleLimits`) readers take a `limits` option (`maxEntries`, `maxEntrySize`, `maxTotalSize`; defaults 10,000 entries, 256 MiB per entry, 512 MiB in total) and check each entry's declared size before inflating it, failing with `code: "LimitExceeded"`. iWork's Snappy decompression is capped (64 MiB per block, 256 MiB per component). The PDF reader takes `limits` too (`PdfLimits`; defaults 256 MiB per decoded stream, 512 MiB decoded in total, eight filters per stream, and 10 million operators and characters for painting forms again and replacing marked text), and `openPdf` takes the same limits as its second argument. A file that makes a reader hang, exhaust memory or throw is a bug worth reporting.

## Supply chain

- Releases use npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC); there is no npm token. Provenance is attached once the repository is public.
- The release builds and packs in a job with no publishing rights. The job that can publish to npm installs no dependency, checks each tarball's SHA-256 and publishes with `vp pm publish -- --ignore-scripts`. Release jobs use no dependency cache and install with `--frozen-lockfile --ignore-scripts`; the consumer `check:pack`, which installs from the registry, runs only in CI. Publishing needs approval in the protected `release` environment.
- Workflows default to `permissions: {}` and pin actions to full commit SHAs.
- pnpm's `minimumReleaseAge` holds new versions for 24 hours; Dependabot waits a day.
- [Socket](https://socket.dev) scans dependencies (`socket.yml`), except the private `bench/` package.
