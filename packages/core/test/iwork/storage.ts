/** Encoders for text storages and their styles, for the Numbers and Pages tests. */

import { ENUMS, FIELDS, TYPE_IDS } from "../../src/iwork/schema.generated.ts";
import { lenField, record, varintField } from "./encode.ts";
import { reference, utf8 } from "./table.ts";

const STORAGE = FIELDS["TSWP.StorageArchive"];
const PROPERTIES = FIELDS["TSWP.CharacterStylePropertiesArchive"];

/** An archived object of the message named `type`. */
export const object = (id: number, type: keyof typeof TYPE_IDS, payload: ReadonlyArray<number>) =>
  record(id, [{ type: TYPE_IDS[type][0], payload }]);

/** A table's `[index, object]` entries; an entry without an object has none. */
export type ObjectEntries = ReadonlyArray<readonly [index: number, id?: number]>;
type NumberEntries = ReadonlyArray<readonly [index: number, first: number]>;

interface StorageSpec {
  readonly paragraphs?: ObjectEntries;
  readonly lists?: ObjectEntries;
  readonly levels?: NumberEntries;
  readonly starts?: NumberEntries;
  readonly characters?: ObjectEntries;
  readonly fields?: ObjectEntries;
  readonly attachments?: ObjectEntries;
  readonly footnotes?: ObjectEntries;
}

const objectTable = (field: number, entries: ObjectEntries = []) =>
  lenField(
    field,
    entries.flatMap(([index, id]) =>
      lenField(1, [...varintField(1, index), ...(id === undefined ? [] : reference(2, id))]),
    ),
  );
const numberTable = (field: number, entries?: NumberEntries) =>
  entries === undefined
    ? []
    : lenField(
        field,
        entries.flatMap(([index, first]) =>
          lenField(1, [...varintField(1, index), ...varintField(2, first), ...varintField(3, 0)]),
        ),
      );

export const storage = (id: number, text: string, spec: StorageSpec = {}) =>
  object(id, "TSWP.StorageArchive", [
    ...varintField(STORAGE.kind, ENUMS["TSWP.StorageArchive.KindType"].BODY),
    ...lenField(STORAGE.text, utf8(text)),
    ...objectTable(STORAGE.table_para_style, spec.paragraphs),
    ...numberTable(STORAGE.table_para_data, spec.levels),
    ...objectTable(STORAGE.table_list_style, spec.lists),
    ...objectTable(STORAGE.table_char_style, spec.characters),
    ...objectTable(STORAGE.table_attachment, spec.attachments),
    ...objectTable(STORAGE.table_smartfield, spec.fields),
    ...numberTable(STORAGE.table_para_starts, spec.starts),
    ...objectTable(STORAGE.table_footnote, spec.footnotes),
  ]);

export interface StyleSpec {
  readonly identifier?: string;
  readonly name?: string;
  readonly parent?: number;
  readonly properties?: Partial<Record<keyof typeof PROPERTIES, number>>;
}

const base = ({ identifier, name, parent }: StyleSpec) =>
  lenField(1, [
    ...(name === undefined ? [] : lenField(FIELDS["TSS.StyleArchive"].name, utf8(name))),
    ...(identifier === undefined
      ? []
      : lenField(FIELDS["TSS.StyleArchive"].style_identifier, utf8(identifier))),
    ...(parent === undefined ? [] : reference(FIELDS["TSS.StyleArchive"].parent, parent)),
  ]);

const textStyle =
  (type: "TSWP.ParagraphStyleArchive" | "TSWP.CharacterStyleArchive") =>
  (id: number, spec: StyleSpec) =>
    object(id, type, [
      ...base(spec),
      ...lenField(
        FIELDS[type].char_properties,
        Object.entries(PROPERTIES).flatMap(([name, field]) => {
          const value = Object.entries(spec.properties ?? {}).find(([key]) => key === name)?.[1];
          return value === undefined ? [] : varintField(field, value);
        }),
      ),
    ]);
export const paragraphStyle = textStyle("TSWP.ParagraphStyleArchive");
export const characterStyle = textStyle("TSWP.CharacterStyleArchive");

export const listStyle = (
  id: number,
  labels: ReadonlyArray<number>,
  numbers: ReadonlyArray<number> = [],
  parent?: number,
) =>
  object(id, "TSWP.ListStyleArchive", [
    ...base(parent === undefined ? {} : { parent }),
    ...labels.flatMap((label) => varintField(FIELDS["TSWP.ListStyleArchive"].label_types, label)),
    ...numbers.flatMap((count) => varintField(FIELDS["TSWP.ListStyleArchive"].number_types, count)),
  ]);

export const hyperlink = (id: number, url: string) =>
  object(id, "TSWP.HyperlinkFieldArchive", lenField(2, utf8(url)));
