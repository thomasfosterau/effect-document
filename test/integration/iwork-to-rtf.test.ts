import { layer } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { bytes, contentToText, convert } from "@thomasfosterau/effect-document/Io";
import * as Keynote from "@thomasfosterau/effect-document/Keynote";
import * as Rtf from "@thomasfosterau/effect-document/Rtf";

/** Reads one of the iWork package's binary fixtures. */
const fixture = Effect.fn("fixture")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* path.fromFileUrl(
    new URL(`../../packages/core/test/iwork/fixtures/${name}`, import.meta.url),
  );
  return yield* fs.readFile(file);
});

layer(NodeServices.layer)((it) => {
  describe("convert: Keynote -> RTF (iWork into a writable format)", () => {
    it.effect("flattens the deck's text into RTF", () =>
      Effect.gen(function* () {
        const { content } = yield* fixture("simple-oneslide.key").pipe(
          Effect.flatMap((data) =>
            convert({ from: Keynote.format, to: Rtf.format, input: bytes(data) }),
          ),
        );
        const rtf = contentToText(content);
        expect(rtf.startsWith("{\\rtf1")).toBe(true);
        expect(rtf).toContain("Example Presentation");
      }),
    );
  });
});
