/**
 * What the reader has to know of a whole page before it reads any of it:
 * which elements have blocks in them, which ids are linked to, and where the
 * text of the footnotes is.
 */

import type { HtmlElement } from "@thomasfosterau/effect-xml/Html";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

/** Elements that are blocks, or only found in them. */
const BLOCKS = HashSet.fromIterable(
  (
    "address article aside blockquote body caption center dd details dialog dir div dl dt fieldset figcaption figure footer form frameset h1 h2 h3 h4 h5 h6 header hgroup " +
    "hr legend li listing main menu nav ol optgroup option p plaintext pre search section summary table tbody td tfoot th thead tr ul xmp"
  ).split(" "),
);

/** The value of an attribute, empty when there is none. */
export const attributeValue = (el: HtmlElement, name: string): string =>
  el.attributes.find((attribute) => attribute.name === name)?.value ?? "";

/** The words of an attribute that is a list of them. */
export const wordsIn = (el: HtmlElement, name: string): ReadonlyArray<string> =>
  attributeValue(el, name)
    .split(/[ \t\n\f\r]+/)
    .filter((word) => word !== "");

export const hasClass = (el: HtmlElement, name: string): boolean =>
  wordsIn(el, "class").includes(name);

/** Whether an element is one of HTML's own, and not of SVG or MathML. */
export const isHtml = (el: HtmlElement): boolean => el.namespace === "html";

/** What EPUB calls sections of notes, and a note. */
const EPUB_SECTIONS = HashSet.make("footnotes", "endnotes", "rearnotes");
const EPUB_NOTES = HashSet.make("footnote", "endnote", "rearnote");

/** Whether an element has the notes of a page in it, by its role or the class that converters give it. */
export const isNoteSection = (el: HtmlElement): boolean =>
  wordsIn(el, "role").includes("doc-endnotes") ||
  wordsIn(el, "epub:type").some((type) => HashSet.has(EPUB_SECTIONS, type)) ||
  hasClass(el, "footnotes") ||
  // a wiki's
  hasClass(el, "references");

/** Whether an element is one note, as in EPUB. */
const isNote = (el: HtmlElement): boolean =>
  wordsIn(el, "role").some((role) => role === "doc-footnote" || role === "doc-endnote") ||
  wordsIn(el, "epub:type").some((type) => HashSet.has(EPUB_NOTES, type));

/** The id in an address in the page, or nothing for any other. */
const fragmentOf = (url: string): string => {
  if (!url.startsWith("#")) return "";
  const id = url.slice(1);
  return Option.getOrElse(Option.liftThrowable(decodeURIComponent)(id), () => id);
};

/** Where a link goes, also one the writer has made no link. */
export const addressOf = (el: HtmlElement): string =>
  (attributeValue(el, "href") || attributeValue(el, "data-href")).trim();

interface Entry {
  readonly el: HtmlElement;
  /** Its parent's place in the list. */
  readonly parent: number;
  readonly isInNotes: boolean;
}

/** A note's element, and how many elements it is made of. */
export interface NoteText {
  readonly el: HtmlElement;
  size: number;
}

export class Page {
  private readonly withBlocks = new Set<HtmlElement>();
  /** The ids that are linked to. */
  readonly linked = new Set<string>();
  readonly notes = new Map<string, NoteText>();
  /** The ids of the places that notes are referred to from. */
  private readonly references = new Set<string>();

  constructor(root: HtmlElement) {
    const entries = Page.entriesOf(root);
    for (const entry of entries) this.look(entry);
    const sizes = new Map<HtmlElement, number>();
    // children come after their parents, so backwards each is done before the one it is in
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      if (entry === undefined) continue;
      const { el } = entry;
      const parent = entries[entry.parent]?.el;
      const size = (sizes.get(el) ?? 0) + 1;
      sizes.set(el, size);
      if (parent === undefined) continue;
      sizes.set(parent, (sizes.get(parent) ?? 0) + size);
      if (this.isBlock(el)) this.withBlocks.add(parent);
    }
    for (const note of this.notes.values()) note.size = sizes.get(note.el) ?? 1;
    for (const { el, parent } of entries) this.refer(el, entries[parent]?.el ?? el);
  }

  /** Every element in the order of the page. */
  private static entriesOf(root: HtmlElement): ReadonlyArray<Entry> {
    const entries: Array<Entry> = [];
    const stack: Array<Entry> = [{ el: root, parent: -1, isInNotes: false }];
    for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
      const { el } = entry;
      const isInNotes = entry.isInNotes || isNoteSection(el);
      const parent = entries.push({ ...entry, isInNotes }) - 1;
      for (let index = el.children.length - 1; index >= 0; index--) {
        const child = el.children[index];
        if (child !== undefined && Predicate.isTagged(child, "HtmlElement"))
          stack.push({ el: child, parent, isInNotes });
      }
    }
    return entries;
  }

  private look({ el, isInNotes }: Entry): void {
    const id = attributeValue(el, "id");
    if (id !== "" && !this.notes.has(id) && ((isInNotes && el.name === "li") || isNote(el)))
      this.notes.set(id, { el, size: 1 });
    if (el.name === "a" || attributeValue(el, "data-href") !== "")
      this.linked.add(fragmentOf(addressOf(el)));
  }

  /** Remember where a reference to a note is, which the note links back to. */
  private refer(el: HtmlElement, parent: HtmlElement): void {
    if (Option.isNone(this.noteAt(el))) return;
    this.references.add(attributeValue(el, "id"));
    if (parent.name === "sup") this.references.add(attributeValue(parent, "id"));
  }

  /** Whether an element is a block, or has one in it. */
  isBlock(el: HtmlElement): boolean {
    return (isHtml(el) && HashSet.has(BLOCKS, el.name)) || this.withBlocks.has(el);
  }

  /** The note that a link is a reference to. */
  noteAt(el: HtmlElement): Option.Option<NoteText> {
    if (el.name !== "a" && !wordsIn(el, "role").includes("doc-noteref")) return Option.none();
    return Option.fromUndefinedOr(this.notes.get(fragmentOf(addressOf(el))));
  }

  /** Whether a link goes from a note back to the text. */
  isBacklink(el: HtmlElement): boolean {
    if (el.name !== "a") return false;
    const target = fragmentOf(addressOf(el));
    return (
      wordsIn(el, "role").includes("doc-backlink") || (target !== "" && this.references.has(target))
    );
  }

  /** Whether an element is a note that is read where it is referred to. */
  isReferred(el: HtmlElement): boolean {
    const id = attributeValue(el, "id");
    return this.notes.get(id)?.el === el && this.linked.has(id);
  }
}
