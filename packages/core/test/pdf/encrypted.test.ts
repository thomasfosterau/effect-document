import * as NodeServices from "@effect/platform-node/NodeServices";
import { layer } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { expect } from "vite-plus/test";
import { blocksToText } from "@thomasfosterau/effect-document/Document";
import { bytes } from "@thomasfosterau/effect-document/Io";
import { latin1ToBytes, PdfFile, rewritePdf } from "../../src/pdf/cos/index.ts";
import { makePdfReader } from "../../src/pdf/index.ts";

/** A file `fixtures/encrypted.sh` makes: the same page, protected in different ways. */
const encrypted = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const url = new URL(`./fixtures/encrypted-${name}.pdf`, import.meta.url);
    return yield* fs.readFile(yield* path.fromFileUrl(url));
  });

const readWith = (data: Uint8Array, password: Option.Option<string>) =>
  makePdfReader({ password: Option.map(password, (text) => Redacted.make(text)) })
    .read(bytes(data))
    .pipe(Effect.map(({ blocks, meta }) => [blocksToText(blocks), meta.title]));

const CONTENT = ["Read in full", "Kept from view"];

layer(NodeServices.layer)("encrypted PDFs", (it) => {
  it.effect.each([
    ["r2", "user"],
    ["r3", "user"],
    ["r4", "user"],
    ["r5", "user"],
    ["r6", "pässwört"],
  ] as const)(
    "%s opens with the user's password and the owner's, and with no other",
    ([name, user]) =>
      Effect.gen(function* () {
        const data = yield* encrypted(name);
        expect(yield* readWith(data, Option.some(user))).toEqual(CONTENT);
        expect(yield* readWith(data, Option.some("owner"))).toEqual(CONTENT);

        const wrong = yield* Effect.flip(readWith(data, Option.some("hunter2")));
        expect(wrong.code).toEqual(Option.some("Encrypted"));
        expect(wrong.reason).toBe("the PDF is encrypted, and the password given does not open it");
        const none = yield* Effect.flip(readWith(data, Option.none()));
        expect(none.code).toEqual(Option.some("Encrypted"));
        expect(none.reason).toBe("the PDF is encrypted, and it needs a password");
      }),
  );

  it.effect("a file that is only not to be printed opens without a password", () =>
    Effect.gen(function* () {
      const data = yield* encrypted("r4-open");
      expect(yield* readWith(data, Option.none())).toEqual(CONTENT);
      // a copy would not be protected
      expect(() => rewritePdf(PdfFile.open(data))).toThrow("encrypted files are not supported");
    }),
  );

  // in the last, the objects are in an encrypted stream
  it.effect.each(["r3", "r6"])("%s opens when its cross-reference data is damaged", (name) =>
    Effect.gen(function* () {
      const data = yield* encrypted(name);
      const at = new TextDecoder("latin1").decode(data).lastIndexOf("startxref");
      data.set(latin1ToBytes("startxxxx"), at);
      expect(yield* readWith(data, Option.some("owner"))).toEqual(CONTENT);
    }),
  );

  it.effect("names a security handler it does not know", () =>
    Effect.gen(function* () {
      const data = yield* encrypted("r2");
      const text = new TextDecoder("latin1").decode(data);
      data.set(latin1ToBytes("/Filter /Standout"), text.indexOf("/Filter /Standard"));
      const { reason } = yield* Effect.flip(readWith(data, Option.some("user")));
      expect(reason).toContain("the Standout security handler, which is not supported");
    }),
  );
});
