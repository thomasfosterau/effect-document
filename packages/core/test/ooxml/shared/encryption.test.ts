import { it } from "@effect/vitest";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import { assert, describe, expect } from "vite-plus/test";
import {
  blocksToText,
  cell,
  document,
  para,
  slide,
  slideShow,
  str,
  textBox,
  worksheet,
} from "@thomasfosterau/effect-document/Document";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { bytes, type Content } from "@thomasfosterau/effect-document/Io";
import { makeDocxReader, makeDocxWriter } from "../../../src/ooxml/docx/index.ts";
import { makePptxReader, makePptxWriter } from "../../../src/ooxml/pptx/index.ts";
import { makeXlsxReader, makeXlsxWriter } from "../../../src/ooxml/xlsx/index.ts";
import { type Agile, agile, compoundFile, standard } from "./protect.ts";

const PASSWORD = "pässwört";
const TEXT = "Kept from view";
/** Few digests, for the tests' sake. */
const USUAL: Agile = { digest: ["sha512", "SHA512"], keyBits: 256, spin: 20 };

const bytesOf = (content: Content): Uint8Array => {
  assert(Predicate.isTagged(content, "Bytes"));
  return content.bytes;
};
/** A package over several of the parts it is encrypted in. */
const docx = Effect.map(
  makeDocxWriter().write(
    trustAs(
      document([
        para([str(TEXT)]),
        ...Array.makeBy(900, (index) => para([str(`${index * index * 7919}`)])),
      ]),
    ),
  ),
  bytesOf,
);
const options = (password?: string) => ({
  password: Option.map(Option.fromUndefinedOr(password), (text) => Redacted.make(text)),
});
const readDocx = (data: Uint8Array, password?: string) =>
  makeDocxReader(options(password)).read(bytes(data));

describe("password-protected packages", () => {
  it.effect.each([
    ["sha512", "SHA512", 256],
    ["sha384", "SHA384", 192],
    ["sha256", "SHA256", 128],
    // a digest shorter than the key
    ["sha1", "SHA1", 256],
  ] as const)("agile encryption with %s opens with its password alone", ([name, office, keyBits]) =>
    Effect.gen(function* () {
      const data = yield* docx;
      expect(data.length).toBeGreaterThan(2 * 4096);
      const file = compoundFile(
        agile(data, PASSWORD, { digest: [name, office], keyBits, spin: 20 }),
      );
      const doc = yield* readDocx(file, PASSWORD);
      expect(doc.blocks).toEqual((yield* readDocx(data)).blocks);

      const wrong = yield* Effect.flip(readDocx(file, "hunter2"));
      expect(wrong.code).toEqual(Option.some("Encrypted"));
      expect(wrong.reason).toContain("the password given does not open it");
      const none = yield* Effect.flip(readDocx(file));
      expect(none.code).toEqual(Option.some("Encrypted"));
      expect(none.reason).toContain("it needs a password");
    }),
  );

  it.effect.each([128, 192, 256] as const)(
    "standard encryption with a key of %i bits opens with its password",
    (keyBits) =>
      Effect.gen(function* () {
        const file = compoundFile(standard(yield* docx, PASSWORD, keyBits));
        expect(blocksToText((yield* readDocx(file, PASSWORD)).blocks)).toContain(TEXT);
      }),
  );

  it.effect("every reader takes a password, and a small package", () =>
    Effect.gen(function* () {
      const sheet = yield* makeXlsxWriter().write(
        trustAs(document([worksheet("S", [[cell.text(TEXT)]])])),
      );
      const deck = yield* makePptxWriter().write(
        trustAs(document([slideShow([slide([textBox([para([str(TEXT)])])])])])),
      );
      const protect = (content: Content) =>
        bytes(compoundFile(agile(bytesOf(content), PASSWORD, USUAL)));
      const workbook = yield* makeXlsxReader(options(PASSWORD)).read(protect(sheet));
      expect(blocksToText(workbook.blocks)).toContain(TEXT);
      const slides = yield* makePptxReader(options(PASSWORD)).read(protect(deck));
      expect(blocksToText(slides.blocks)).toContain(TEXT);
    }),
  );

  it.effect("a file only protected from changes opens without a password, or with any", () =>
    Effect.gen(function* () {
      const file = compoundFile(agile(yield* docx, "VelvetSweatshop", USUAL));
      expect(blocksToText((yield* readDocx(file)).blocks)).toContain(TEXT);
      expect(blocksToText((yield* readDocx(file, "other")).blocks)).toContain(TEXT);
    }),
  );

  it.effect("says what it can't open", () =>
    Effect.gen(function* () {
      const data = yield* docx;
      const streams = agile(data, PASSWORD, USUAL);
      const info = new TextDecoder("latin1").decode(streams.EncryptionInfo);
      const refusal = (changed: string) =>
        Effect.map(
          Effect.flip(
            readDocx(
              compoundFile({
                ...streams,
                EncryptionInfo: Uint8Array.from(changed, (char) => char.charCodeAt(0)),
              }),
              PASSWORD,
            ),
          ),
          ({ code, reason }) => [Option.getOrNull(code), reason],
        );
      expect(yield* refusal(info.replaceAll("SHA512", "WHIRLPOOL"))).toEqual([
        "Encrypted",
        expect.stringContaining("the digest WHIRLPOOL, which is not supported"),
      ]);
      expect(yield* refusal(info.replace('spinCount="20"', 'spinCount="4000000000"'))).toEqual([
        "LimitExceeded",
        expect.stringContaining("over the limit"),
      ]);
      expect(yield* refusal(info.slice(0, 300))).toEqual([
        "Encrypted",
        expect.stringContaining("how is not readable"),
      ]);
      expect(yield* refusal(info.slice(0, 5))).toEqual([
        "Encrypted",
        expect.stringContaining("how is not readable"),
      ]);

      const legacy = yield* Effect.flip(
        readDocx(compoundFile({ WordDocument: new Uint8Array(5000) })),
      );
      expect(legacy.code).toEqual(Option.some("Unsupported"));
    }),
  );

  it.effect("ends with a typed error whatever part of the container is damaged", () =>
    Effect.gen(function* () {
      const whole = compoundFile(agile(yield* docx, PASSWORD, USUAL));
      // the header, and the table of sectors at the end, where a chain may be made to loop
      const places = [
        ...Array.makeBy(128, (index) => index * 4),
        ...Array.makeBy(128, (index) => whole.length - 512 + index * 4),
      ];
      const unnamed = yield* Effect.filter(
        places.slice(2),
        (at) => {
          const file = whole.slice();
          file.set([1, 0, 0, 0], at);
          return Effect.match(readDocx(file, PASSWORD), {
            onFailure: ({ code }) => Option.isNone(code),
            onSuccess: () => false,
          });
        },
        { concurrency: 1 },
      );
      expect(unnamed).toEqual([]);
      const cut = yield* Effect.flip(readDocx(whole.subarray(0, 600), PASSWORD));
      expect(cut.code).toEqual(Option.some("Encrypted"));
    }),
  );
});
