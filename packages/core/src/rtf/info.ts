/**
 * The properties of an RTF document (`\info`, `\*\generator`), to and from
 * `Document.meta`, with the keys the other formats use. RTF's times have no
 * zone: they are read, and written, as UTC.
 */

import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import type { Diagnostic } from "../profile/index.ts";
import type { Meta } from "../schema/index.ts";

/** The groups of text in `\info`, in the order written, and the keys they are for. */
const TEXTS = [
  ["title", "title"],
  ["subject", "subject"],
  ["author", "author"],
  ["operator", "lastModifiedBy"],
  ["keywords", "keywords"],
  ["doccomm", "description"],
  ["category", "category"],
] as const;

/** The groups of a time. */
const TIMES = [
  ["creatim", "created"],
  ["revtim", "modified"],
] as const;

const TEXT_KEYS = HashMap.fromIterable<string, string>(TEXTS);
const TIME_KEYS = HashMap.fromIterable<string, string>(TIMES);

/** The parts of a time, from the longest to the shortest. */
const TIME_PARTS = ["yr", "mo", "dy", "hr", "min", "sec"] as const;
type TimePart = (typeof TIME_PARTS)[number];

const isTimePart = (word: string): word is TimePart => TIME_PARTS.some((part) => part === word);

const digits = (value: number, length = 2): string => String(value).padStart(length, "0");

/** A time as far as it is given: a year, a month, a day, or a day's time in UTC. None when it is no time. */
const timeText = (time: ReadonlyMap<TimePart, number>): Option.Option<string> => {
  const part = (name: TimePart): number => time.get(name) ?? 0;
  if (part("yr") < 1) return Option.none();
  const day = [digits(part("yr"), 4), digits(part("mo")), digits(part("dy"))];
  const given = part("mo") === 0 ? 1 : part("dy") === 0 ? 2 : 3;
  // Word leaves out an hour of 0
  const clock =
    given === 3 && (time.has("hr") || time.has("min"))
      ? `T${digits(part("hr"))}:${digits(part("min"))}${time.has("sec") ? `:${digits(part("sec"))}` : ""}Z`
      : "";
  const text = `${day.slice(0, given).join("-")}${clock}`;
  return Option.as(DateTime.make(text), text);
};

/** What the group a word is in is for: the whole of `\info`, text or a time for a key. */
export interface InfoGroup {
  readonly kind: "info" | "text" | "time";
  readonly key: string;
}

/** Collects the properties as their groups are read. */
export class InfoReader {
  private readonly texts = new Map<string, string>();
  private readonly times = new Map<string, Map<TimePart, number>>();
  private bytes: Array<number> = [];
  private bytesKey = "";

  private readonly decode: (bytes: Uint8Array) => string;

  constructor(decode: (bytes: Uint8Array) => string) {
    this.decode = decode;
  }

  /** A control word in `group`: the group it starts or goes on in. */
  word(group: InfoGroup, word: string, count?: number): InfoGroup {
    this.flush();
    if (group.kind === "time") {
      if (isTimePart(word) && count !== undefined) this.times.get(group.key)?.set(word, count);
      return group;
    }
    if (group.kind === "text") {
      if (word === "line" || word === "par") this.text(group, "\n");
      return group;
    }
    if (word === "version" && count !== undefined) this.texts.set("revision", String(count));
    const text = HashMap.get(TEXT_KEYS, word);
    if (Option.isSome(text)) return this.start(text.value);
    const time = HashMap.get(TIME_KEYS, word);
    if (Option.isNone(time)) return group;
    this.times.set(time.value, new Map());
    return { kind: "time", key: time.value };
  }

  /** Start the text for `key`, in place of what there is of it. */
  start(key: string): InfoGroup {
    this.texts.set(key, "");
    return { kind: "text", key };
  }

  text({ kind, key }: InfoGroup, text: string): void {
    this.flush();
    if (kind === "text") this.texts.set(key, `${this.texts.get(key) ?? ""}${text}`);
  }

  /** A character as a byte of the document's code page, which may be half of one. */
  byte({ kind, key }: InfoGroup, byte: number): void {
    if (kind !== "text") return;
    if (key !== this.bytesKey) this.flush();
    this.bytesKey = key;
    this.bytes.push(byte);
  }

  private flush(): void {
    if (Array.isReadonlyArrayEmpty(this.bytes)) return;
    const text = this.decode(Uint8Array.from(this.bytes));
    this.bytes = [];
    this.texts.set(this.bytesKey, `${this.texts.get(this.bytesKey) ?? ""}${text}`);
  }

  get meta(): Meta {
    this.flush();
    const texts = [...this.texts].map(([key, text]) => {
      const value = text.toWellFormed().replaceAll(/\r\n?/g, "\n").trim();
      return [key, key === "creator" ? value.replace(/\s*;$/, "") : value] as const;
    });
    const times = [...this.times].flatMap(([key, time]) =>
      Option.toArray(Option.map(timeText(time), (text) => [key, text] as const)),
    );
    return Record.fromEntries([...texts.filter(([, text]) => text !== ""), ...times]);
  }
}

// ============================================================================
// Writing
// ============================================================================

const stringOf = (meta: Meta, key: string): Option.Option<string> =>
  Option.filter(
    Option.filter(Option.fromUndefinedOr(meta[key]), Predicate.isString),
    (text) => text.trim() !== "",
  );

/** A year, a month, a day, or a day's time with its zone, as the formats write them. */
const WRITTEN_TIME = /^\d{4}(-\d\d(-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?)?)?$/;

/** The control words of a time: none if `text` is not one. */
const timeWords = (text: string): Option.Option<string> =>
  Option.map(
    Option.flatMap(Option.fromNullOr(WRITTEN_TIME.exec(text)), (match) =>
      Option.map(DateTime.make(text), (time) => [match, DateTime.toPartsUtc(time)] as const),
    ),
    ([[, month, day, clock, seconds], parts]) =>
      `\\yr${parts.year}` +
      (month === undefined ? "" : `\\mo${parts.month}`) +
      (day === undefined ? "" : `\\dy${parts.day}`) +
      (clock === undefined ? "" : `\\hr${parts.hour}\\min${parts.minute}`) +
      (seconds === undefined ? "" : `\\sec${parts.second}`),
  );

/** Text in `\info`, where a new line is the character: LibreOffice passes over `\line` there. */
const infoText = (text: string, escape: (text: string) => string): string =>
  text
    .split(/\r\n?|\n/)
    .map(escape)
    .join("\\'0a");

/** The `\*\generator` and `\info` groups for `meta`, as far as there is any of what they hold. */
export const renderInfo = (meta: Meta, escape: (text: string) => string, eol: string): string => {
  const generator = Option.match(stringOf(meta, "creator"), {
    onNone: () => "",
    onSome: (name) => `{\\*\\generator ${escape(name.replaceAll(";", ","))};}${eol}`,
  });
  const info = [
    ...TEXTS.flatMap(([word, key]) =>
      Option.toArray(
        Option.map(stringOf(meta, key), (text) => `{\\${word} ${infoText(text, escape)}}`),
      ),
    ),
    ...TIMES.flatMap(([word, key]) =>
      Option.toArray(
        Option.map(Option.flatMap(stringOf(meta, key), timeWords), (time) => `{\\${word}${time}}`),
      ),
    ),
    ...Option.toArray(
      Option.map(
        Option.filter(stringOf(meta, "revision"), (text) => /^\d{1,9}$/.test(text)),
        (text) => `\\version${Number(text)}`,
      ),
    ),
  ].join("");
  return `${generator}${info === "" ? "" : `{\\info${info}}${eol}`}`;
};

/** The times of `meta` that are not written, as they are none. */
export const infoDiagnostics = (meta: Meta): ReadonlyArray<Diagnostic> =>
  TIMES.flatMap(([, key]) =>
    Option.exists(stringOf(meta, key), (text) => Option.isNone(timeWords(text)))
      ? [
          {
            format: "rtf",
            stage: "write",
            code: "rtf.metadataSkipped",
            severity: "dropped-content",
            path: ["meta", key],
            detail: `meta.${key} is not a date (YYYY, YYYY-MM, YYYY-MM-DD or a date-time with a zone): not written`,
          } as const,
        ]
      : [],
  );
