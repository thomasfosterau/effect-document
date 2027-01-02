import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { assert, describe, expect } from "vite-plus/test";
import { document, para, str } from "@thomasfosterau/effect-document/Document";
import { collectDiagnostics, text } from "@thomasfosterau/effect-document/Io";
import type { PandocFeature } from "@thomasfosterau/effect-document/Pandoc";
import {
  pandocFormat,
  type PandocFormatOptions,
  runPandocFilter,
} from "@thomasfosterau/effect-document/PandocCli";
import { trustAs } from "@thomasfosterau/effect-document/Profile";

const JSON_X = `{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[{"t":"Para","c":[{"t":"Str","c":"x"}]}]}`;
const doc = trustAs<PandocFeature>(document([para([str("x")])]));

interface Answer {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
}

/** A `pandoc` that answers every run alike, and the arguments of each run. */
const fakePandoc = ({ stdout = "", stderr = "", exitCode = 0 }: Answer) => {
  const runs: Array<ReadonlyArray<unknown>> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    runs.push(Predicate.isTagged(command, "StandardCommand") ? command.args : []);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.die("not asked for"),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(stdout)),
        stderr: Stream.encodeText(Stream.make(stderr)),
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.die("not asked for"),
      }),
    );
  });
  return { runs, spawner };
};

const made = (answer: Answer, name: string, options?: PandocFormatOptions) => {
  const { runs, spawner } = fakePandoc(answer);
  return Effect.gen(function* () {
    const { reader, writer } = yield* pandocFormat(name, options).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    assert(Option.isSome(reader) && Option.isSome(writer), "expected a reader and a writer");

    return { runs, reader: reader.value, writer: writer.value };
  });
};

/** Run `script` in Node.js as a filter over {@link doc}. */
const filter = (script: string, over = doc) =>
  runPandocFilter(over, {
    program: process.execPath,
    args: Option.some(["-e", script]),
    target: Option.some("html"),
  });

describe("pandocFormat", () => {
  it.effect("runs pandoc in its sandbox unless told otherwise", () =>
    Effect.gen(function* () {
      const safe = yield* made({ stdout: JSON_X }, "rst+smart");
      expect(yield* safe.reader.read(text("x"))).toEqual(doc);
      yield* safe.writer.write(doc);
      expect(safe.runs).toEqual([
        ["--from=rst+smart", "--to=json", "--verbose", "--sandbox"],
        ["--from=json", "--to=rst+smart", "--output=-", "--standalone", "--verbose", "--sandbox"],
      ]);
      const open = yield* made({ stdout: JSON_X }, "rst", {
        sandbox: Option.some(false),
        standalone: Option.some(false),
        readArguments: Option.some(["--lua-filter=a.lua"]),
      });
      yield* open.reader.read(text("x"));
      yield* open.writer.write(doc);
      expect(open.runs).toEqual([
        ["--from=rst", "--to=json", "--verbose", "--lua-filter=a.lua"],
        ["--from=json", "--to=rst", "--output=-", "--verbose"],
      ]);
    }),
  );

  it.effect.each(["evil.lua", "../x", "rst --filter=x", "RST", ""])(
    "refuses %j as the name of a format, which could name a program",
    (name) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(made({}, name));
        expect(exit._tag).toBe("Failure");
      }),
  );

  it.effect("reports what pandoc leaves out, and not what it only says it did", () =>
    Effect.gen(function* () {
      const { reader } = yield* made(
        {
          stdout: JSON_X,
          stderr: [
            "[INFO] Skipped '\\foo' at line 1",
            "[WARNING] Could not fetch resource a.png:",
            "  replacing image with description",
            "[INFO] Loaded b.png from b.png",
            "[WARNING] Could not load translations for en-US",
            "  data file translations/en.yaml not found",
            "",
          ].join("\n"),
        },
        "latex",
      );
      const [, diagnostics] = yield* collectDiagnostics(reader.read(text("x")));
      expect(
        diagnostics.map(({ format, code, detail }) => [format, code, detail].join(" | ")),
      ).toEqual([
        "pandoc:latex | pandoc.skipped | Skipped '\\foo' at line 1",
        "pandoc:latex | pandoc.warning | Could not fetch resource a.png: replacing image with description",
      ]);
    }),
  );

  it.effect("gives pandoc's failure as the cause, with what it means where its code says", () =>
    Effect.gen(function* () {
      const failing = yield* made({ stderr: "Unknown input format nope\n", exitCode: 21 }, "nope");
      const read = yield* Effect.flip(failing.reader.read(text("x")));
      expect(read).toMatchObject({
        _tag: "DocumentParseError",
        format: "pandoc:nope",
        code: Option.some("Unsupported"),
        cause: { _tag: "PandocProcessError", exitCode: Option.some(21) },
      });
      expect(read.reason).toContain("Unknown input format nope");
      const write = yield* Effect.flip(failing.writer.write(doc));
      expect(write).toMatchObject({ _tag: "DocumentWriteError", format: "pandoc:nope" });
    }),
  );
});

layer(NodeServices.layer)("running programs", (it) => {
  it.effect("says so when the program is not there", () =>
    Effect.gen(function* () {
      const { reader } = yield* pandocFormat("rst", { program: Option.some("no-such-pandoc") });
      assert(Option.isSome(reader), "expected a reader");
      const error = yield* Effect.flip(reader.value.read(text("x")));
      expect(error.reason).toContain("could not run no-such-pandoc");
      expect(error.cause).toMatchObject({ _tag: "PandocProcessError", exitCode: Option.none() });
    }),
  );

  it.effect("gives the program the document and the target, and reads what it writes", () =>
    Effect.gen(function* () {
      const result = yield* filter(
        `const json = JSON.parse(require("fs").readFileSync(0, "utf8"));
         json.blocks[0].c.push({ t: "Str", c: process.argv.at(-1) });
         console.log(JSON.stringify(json));`,
      );
      expect(result.blocks).toEqual([para([str("x"), str("html")])]);
    }),
  );

  it.effect("fails with what the program says, or when it writes no document", () =>
    Effect.gen(function* () {
      const failed = yield* Effect.flip(filter(`console.error("no luck"); process.exit(3)`));
      expect(failed).toMatchObject({ _tag: "PandocProcessError", exitCode: Option.some(3) });
      expect(failed.message).toContain("no luck");
      const big = trustAs<PandocFeature>(document([para([str("x".repeat(5_000_000))])]));
      const unread = yield* Effect.flip(filter(`process.exit(4)`, big));
      expect(unread).toMatchObject({ exitCode: Option.some(4) });
      const empty = yield* Effect.result(filter(`console.log("hello")`));
      expect(Result.isFailure(empty) && empty.failure._tag).toBe("DocumentParseError");
    }),
  );
});
