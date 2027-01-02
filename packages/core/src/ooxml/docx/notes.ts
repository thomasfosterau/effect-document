/**
 * Footnotes and endnotes. The text refers to each by number
 * (`w:footnoteReference`), and a part of its own holds them all, with
 * relationships of its own.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import type { Diagnostic } from "../../profile/index.ts";
import type { OpcReader, Relationship } from "../shared/opc.ts";
import { findChildren, getAttr, type XmlElement } from "../shared/xml.ts";

/** A kind of note: its relationship's type is `/footnotes`, its elements `w:footnote`. */
export type NoteKind = "footnote" | "endnote";

/** A note's element, and the targets of its part's relationships by id. */
export interface NoteSource {
  readonly el: XmlElement;
  readonly rels: ReadonlyMap<string, string>;
}

/** The kind of note each reference element refers to. */
export const NOTE_REFERENCES: ReadonlyMap<string, NoteKind> = new Map([
  ["footnoteReference", "footnote"],
  ["endnoteReference", "endnote"],
]);

/** The targets of relationships by id. */
export const targetsOf = (rels: ReadonlyArray<Relationship>): ReadonlyMap<string, string> =>
  new Map(rels.map((rel) => [rel.id, rel.target]));

/** The notes a document's text refers to. */
export class DocumentNotes {
  /** The kinds of the notes a reference had none for, in the plural. */
  readonly missing: Array<string> = [];
  /** The notes read, and how many of them were endnotes. */
  readonly read: Array<XmlElement> = [];
  endnotes = 0;
  /** The notes not read yet, by kind and id. */
  private readonly notes: Map<string, NoteSource>;

  constructor(pkg: OpcReader, docRels: ReadonlyArray<Relationship>) {
    this.notes = new Map(
      Array.dedupe([...NOTE_REFERENCES.values()]).flatMap((kind) =>
        Option.match(
          Array.findLast(
            docRels,
            (docRel) => !docRel.external && docRel.type.endsWith(`/${kind}s`),
          ),
          {
            onNone: () => [],
            onSome: ({ target }) => {
              const rels = targetsOf(pkg.rels(target));
              return Option.toArray(pkg.xml(target)).flatMap((root) =>
                findChildren(root, kind)
                  // the lines Word draws between the text and its notes are notes with a type
                  .filter((el) => (getAttr(el, "type") ?? "normal") === "normal")
                  .map((el) => [`${kind} ${getAttr(el, "id") ?? ""}`, { el, rels }] as const),
              );
            },
          },
        ),
      ),
    );
  }

  /** Every note of the document, referred to or not. */
  get all(): ReadonlyArray<XmlElement> {
    return globalThis.Array.from(this.notes.values(), (note) => note.el);
  }

  /**
   * The note a reference is to, which is read once: Word refers to each from
   * one place, and a file that repeats a long one could fill the memory.
   */
  take(kind: NoteKind, id: string): Option.Option<NoteSource> {
    const key = `${kind} ${id}`;
    const note = Option.fromUndefinedOr(this.notes.get(key));
    if (Option.isNone(note)) this.missing.push(`${kind}s`);
    else {
      this.notes.delete(key);
      this.read.push(note.value.el);
      if (kind === "endnote") this.endnotes += 1;
    }
    return note;
  }

  /** What to report of the notes read: the schema has one kind, which is written as footnotes. */
  get diagnostics(): ReadonlyArray<Diagnostic> {
    return this.endnotes === 0
      ? []
      : [
          {
            format: "docx",
            stage: "read",
            code: "docx.endnotes",
            severity: "converted",
            path: [],
            detail: `${this.endnotes} endnote(s) read as notes, which are written as footnotes`,
          },
        ];
  }
}

/** Whether an element is a note's own number, at the start of its text. */
export const isNoteMark = (el: XmlElement): boolean =>
  el.name === "footnoteRef" || el.name === "endnoteRef";
