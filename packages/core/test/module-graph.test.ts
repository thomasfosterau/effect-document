/**
 * The import graph of each entry point, walked through `src/`: which of the
 * package's dependencies a consumer loads by importing that subpath. The core
 * entries reach none of `fflate`, `@thomasfosterau/effect-ext` (only
 * `/Encoding` does) and the optional `@thomasfosterau/effect-parse` and
 * `@thomasfosterau/effect-xml` peers, so a consumer who uses no format bundles
 * none of them and needs neither peer installed; `/Pdf*` needs no effect-parse,
 * and only the OOXML entries need effect-xml.
 * `scripts/check-dist-imports.mjs` checks the same of the built `dist/`.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Record from "effect/Record";
import { expect } from "vite-plus/test";
import { options } from "../vite.config.ts";

/** Block comments and `//` line comments, so a doc comment's example is not an import. */
const comment = /\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm;
const specifier =
  /(?:^|[\s;}])(?:import|export)\s[^"';]*?from\s*"([^"]+)"|import\s*\(\s*"([^"]+)"\s*\)|^\s*import\s*"([^"]+)"/gm;

/** The package a bare specifier names (`@scope/name/sub` → `@scope/name`). */
const packageOf = (spec: string): string =>
  Array.join(Array.take(spec.split("/"), spec.startsWith("@") ? 2 : 1), "/");

/** Every package reachable from `entry` (a path relative to the package root). */
const externals = Effect.fn("externals")(function* (entry: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.dirname(yield* path.fromFileUrl(new URL(".", import.meta.url)));
  const seen = new Set<string>();
  const found = new Set<string>();
  const visit = (file: string): Effect.Effect<void, PlatformError.PlatformError> =>
    seen.has(file)
      ? Effect.void
      : Effect.gen(function* () {
          seen.add(file);
          const text = (yield* fs.readFileString(file)).replace(comment, "");
          const specs = Array.flatMap([...text.matchAll(specifier)], (match) =>
            Option.toArray(Option.fromNullishOr(match[1] ?? match[2] ?? match[3])),
          );
          const relative = Array.filter(specs, (spec) => spec.startsWith("."));
          for (const spec of Array.filter(specs, (state) => !state.startsWith("."))) {
            found.add(packageOf(spec));
          }
          yield* Effect.forEach(relative, (spec) => visit(path.resolve(path.dirname(file), spec)), {
            concurrency: 1,
            discard: true,
          });
        });
  yield* visit(path.resolve(root, entry));

  return Array.sort(
    Array.filter([...found], (name) => name !== "effect"),
    Order.String,
  );
});

/** The external packages each entry reaches, by entry key, built once for the suite. */
class ModuleGraph extends Context.Service<
  ModuleGraph,
  ReadonlyMap<string, ReadonlyArray<string>>
>()("test/ModuleGraph") {
  static readonly layer = Layer.effect(
    ModuleGraph,
    Effect.map(
      Effect.forEach(
        Record.toEntries(options.entries),
        ([key, file]) => Effect.map(externals(file), (reached) => [key, reached] as const),
        { concurrency: 1 },
      ),
      (entries) => new Map(entries),
    ),
  ).pipe(Layer.provide(NodeServices.layer));
}

const coreEntries = ["index", "Document", "Profile", "Profiles", "Io"];

layer(ModuleGraph.layer)("module graph", (it) => {
  it.effect("covers every entry point", () =>
    Effect.gen(function* () {
      const graph = yield* ModuleGraph;
      expect([...graph.keys()]).toEqual(Object.keys(options.entries));
    }),
  );

  it.effect.each(coreEntries)(
    "%s reaches no dependency (fflate, effect-parse, effect-ext)",
    (key) =>
      Effect.gen(function* () {
        const graph = yield* ModuleGraph;
        expect(graph.get(key)).toEqual([]);
      }),
  );

  it.effect.each(["Pdf", "PdfCos"])("%s reaches no effect-parse", (key) =>
    Effect.gen(function* () {
      const graph = yield* ModuleGraph;
      expect(graph.get(key)).not.toContain("@thomasfosterau/effect-parse");
    }),
  );

  it.effect("reaches only the dependencies each subpath needs", () =>
    Effect.gen(function* () {
      const graph = yield* ModuleGraph;
      const parse = "@thomasfosterau/effect-parse";
      const xml = "@thomasfosterau/effect-xml";
      expect(Object.fromEntries(graph)).toEqual({
        index: [],
        Document: [],
        Profile: [],
        Profiles: [],
        Io: [],
        Csv: [parse],
        Rtf: [parse],
        Pandoc: [],
        PandocCli: [],
        Encoding: ["@thomasfosterau/effect-ext"],
        Markdown: [parse],
        Html: [xml],
        Jupyter: [parse],
        Epub: [xml, "fflate"],
        ooxml: [parse, xml, "fflate"],
        Xlsx: [parse, xml, "fflate"],
        Docx: [parse, xml, "fflate"],
        Pptx: [parse, xml, "fflate"],
        Pdf: ["fflate"],
        PdfCos: ["fflate"],
        iwork: [parse, "fflate"],
        Pages: [parse, "fflate"],
        Numbers: [parse, "fflate"],
        Keynote: [parse, "fflate"],
        IworkCodec: [parse, "fflate"],
      });
    }),
  );
});
