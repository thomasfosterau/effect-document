/** A line of text as it is read: spaces join as they do in a browser. */

import * as Array from "effect/Array";
import * as Predicate from "effect/Predicate";
import { type Inline, LineBreak, SoftBreak, str } from "../schema/index.ts";

/** Inlines being read: text is strings until they are done. */
export class Line {
  private readonly pieces: Array<Inline | string> = [];
  /** A space that is one if anything follows it on the line, or the end of a line of the source. */
  private pending: "" | " " | "\n" = "";
  /** Whether a space here would start the line. */
  private isAtStart: boolean;

  /** A line, or the content of an element in the line `outer`. */
  constructor(outer?: Line) {
    this.isAtStart = outer === undefined || outer.isAtStart || outer.pending !== "";
  }

  private settle(): void {
    if (this.pending !== "") this.pieces.push(this.pending === " " ? " " : new SoftBreak());
    this.pending = "";
  }

  private space(pending: "" | " " | "\n"): void {
    if (!this.isAtStart && this.pending === "") this.pending = pending;
  }

  private put(piece: Inline | string): void {
    this.settle();
    this.pieces.push(piece);
    this.isAtStart = false;
  }

  /** Text, each run of spaces as one, or as a soft break where a line of the source ends in it. */
  text(data: string): void {
    for (const part of data.split(/([ \t\n\f\r]+)/))
      if (/^[ \t\n\f\r]/.test(part)) this.space(part.includes("\n") ? "\n" : " ");
      else if (part !== "") this.put(part);
  }

  /** Text whose spaces are all kept, and whose lines end where they do. */
  exact(data: string): void {
    data.split(/\r\n?|\n/).forEach((text, index) => {
      if (index > 0) this.put(new LineBreak());
      if (text !== "") this.put(text);
    });
  }

  push(inline: Inline): void {
    if (!Predicate.isTagged(inline, "LineBreak")) {
      this.put(inline);
      return;
    }
    this.pending = "";
    this.pieces.push(inline);
    this.isAtStart = true;
  }

  /** The content of an element here, as `wrap` makes nodes of it. A space at its end is after it. */
  nest(inner: Line, wrap: (content: ReadonlyArray<Inline>) => ReadonlyArray<Inline>): void {
    // a space alone is the element's own if it is one here
    if (Array.isReadonlyArrayEmpty(inner.pieces) && !this.isAtStart && this.pending === "") {
      inner.settle();
      inner.isAtStart = true;
    }
    const inlines = wrap(inner.take());
    if (Array.isReadonlyArrayNonEmpty(inlines)) {
      this.settle();
      for (const inline of inlines)
        this.pieces.push(Predicate.isTagged(inline, "Str") ? inline.text : inline);
      this.isAtStart = inner.isAtStart;
    }
    this.space(inner.pending);
  }

  /** The content so far, which is then empty. */
  take(): ReadonlyArray<Inline> {
    const out: Array<Inline> = [];
    let text = "";
    const flush = (): void => {
      if (text !== "") out.push(str(text));
      text = "";
    };
    for (const piece of this.pieces) {
      if (Predicate.isString(piece)) text += piece;
      else {
        flush();
        out.push(piece);
      }
    }
    flush();
    this.pieces.length = 0;
    return out;
  }
}
