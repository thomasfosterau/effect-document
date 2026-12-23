/**
 * Streaming CSV rows with Effect Streams - process large inputs without
 * materializing the whole table, and synthesize test data to stream.
 *
 * Run with: vpx examples/streaming.ts (after `vp run -r build`)
 */

import * as Option from "effect/Option";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { contentToText, text } from "@thomasfosterau/effect-document";
import {
  makeCsvReader,
  makeCsvWriter,
  synthesizeDocument,
} from "@thomasfosterau/effect-document/csv";

const program = Effect.fn("streaming")(function* () {
  // --- Synthesize a big CSV-profile document to play with -----------------
  const doc = yield* synthesizeDocument({
    columns: ["id", "name", "email"],
    quantity: 10_000,
    seed: Option.some(42),
  });

  const csvContent = yield* makeCsvWriter().write(doc);
  const csvText = contentToText(csvContent);
  yield* Console.log(`Synthesized CSV: ${csvText.length} characters\n`);

  // --- Stream rows without materializing the whole table ------------------
  // Not every Reader can stream, so `readStream` is an Option; the CSV reader's is always there.
  const { readStream } = makeCsvReader();
  const rows = yield* Effect.fromOption(readStream).pipe(
    Effect.map((read) => read(text(csvText))),
    Effect.orDie,
  );

  yield* Console.log("=== First 5 rows ===");
  yield* rows.pipe(
    Stream.take(5),
    Stream.runForEach((row) => Console.log(row.join(", "))),
  );

  yield* Console.log("\n=== Batched processing ===");
  const batchCount = yield* rows.pipe(
    Stream.grouped(1000),
    Stream.runFoldEffect(
      () => 0,
      (count: number, batch) =>
        Console.log(`Processed batch ${count + 1}: ${batch.length} rows`).pipe(
          Effect.as(count + 1),
        ),
    ),
  );
  yield* Console.log(`\nTotal batches: ${batchCount}`);
});

await Effect.runPromise(program());
