/**
 * Cell comments: a worksheet's legacy notes (`xl/commentsN.xml`, shown
 * with a VML drawing) and, when present, Excel's threaded comments
 * (`xl/threadedComments/threadedCommentN.xml`, with the workbook's
 * `xl/persons/person.xml` naming their authors), read as the sheet's
 * `CellComment`s; and a sheet's comments written back, as legacy notes or,
 * for a thread, as Excel writes one.
 *
 * A cell with a threaded comment takes the thread (its root, then its replies
 * by time, `done` as resolved): the legacy note Excel keeps beside it ("[Threaded
 * comment] Your version of Excel allows you to read this threaded comment…")
 * is only a placeholder for older programs, and is not read as a second
 * comment. A comment's body is one paragraph per line of its text.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import {
  type Block,
  CellComment,
  Comment,
  type Inline,
  inlinesToText,
  Para,
  softBreak,
  str,
  blocksToText,
} from "../../schema/index.ts";
import { type Diagnostic, isThreadComment } from "../../profile/index.ts";
import type { OpcReader, Relationship } from "../shared/index.ts";
import { parseA1, toA1 } from "./a1.ts";
import { decodeXstring } from "./cellText.ts";
import { escapeXstring } from "./cellTypes.ts";
import { MAX_COLUMNS } from "./layout.ts";
import { inlinesOfText, linesOfRichText, richTextRunsXml } from "./richText.ts";
import { escapeAttr, findChild, findChildren, getAttr, type XmlElement } from "../shared/xml.ts";

/** The relationship type of a sheet's legacy comments part. */
export const REL_COMMENTS =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
/** The relationship type of a sheet's VML drawing, the shapes Excel shows its legacy notes with. */
export const REL_VML_DRAWING =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing";
/** The relationship type of a sheet's threaded comments part. */
export const REL_THREADED_COMMENTS =
  "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment";
/** The relationship type of the workbook's list of the people who comment. */
export const REL_PERSONS = "http://schemas.microsoft.com/office/2017/10/relationships/person";

/** The content type of a legacy comments part. */
export const CT_COMMENTS =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml";
/** The content type of a threaded comments part. */
export const CT_THREADED_COMMENTS = "application/vnd.ms-excel.threadedcomments+xml";
/** The content type of the workbook's list of the people who comment. */
export const CT_PERSONS = "application/vnd.ms-excel.person+xml";

/** The content type of a VML drawing part (declared for the `vml` extension). */
export const CT_VML_DRAWING = "application/vnd.openxmlformats-officedocument.vmlDrawing";

/** The most rows a worksheet has. */
const MAX_ROWS = 1_048_576;

// ============================================================================
// Reading
// ============================================================================

/** A comment found in a part, with the cell reference its part gave it. */
interface Found {
  readonly ref: string;
  readonly comment: Comment;
}

/** A comment of a part, its lines as the paragraphs of its body. */
const commentOf = (fields: {
  readonly author: Option.Option<string>;
  readonly date: Option.Option<Date>;
  readonly resolved: Option.Option<boolean>;
  readonly lines: ReadonlyArray<ReadonlyArray<Inline>>;
  readonly replies: ReadonlyArray<Comment>;
}): Comment =>
  new Comment({
    author: fields.author,
    date: fields.date,
    resolved: fields.resolved,
    content: bodyOf(fields.lines),
    replies: fields.replies,
  });

/**
 * A body from its lines: a paragraph each, and none for a text that is a
 * single empty line (an empty comment).
 */
const bodyOf = (lines: ReadonlyArray<ReadonlyArray<Inline>>): ReadonlyArray<Block> =>
  lines.length === 1 && Array.isReadonlyArrayEmpty(lines[0] ?? [])
    ? []
    : lines.map((content) => new Para({ content }));

/** The legacy comments of a `<comments>` part: each with its author, in file order. */
const legacyComments = (root: XmlElement): ReadonlyArray<Found> => {
  const authors = findChildren(findChild(root, "authors") ?? root, "author").map((child) =>
    decodeXstring(child.text),
  );
  const list = findChild(root, "commentList");
  return (list === undefined ? [] : findChildren(list, "comment")).map((el) => {
    const author = Option.filter(
      Option.fromUndefinedOr(authors[Number(getAttr(el, "authorId"))]),
      (name) => name !== "",
    );
    const text = findChild(el, "text");
    return {
      ref: getAttr(el, "ref") ?? "",
      comment: commentOf({
        author,
        date: Option.none(),
        resolved: Option.none(),
        lines: text === undefined ? [[]] : linesOfRichText(text),
        replies: [],
      }),
    };
  });
};

/** A `<threadedComment>`, as its part gives it. */
interface Threaded {
  readonly id: string;
  readonly parentId: Option.Option<string>;
  readonly ref: string;
  readonly time: string;
  readonly done: Option.Option<boolean>;
  readonly person: Option.Option<string>;
  readonly text: string;
}

const threadedOf = (el: XmlElement): Threaded => ({
  id: getAttr(el, "id") ?? "",
  parentId: Option.filter(Option.fromUndefinedOr(getAttr(el, "parentId")), (id) => id !== ""),
  ref: getAttr(el, "ref") ?? "",
  time: getAttr(el, "dT") ?? "",
  done: Option.map(Option.fromUndefinedOr(getAttr(el, "done")), (digits) =>
    ["1", "true"].includes(digits),
  ),
  person: Option.fromUndefinedOr(getAttr(el, "personId")),
  text: decodeXstring(findChild(el, "text")?.text ?? ""),
});

/** A zone Excel's `dT` leaves off (`2021-05-16T11:23:14.07`) is UTC; an unreadable time is none. */
const timeOf = (dT: string): Option.Option<Date> =>
  Option.map(DateTime.make(/(?:Z|[+-]\d\d:\d\d)$/i.test(dT) ? dT : `${dT}Z`), DateTime.toDateUtc);

/** A line-per-paragraph body from plain text (a threaded comment's). */
const plainLines = (text: string): ReadonlyArray<ReadonlyArray<Inline>> =>
  text.split(/\r\n|\r|\n/).map(inlinesOfText);

/** A threaded comment as a comment with the given replies. */
const threadedComment = (
  threaded: Threaded,
  replies: ReadonlyArray<Comment>,
  persons: Readonly<Record<string, string>>,
): Comment =>
  commentOf({
    author: Option.filter(
      Option.flatMap(threaded.person, (id) => Record.get(persons, id)),
      (name) => name !== "",
    ),
    date: timeOf(threaded.time),
    resolved: threaded.done,
    lines: plainLines(threaded.text),
    replies,
  });

/**
 * The threads of a `<ThreadedComments>` part, in order of first appearance of
 * their cell: a cell's root is its comment without a `parentId`, and every
 * other comment of the cell is a reply to it, in time order (Excel keeps a
 * thread flat). A cell with only replies takes its earliest as the root.
 */
const threadedComments = (
  root: XmlElement,
  persons: Readonly<Record<string, string>>,
): ReadonlyArray<Found> => {
  const all = findChildren(root, "threadedComment").map(threadedOf);
  const refs = Array.dedupe(all.map((threaded) => threaded.ref));
  return refs.flatMap((ref) => {
    const thread = Array.sort(
      all.filter((threaded) => threaded.ref === ref),
      timeOrder,
    );
    const head =
      thread.find((threaded) => Option.isNone(threaded.parentId)) ??
      Option.getOrUndefined(Array.head(thread));
    if (head === undefined) return [];
    const replies = thread
      .filter((threaded) => threaded !== head)
      .map((threaded) => threadedComment(threaded, [], persons));
    return [{ ref, comment: threadedComment(head, replies, persons) }];
  });
};

/** Threaded comments by their time (ISO strings order as the times do; the sort is stable). */
const timeOrder = Order.mapInput(Order.String, (threaded: Threaded) => threaded.time);

/** The people of the workbook's `person.xml`, by id: their display names. */
export const readPersons = (root: XmlElement): Readonly<Record<string, string>> =>
  Record.fromEntries(
    findChildren(root, "person").flatMap((child) => {
      const id = getAttr(child, "id");
      const name = getAttr(child, "displayName");
      return id === undefined || name === undefined ? [] : [[id, name] as const];
    }),
  );

/** What reading a sheet's comments found: its comments, row-major, and what it left out. */
export interface SheetCommentsRead {
  readonly comments: ReadonlyArray<CellComment>;
  /** One note per part or comment that could not be read (reported as a diagnostic). */
  readonly notes: ReadonlyArray<string>;
}

/** What reading needs of the package: its parts, and the workbook's people (read when a thread needs them). */
export interface CommentSources {
  readonly pkg: OpcReader;
  readonly persons: () => Readonly<Record<string, string>>;
}

/** The part `rel` names, parsed, or the note that it is missing. */
const partOf = (pkg: OpcReader, rel: Relationship): Result.Result<XmlElement, string> =>
  Result.fromOption(pkg.xml(rel.target), () => `part ${rel.target} is missing`);

/**
 * A sheet's comments, from its part's relationships `rels`: the legacy
 * comments part and the threaded one, a cell's thread replacing its legacy
 * note. Both are read only when the sheet relates to them, so a sheet without
 * comments costs nothing here. A malformed part throws (an `XmlPartError`,
 * for the reader to map); a missing part, or a comment whose `ref` is not a
 * cell, is left out and noted.
 */
export const readSheetComments = (
  sources: CommentSources,
  rels: ReadonlyArray<Relationship>,
): SheetCommentsRead => {
  const internal = rels.filter((rel) => !rel.external);
  const legacyRel = internal.find((relationship) => relationship.type === REL_COMMENTS);
  const threadedRel = internal.find((relationship) => relationship.type === REL_THREADED_COMMENTS);
  if (legacyRel === undefined && threadedRel === undefined) return { comments: [], notes: [] };
  const legacy = Option.fromUndefinedOr(legacyRel).pipe(
    Option.map((relationship) => partOf(sources.pkg, relationship)),
  );
  const threaded = Option.fromUndefinedOr(threadedRel).pipe(
    Option.map((relationship) => partOf(sources.pkg, relationship)),
  );
  const missing = [legacy, threaded].flatMap((part) =>
    Option.isSome(part) && Result.isFailure(part.value) ? [part.value.failure] : [],
  );
  const threads = Option.match(threaded, {
    onNone: () => [],
    onSome: (part) =>
      Result.isSuccess(part) ? threadedComments(part.success, sources.persons()) : [],
  });
  const covered = threads.map((thread) => thread.ref);
  const notes = Option.match(legacy, {
    onNone: () => [],
    onSome: (part) =>
      Result.isSuccess(part)
        ? legacyComments(part.success).filter(
            (legacyComment) => !covered.includes(legacyComment.ref),
          )
        : [],
  });
  const anchored = [...notes, ...threads].map((found) => ({
    found,
    at: parseA1(found.ref),
  }));
  const unplaced = anchored.flatMap(({ found, at }) =>
    Option.isNone(at) ? [`comment on "${found.ref}", which is not a cell`] : [],
  );
  const comments = anchored.flatMap(({ found, at }) =>
    Option.isNone(at)
      ? []
      : [new CellComment({ row: at.value.row, col: at.value.col, comment: found.comment })],
  );
  return {
    comments: Array.sort(comments, byPosition),
    notes: [...missing, ...unplaced],
  };
};

/** Row-major order of a sheet's comments (the sort is stable). */
const byPosition = Order.combine(
  Order.mapInput(Order.Number, (cellComment: CellComment) => cellComment.row),
  Order.mapInput(Order.Number, (cellComment: CellComment) => cellComment.col),
);

/** The writer's diagnostic for the comments of `sheet` whose date or initials Excel's notes and threads can't hold. */
export const unkeptDiagnostic = (sheet: string, addresses: ReadonlyArray<string>): Diagnostic => ({
  format: "xlsx",
  stage: "write",
  code: "xlsx.commentMetadataDropped",
  severity: "dropped-content",
  path: [sheet],
  detail: `the initials of the comment(s) on ${addresses.join(", ")} in "${sheet}", or the date of one that is no thread, not written: a legacy note holds an author and text only, a threaded comment no initials`,
});

/** The writer's diagnostic for threads of `sheet` whose replies are not written as they are held. */
export const reshapedDiagnostic = (
  sheet: string,
  addresses: ReadonlyArray<string>,
): Diagnostic => ({
  format: "xlsx",
  stage: "write",
  code: "xlsx.threadReshaped",
  severity: "converted",
  path: [sheet],
  detail: `the thread(s) on ${addresses.join(", ")} in "${sheet}" have replies to replies, flattened into the thread, or replies out of time order, which are read back in time order: Excel keeps a thread flat, ordered by time`,
});

/** The reader's diagnostic for comments of `sheet` it could not read. */
export const commentsDiagnostic = (sheet: string, notes: ReadonlyArray<string>): Diagnostic => ({
  format: "xlsx",
  stage: "read",
  code: "xlsx.commentDropped",
  severity: "dropped-content",
  path: [sheet],
  detail: `comments of "${sheet}" left out: ${notes.join("; ")}`,
});

// ============================================================================
// Writing
// ============================================================================

/** A sheet's comments as the parts Excel needs to show them. */
export interface CommentsXml {
  /** `xl/commentsN.xml`. */
  readonly comments: string;
  /** `xl/drawings/vmlDrawingN.vml`. */
  readonly vml: string;
  /** `xl/threadedComments/threadedCommentN.xml`, none for a sheet without a thread. */
  readonly threaded: Option.Option<string>;
  /** The cells (A1 addresses) of comments with initials, or a date and no thread, which Excel can't hold. */
  readonly unkept: ReadonlyArray<string>;
  /** The cells (A1 addresses) of threads whose replies the thread's flat, timed form changes. */
  readonly reshaped: ReadonlyArray<string>;
}

/** A comment's text: its paragraphs, one per line, as the runs of a `<text>`. */
const textXml = (content: ReadonlyArray<Block>): string =>
  richTextRunsXml(
    content.flatMap((block, index): ReadonlyArray<Inline> => {
      const inlines =
        Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain")
          ? block.content
          : [str(blocksToText([block]))];
      return index === 0 ? inlines : [softBreak(), ...inlines];
    }),
    escapeXstring,
  );

/** The shape Excel shows a note with, hidden until the cell is hovered. */
const shapeXml = (dataId: number, count: number, row: number, col: number): string => {
  // the note's box: two columns wide and four rows tall, to the right of and
  // just above its cell, as Excel places a new one
  const top = Math.max(row - 1, 0);
  return (
    `<v:shape id="_x0000_s${dataId * 1024 + count}" type="#_x0000_t202" ` +
    `style='position:absolute;margin-left:80pt;margin-top:2pt;width:108pt;height:60pt;z-index:${count};visibility:hidden' ` +
    `fillcolor="#ffffe1" o:insetmode="auto">` +
    `<v:fill color2="#ffffe1"/>` +
    `<v:shadow on="t" color="black" obscured="t"/>` +
    `<v:path o:connecttype="none"/>` +
    `<v:textbox style='mso-direction-alt:auto'><div style='text-align:left'></div></v:textbox>` +
    `<x:ClientData ObjectType="Note">` +
    `<x:MoveWithCells/><x:SizeWithCells/>` +
    `<x:Anchor>${col + 1}, 15, ${top}, 10, ${col + 3}, 15, ${top + 4}, 4</x:Anchor>` +
    `<x:AutoFill>False</x:AutoFill>` +
    `<x:Row>${row}</x:Row><x:Column>${col}</x:Column>` +
    `</x:ClientData></v:shape>`
  );
};

/** The VML drawing of a sheet's notes (the form Excel, openpyxl and XlsxWriter write), `dataId` being the drawing's number in the workbook. */
const vmlXml = (dataId: number, positions: ReadonlyArray<readonly [row: number, col: number]>) =>
  `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">` +
  `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${dataId}"/></o:shapelayout>` +
  `<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe">` +
  `<v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>` +
  positions.map(([row, col], index) => shapeXml(dataId, index + 1, row, col)).join("") +
  `</xml>`;

/** Why a comment can't be written, if it can't. */
const unwritable = (cellComment: CellComment): Option.Option<string> => {
  const at = toA1(cellComment.col, cellComment.row);
  if (cellComment.col >= MAX_COLUMNS || cellComment.row >= MAX_ROWS)
    return Option.some(
      `a comment on ${at}, outside the sheet's ${MAX_COLUMNS} columns and ${MAX_ROWS} rows`,
    );
  return Option.none();
};

/** The sorted, distinct cells' comments in the order they are written: row-major. */
const sortedComments = (comments: ReadonlyArray<CellComment>): ReadonlyArray<CellComment> =>
  Array.sort(comments, byPosition);

/** A comment and its replies in thread order: replies to replies follow the reply, depth first (Excel keeps a thread flat). */
const threadMembers = (root: Comment): ReadonlyArray<Comment> => [
  root,
  ...root.replies.flatMap(threadMembers),
];

/** The name a comment is written under: its author's, empty for none. */
const authorName = (comment: Comment): string => Option.getOrElse(comment.author, () => "");

/** The names of the people who write the threads of `sheets`, in order of first use (a comment without an author is the empty name). */
export const commentPeople = (
  sheets: ReadonlyArray<ReadonlyArray<CellComment>>,
): ReadonlyArray<string> =>
  Array.dedupe(
    sheets.flatMap((comments) =>
      sortedComments(comments).flatMap((sortedComment) =>
        isThreadComment(sortedComment.comment)
          ? threadMembers(sortedComment.comment).map(authorName)
          : [],
      ),
    ),
  );

/** `count` as `width` upper-case hex digits. */
const hex = (count: number, width: number): string =>
  count.toString(16).toUpperCase().padStart(width, "0");

/**
 * The id of the `n`th comment (0 the root, then the replies in order) of the
 * thread on the cell `row`, `col` of the `sheet`th worksheet (from 1), as a
 * braced GUID. It is derived, so the output is byte-reproducible: the row,
 * the column, the version and variant digits of a version 4 GUID, then the
 * sheet and `n` in the node field. No two comments of a workbook share one,
 * and none shares a person's id (whose column field, `FFFF`, no cell has).
 */
const threadCommentId = (sheet: number, row: number, col: number, count: number): string =>
  `{${hex(row, 8)}-${hex(col, 4)}-4000-8000-${hex(sheet, 6)}${hex(count, 6)}}`;

/** The id of the `index`th person of {@link commentPeople}: a braced GUID derived from it (see `threadCommentId`). */
const personId = (index: number): string => `{00000000-FFFF-4000-8000-${hex(index, 12)}}`;

/** The namespace of the threaded comments part and the person list. */
const NS_THREADED = "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments";
/** The namespace of SpreadsheetML itself, which Excel also declares as `x` on both. */
const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/**
 * `xl/persons/person.xml`: a person for each of `names`, with the id
 * `personId` gives it. The user id is the name, with provider `None`, as
 * Excel writes a person who is not signed in.
 */
export const personsXml = (names: ReadonlyArray<string>): string =>
  `<personList xmlns="${NS_THREADED}" xmlns:x="${NS_MAIN}">` +
  names
    .map(
      (name, index) =>
        `<person displayName="${escapeAttr(name)}" id="${personId(index)}" userId="${escapeAttr(name)}" providerId="None"/>`,
    )
    .join("") +
  `</personList>`;

/** A comment's body as plain text: a line per paragraph (a threaded comment's text). */
const plainText = (content: ReadonlyArray<Block>): string =>
  content
    .map((block) =>
      Predicate.isTagged(block, "Para") || Predicate.isTagged(block, "Plain")
        ? inlinesToText(block.content)
        : blocksToText([block]),
    )
    .join("\n");

/** A comment's `dT`: UTC time as Excel writes it (no zone), none for a date that is not one. */
const timeOfDate = (date: Option.Option<Date>): Option.Option<string> =>
  Option.map(
    Option.filter(date, (data) => !Number.isNaN(data.getTime())),
    (data) => data.toISOString().replace(/Z$/, ""),
  );

/** A comment's text with its lines indented under the "Comment:" or "Reply:" heading of the placeholder. */
const indented = (comment: Comment): string =>
  plainText(comment.content).replaceAll("\n", "\n    ");

/** The note Excel keeps beside a thread for programs that don't read threads, which the reader ignores. */
const placeholderText = (members: ReadonlyArray<Comment>): string => {
  return (
    "[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment; however, any edits to it will get removed if the file is opened in a newer version of Excel. Learn more: https://go.microsoft.com/fwlink/?linkid=870924\n\n" +
    members
      .map((member, index) => `${index === 0 ? "Comment" : "Reply"}:\n    ${indented(member)}`)
      .join("\n")
  );
};

/** One thread of `<ThreadedComments>`: its root, then its replies, on the cell `ref`. */
const threadXml = (
  members: ReadonlyArray<Comment>,
  ids: ReadonlyArray<string>,
  ref: string,
  people: ReadonlyArray<string>,
): string =>
  members
    .map((member, index) => {
      const person = Math.max(people.indexOf(authorName(member)), 0);
      const dT = Option.match(timeOfDate(member.date), {
        onNone: () => "",
        onSome: (text) => ` dT="${text}"`,
      });
      const parent = index === 0 ? "" : ` parentId="${ids[0]}"`;
      const done = Option.match(member.resolved, {
        onNone: () => "",
        onSome: (resolved) => ` done="${resolved ? 1 : 0}"`,
      });
      return (
        `<threadedComment ref="${ref}"${dT} personId="${personId(person)}" id="${ids[index]}"${parent}${done}>` +
        `<text xml:space="preserve">${escapeXstring(plainText(member.content))}</text></threadedComment>`
      );
    })
    .join("");

/** A comment's time as the reader sorts replies by it: its `dT`, the empty string for none. */
const timeKey = (comment: Comment): string => Option.getOrElse(timeOfDate(comment.date), () => "");

/** Whether a thread's members are as the reader finds them: in time order (undated first), with no reply to a reply. */
const keepsShape = (root: Comment): boolean => {
  const replies = root.replies;
  return (
    replies.every((reply) => Array.isReadonlyArrayEmpty(reply.replies)) &&
    replies.every(
      (reply, index) => index === 0 || timeKey(replies[index - 1] ?? reply) <= timeKey(reply),
    )
  );
};

/**
 * A sheet's comments, written for Excel. A comment that is a thread (replies
 * or a resolved mark: `isThreadComment`) goes into `<ThreadedComments>`, one
 * `threadedComment` for the root and each reply, with the placeholder note
 * Excel keeps beside it in `<comments>` (author `tc={rootId}`); any other
 * comment is a legacy note, authors listed once each in order of first use (a
 * comment without an author under the empty name) beside the VML drawing that
 * shows the notes, `dataId` (from 1) being the drawing's number in the
 * workbook. `sheet` (from 1) is the worksheet's number, with the cell and
 * the comment's place in its thread what thread ids are derived from, and
 * `people` the workbook's {@link commentPeople}. Comments are written in
 * row-major order, as Excel does. A failure says what can't be written: a
 * cell outside the sheet, or two comments on one cell.
 */
export const commentsXml = (
  comments: ReadonlyArray<CellComment>,
  dataId: number,
  sheet: number,
  people: ReadonlyArray<string>,
): Result.Result<CommentsXml, string> => {
  const [problem] = comments.flatMap((comment) => Option.toArray(unwritable(comment)));
  if (problem !== undefined) return Result.fail(problem);
  const sorted = sortedComments(comments);
  const twice = sorted.find((cellComment, index) => {
    const before = sorted[index - 1];
    return before !== undefined && before.row === cellComment.row && before.col === cellComment.col;
  });
  if (twice !== undefined)
    return Result.fail(`two comments on ${toA1(twice.col, twice.row)}: a cell has one`);
  const threads = sorted.map((cellComment) => {
    if (!isThreadComment(cellComment.comment)) return Option.none();
    const members = threadMembers(cellComment.comment);
    return Option.some({
      members,
      ids: members.map((_, index) =>
        threadCommentId(sheet, cellComment.row, cellComment.col, index),
      ),
    });
  });
  const authorOf = (cellComment: CellComment, index: number): string =>
    Option.match(threads[index] ?? Option.none(), {
      onNone: () => authorName(cellComment.comment),
      onSome: ({ ids }) => `tc=${ids[0]}`,
    });
  const authors = Array.dedupe(sorted.map(authorOf));
  const list = sorted
    .map((cellComment, index) => {
      const body = Option.match(threads[index] ?? Option.none(), {
        onNone: () => textXml(cellComment.comment.content),
        onSome: ({ members }) =>
          `<t xml:space="preserve">${escapeXstring(placeholderText(members))}</t>`,
      });
      return `<comment ref="${toA1(cellComment.col, cellComment.row)}" authorId="${authors.indexOf(authorOf(cellComment, index))}"><text>${body}</text></comment>`;
    })
    .join("");
  const threaded = sorted.flatMap((cellComment, index) =>
    Array.fromOption(threads[index] ?? Option.none()).map(({ members, ids }) =>
      threadXml(members, ids, toA1(cellComment.col, cellComment.row), people),
    ),
  );
  return Result.succeed({
    comments:
      `<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<authors>${authors.map((author) => `<author>${escapeXstring(author)}</author>`).join("")}</authors>` +
      `<commentList>${list}</commentList></comments>`,
    threaded: Array.isReadonlyArrayNonEmpty(threaded)
      ? Option.some(
          `<ThreadedComments xmlns="${NS_THREADED}" xmlns:x="${NS_MAIN}">${threaded.join("")}</ThreadedComments>`,
        )
      : Option.none(),
    unkept: sorted
      .filter((cellComment, index) =>
        Option.isSome(threads[index] ?? Option.none())
          ? threadMembers(cellComment.comment).some((threadMember) =>
              Option.isSome(threadMember.initials),
            )
          : Option.isSome(cellComment.comment.date) || Option.isSome(cellComment.comment.initials),
      )
      .map((cellComment) => toA1(cellComment.col, cellComment.row)),
    reshaped: sorted
      .filter(
        (cellComment) => isThreadComment(cellComment.comment) && !keepsShape(cellComment.comment),
      )
      .map((cellComment) => toA1(cellComment.col, cellComment.row)),
    vml: vmlXml(
      dataId,
      sorted.map((cellComment) => [cellComment.row, cellComment.col] as const),
    ),
  });
};
