import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect } from "vite-plus/test";
import { document, para, str } from "@thomasfosterau/effect-document/Document";
import { collectDiagnostics } from "@thomasfosterau/effect-document/Io";
import { trustAs } from "@thomasfosterau/effect-document/Profile";
import { makePdfReader, makePdfWriter, type PdfFeature } from "../../src/pdf/index.ts";
import { readPdfDate, writePdfDate } from "../../src/pdf/dates.ts";

const read = (text: string) => Option.getOrElse(readPdfDate(text), () => "none");
const write = (text: string) => Option.getOrElse(writePdfDate(text), () => "none");

const writeWith = (meta: Record<string, string>) =>
  makePdfWriter().write(trustAs<PdfFeature>(document([para([str("a")])], meta)));

describe("PDF metadata", () => {
  it("dates are read as precisely as they are given, and not at all when they are none", () => {
    expect(read("D:20240506070809+10'00'")).toBe("2024-05-06T07:08:09+10:00");
    expect(read("D:20240506070809-05'30")).toBe("2024-05-06T07:08:09-05:30");
    expect(read("D:20240506070809Z00'00'")).toBe("2024-05-06T07:08:09Z");
    // no mark, no offset
    expect(read("202405060708")).toBe("2024-05-06T07:08Z");
    expect(read("D:2024050607")).toBe("2024-05-06T07:00Z");
    expect(read("D:202405")).toBe("2024-05");
    expect(read("D:2024")).toBe("2024");
    for (const text of ["D:20241306", "D:20240506250000", "6 May 2024", "", "D:"])
      expect(read(text)).toBe("none");
  });

  it("dates are written with their own offset", () => {
    expect(write("2024-05-06T07:08+10:00")).toBe("D:20240506070800+10'00'");
    expect(write("2024-05-06T07:08:09.5Z")).toBe("D:20240506070809Z");
    expect(write("2024-05")).toBe("D:202405");
    expect(write("2024-05-06T07:08")).toBe("none");
  });

  it.effect("round-trips, and reports a date that is none", () =>
    Effect.gen(function* () {
      const meta = {
        title: "T",
        creator: "Word",
        lang: "en-AU",
        created: "2024-05-06",
        modified: "2024-05-06T07:08:09+10:00",
      };
      const back = yield* makePdfReader().read(yield* writeWith(meta));
      expect(back.meta).toEqual({ ...meta, producer: "effect-document" });

      const [, notes] = yield* collectDiagnostics(writeWith({ created: "yesterday" }));
      expect(notes.map(({ code, path }) => [code, path])).toEqual([
        ["pdf.metadataSkipped", ["meta", "created"]],
      ]);
    }),
  );
});
