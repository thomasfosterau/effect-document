/**
 * The Markdown parser against markdown-it, micromark and mdast's parser, on
 * this package's guide (long paragraphs, code and tables) and every example of
 * the CommonMark spec (short, dense and odd).
 *
 * They don't do the same work. `Markdown.parse` and `mdast-util-from-markdown`,
 * which runs micromark, build a tree in which every node has its source range.
 * markdown-it builds tokens that have only the lines of blocks. micromark
 * alone writes HTML.
 *
 * Run with `vp run bench:markdown` (builds first).
 */
import { readFile } from "node:fs/promises";
import * as Markdown from "@thomasfosterau/effect-document/Markdown";
import * as Option from "effect/Option";
import MarkdownIt from "markdown-it";
import { fromMarkdown } from "mdast-util-from-markdown";
import { micromark } from "micromark";
import examples from "../packages/core/test/markdown/fixtures/commonmark-0.31.2.json" with { type: "json" };
import { type Group, runGroups } from "./harness.ts";

const guide = await readFile(new URL("../packages/core/docs/guide.md", import.meta.url), "utf8");
const commonmark = new MarkdownIt("commonmark");
const withTables = new MarkdownIt({ html: true, linkify: false });
const gfm = { extensions: Option.some(Markdown.gfm) };

const group = (name: string, source: string): Group => ({
  name: `parse: ${name}`,
  bytes: new TextEncoder().encode(source).length,
  cases: [
    { name: "effect-document", run: () => Markdown.parse(source) },
    { name: "effect-document, GFM", run: () => Markdown.parse(source, gfm) },
    { name: "markdown-it, CommonMark", run: () => commonmark.parse(source, {}) },
    { name: "markdown-it, tables and strikethrough", run: () => withTables.parse(source, {}) },
    { name: "mdast-util-from-markdown", run: () => fromMarkdown(source) },
    {
      name: "micromark, to HTML",
      run: () => micromark(source, { allowDangerousHtml: true }),
    },
  ],
});

await runGroups("Markdown", [
  group("guide.md", guide),
  group("CommonMark examples", examples.map(({ markdown }) => markdown).join("\n\n")),
]);
