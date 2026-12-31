/**
 * Numbers formulas as Excel writes them. A formula is stored as nodes in
 * postfix order (`TSCE.ASTNodeArrayArchive`), its references relative to the
 * cell it is in. One that Excel has no equivalent for is not translated.
 */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import { embedded, embeddedAll } from "./objects.ts";
import {
  decodeUtf8,
  type Field,
  getBigInt,
  getBytes,
  getDouble,
  getSint,
  getVarint,
} from "./protobuf.ts";
import { ENUMS, FIELDS, FUNCTIONS } from "./schema.generated.ts";
import { isVarint, varintOr0 } from "./varint.ts";

const TYPE = ENUMS["TSCE.ASTNodeArrayArchive.ASTNodeType"];
const NODE = FIELDS["TSCE.ASTNodeArrayArchive.ASTNodeArchive"];
const COLUMN = FIELDS["TSCE.ASTNodeArrayArchive.ASTColumnCoordinateArchive"];
const ROW = FIELDS["TSCE.ASTNodeArrayArchive.ASTRowCoordinateArchive"];
const TRACT = FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive"];
const ABSOLUTE =
  FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive.ASTColonTractAbsoluteRangeArchive"];
const RELATIVE =
  FIELDS["TSCE.ASTNodeArrayArchive.ASTColonTractArchive.ASTColonTractRelativeRangeArchive"];
const STICKY = FIELDS["TSCE.ASTNodeArrayArchive.ASTStickyBits"];
const CFUUID = FIELDS["TSP.CFUUIDArchive"];

const FUNCTION_NAMES: ReadonlyMap<number, string> = new Map(
  Object.entries(FUNCTIONS).map(([id, name]) => [Number(id), name]),
);

/** A formula's nodes. */
export type FormulaNodes = ReadonlyArray<ReadonlyArray<Field>>;

/** The nodes of a `TSCE.FormulaArchive`. */
export const formulaNodes = (formula: ReadonlyArray<Field>): FormulaNodes =>
  embeddedAll(
    embedded(formula, FIELDS["TSCE.FormulaArchive"].AST_node_array),
    FIELDS["TSCE.ASTNodeArrayArchive"].AST_node,
  );

/** What a reference to a table needs to know of it. */
export interface ReferencedTable {
  /** The worksheet the table is; none when it is the formula's own. */
  readonly sheet: Option.Option<string>;
  readonly size: { readonly rows: number; readonly columns: number };
  readonly headerRows: number;
  readonly headerColumns: number;
  readonly footerRows: number;
}

/** Where a formula is, and the tables it can refer to. */
export interface FormulaContext {
  readonly row: number;
  readonly col: number;
  /** The table with a UUID, or the formula's own for none. */
  readonly tableOf: (uuid: Option.Option<string>) => Option.Option<ReferencedTable>;
}

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

/** One end of a range on one axis. */
interface End {
  readonly index: number;
  readonly absolute: boolean;
}

/** A cell or a range of a table. */
interface Reference {
  readonly sheet: Option.Option<string>;
  readonly from: { readonly row: End; readonly col: End };
  readonly to: Option.Option<{ readonly row: End; readonly col: End }>;
}

/** How tightly an expression holds together in Excel: a parenthesis goes around a looser one. */
const BINDS = {
  comparison: 1,
  concatenation: 2,
  sum: 3,
  product: 4,
  power: 5,
  percent: 6,
  negation: 7,
  value: 8,
} as const;
type Binds = (typeof BINDS)[keyof typeof BINDS];

/** A translated expression. */
interface Expression {
  readonly text: string;
  readonly binds: Binds;
  readonly reference: Option.Option<Reference>;
  /** Whether it is a constant, all that Excel lets an array hold. */
  readonly constant: boolean;
}

const expression = (text: string, binds: Binds = BINDS.value): Expression => ({
  text,
  binds,
  reference: Option.none(),
  constant: false,
});
const constant = (text: string): Expression => ({ ...expression(text), constant: true });

/** An operand, in parentheses when it binds more loosely than `binds`. */
const operand = (entry: Expression, binds: number): string =>
  entry.binds < binds ? `(${entry.text})` : entry.text;

const columnName = (index: number): string =>
  index < 0 ? "" : columnName(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26));

const dollar = (end: End): string => (end.absolute ? "$" : "");

const cornerText = ({ row, col }: Reference["from"]): string =>
  `${dollar(col)}${columnName(col.index)}${dollar(row)}${row.index + 1}`;

const referenceExpression = (reference: Reference): Expression => {
  const sheet = Option.match(reference.sheet, {
    onNone: () => "",
    onSome: (name) => `'${name.replaceAll("'", "''")}'!`,
  });
  const to = Option.match(reference.to, {
    onNone: () => "",
    onSome: (end) => `:${cornerText(end)}`,
  });
  return {
    ...expression(`${sheet}${cornerText(reference.from)}${to}`),
    reference: Option.some(reference),
  };
};

// ---------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------

/** A `TSP.CFUUIDArchive` as `uuidOf` spells a UUID. */
const cfUuid = (fields: ReadonlyArray<Field>): Option.Option<string> => {
  const pair = (high: number, low: number) =>
    Option.zipWith(
      getBigInt(fields, high),
      getBigInt(fields, low),
      (h, length) => (h << 32n) | length,
    );
  return Option.zipWith(
    pair(CFUUID.uuid_w3, CFUUID.uuid_w2),
    pair(CFUUID.uuid_w1, CFUUID.uuid_w0),
    (upper, lower) => `${upper}:${lower}`,
  );
};

/** The table a node refers to. */
const tableOf = (
  node: ReadonlyArray<Field>,
  context: FormulaContext,
): Option.Option<ReferencedTable> =>
  Option.match(getBytes(node, NODE.AST_cross_table_reference_extra_info), {
    onNone: () => context.tableOf(Option.none()),
    onSome: () => {
      const info = embedded(node, NODE.AST_cross_table_reference_extra_info);
      const id = cfUuid(
        embedded(
          info,
          FIELDS["TSCE.ASTNodeArrayArchive.ASTCrossTableReferenceExtraInfoArchive"].table_id,
        ),
      );
      return Option.flatMap(id, (uuid) => context.tableOf(Option.some(uuid)));
    },
  });

/** The first and last index on one axis; none for all of it. */
type Span = Option.Option<readonly [End, End]>;

/** From one index up to another, whichever cell the formula is in. */
const fixed = (first: number, end: number): readonly [End, End] => [
  { index: first, absolute: true },
  { index: end - 1, absolute: true },
];

const within = (end: End, count: number): boolean => end.index >= 0 && end.index < count;

/**
 * A span of a table's cells, unless it runs outside the table. All of an axis
 * is its body: a reference to a whole column leaves out headers and footers.
 */
const inTable = (table: ReferencedTable, rows: Span, columns: Span): Option.Option<Expression> => {
  const [top, bottom] = Option.getOrElse(rows, () =>
    fixed(table.headerRows, table.size.rows - table.footerRows),
  );
  const [left, right] = Option.getOrElse(columns, () =>
    fixed(table.headerColumns, table.size.columns),
  );
  if (
    ![top, bottom].every((end) => within(end, table.size.rows)) ||
    ![left, right].every((end) => within(end, table.size.columns)) ||
    (Option.isNone(rows) && bottom.index < top.index) ||
    (Option.isNone(columns) && right.index < left.index)
  )
    return Option.none();
  const single = top.index === bottom.index && left.index === right.index;
  return Option.some(
    referenceExpression({
      sheet: table.sheet,
      from: { row: top, col: left },
      to: single ? Option.none() : Option.some({ row: bottom, col: right }),
    }),
  );
};

/** A reference to one cell, row or column. */
const cellReference = (
  node: ReadonlyArray<Field>,
  context: FormulaContext,
): Option.Option<Expression> => {
  const at = (count: number, index: number, absolute: number, own: number): Span =>
    Option.map(getBytes(node, count), () => {
      const coordinate = embedded(node, count);
      const isAbsolute = isVarint(coordinate, absolute, 1);
      const offset = Option.getOrElse(getSint(coordinate, index), () => 0);
      const end = { index: isAbsolute ? offset : own + offset, absolute: isAbsolute };
      return [end, end] as const;
    });
  const rows = at(NODE.AST_row, ROW.row, ROW.absolute, context.row);
  const columns = at(NODE.AST_column, COLUMN.column, COLUMN.absolute, context.col);
  if (Option.isNone(rows) && Option.isNone(columns)) return Option.none();
  return Option.flatMap(tableOf(node, context), (table) => inTable(table, rows, columns));
};

/** What stands for the end of the table in a range of whole rows or columns. */
const ALL_COLUMNS = 0x7fff;
const ALL_ROWS = 0x7fff_ffff;

/** A range between two cells, rows or columns. */
const tractReference = (
  node: ReadonlyArray<Field>,
  context: FormulaContext,
): Option.Option<Expression> => {
  const tract = embedded(node, NODE.AST_colon_tract);
  const sticky = embedded(node, NODE.AST_sticky_bits);
  /** An axis's span; none when it can't be told, `Some(none)` for all of it. */
  const axis = (fields: {
    readonly absolute: number;
    readonly relative: number;
    readonly begin: number;
    readonly end: number;
    readonly own: number;
    readonly all: number;
  }): Option.Option<Span> => {
    const absolute = embedded(tract, fields.absolute);
    const relative = embedded(tract, fields.relative);
    const absoluteBegin = getVarint(absolute, ABSOLUTE.range_begin);
    const absoluteEnd = Option.orElse(getVarint(absolute, ABSOLUTE.range_end), () => absoluteBegin);
    if (Option.contains(absoluteBegin, fields.all)) return Option.some(Option.none());
    const relativeBegin = getBigInt(relative, RELATIVE.range_begin, "int64");
    const relativeEnd = Option.orElse(
      getBigInt(relative, RELATIVE.range_end, "int64"),
      () => relativeBegin,
    );
    const end = (
      isAbsolute: boolean,
      from: Option.Option<number>,
      by: Option.Option<bigint>,
    ): Option.Option<End> =>
      Option.map(
        isAbsolute ? from : Option.map(by, (count) => fields.own + Number(count)),
        (index) => ({
          index,
          absolute: isAbsolute,
        }),
      );
    return Option.map(
      Option.all([
        end(isVarint(sticky, fields.begin, 1), absoluteBegin, relativeBegin),
        end(isVarint(sticky, fields.end, 1), absoluteEnd, relativeEnd),
      ]),
      Option.some,
    );
  };
  const rows = axis({
    absolute: TRACT.absolute_row,
    relative: TRACT.relative_row,
    begin: STICKY.begin_row_is_absolute,
    end: STICKY.end_row_is_absolute,
    own: context.row,
    all: ALL_ROWS,
  });
  const columns = axis({
    absolute: TRACT.absolute_column,
    relative: TRACT.relative_column,
    begin: STICKY.begin_column_is_absolute,
    end: STICKY.end_column_is_absolute,
    own: context.col,
    all: ALL_COLUMNS,
  });
  return Option.flatten(
    Option.map(
      Option.all([tableOf(node, context), rows, columns]),
      ([table, firstSpan, secondSpan]) => inTable(table, firstSpan, secondSpan),
    ),
  );
};

/** The range between two references to the same table. */
const rangeOf = (from: Expression, to: Expression): Option.Option<Expression> =>
  Option.flatten(
    Option.zipWith(from.reference, to.reference, (left, right) =>
      Option.getOrElse(left.sheet, () => "") === Option.getOrElse(right.sheet, () => "")
        ? Option.some(
            referenceExpression({
              ...left,
              to: Option.some(Option.getOrElse(right.to, () => right.from)),
            }),
          )
        : Option.none(),
    ),
  );

// ---------------------------------------------------------------------------
// Values and functions
// ---------------------------------------------------------------------------

/** The longest text Excel takes in a formula, and the longest formula. */
const MAX_TEXT = 255;
const MAX_FORMULA = 8192;

const textValue = (node: ReadonlyArray<Field>): Option.Option<Expression> =>
  getBytes(node, NODE.AST_string_node_string).pipe(
    Option.map(decodeUtf8),
    Option.filter((text) => text.length <= MAX_TEXT),
    Option.map((text) => constant(`"${text.replaceAll('"', '""')}"`)),
  );

const numberText = (value: number): string => String(value).toUpperCase();

const numberValue = (node: ReadonlyArray<Field>): Option.Option<Expression> =>
  getDouble(node, NODE.AST_number_node_number).pipe(
    Option.filter(Number.isFinite),
    Option.map((value) =>
      value < 0
        ? { ...expression(numberText(value), BINDS.negation), constant: true }
        : constant(numberText(value)),
    ),
  );

const booleanValue = (count: number) => (node: ReadonlyArray<Field>) =>
  Option.some(constant(isVarint(node, count, 1) ? "TRUE" : "FALSE"));

/** 2001-01-01, which dates count seconds from, and 1900-03-01, before which Excel's days differ. */
const EPOCH = 978_307_200_000;
const FIRST_DATE = -2_203_891_200_000;
const LAST_DATE = 253_402_300_800_000;

const dateValue = (node: ReadonlyArray<Field>): Option.Option<Expression> =>
  getDouble(node, NODE.AST_date_node_dateNum).pipe(
    Option.map((seconds) => EPOCH + Math.round(seconds) * 1000),
    Option.filter((time) => time >= FIRST_DATE && time < LAST_DATE),
    Option.map((time) => {
      // oxlint-disable-next-line effect/use-clock-service -- a stored time, not the current one
      const date = new Date(time);
      const day = `DATE(${date.getUTCFullYear()},${date.getUTCMonth() + 1},${date.getUTCDate()})`;
      const clock = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
      return clock.every((count) => count === 0)
        ? expression(day)
        : expression(`${day}+TIME(${clock.join(",")})`, BINDS.sum);
    }),
  );

/** Functions Excel has under another name; `_xlfn.` is how its files spell the newer ones. */
const RENAMED: ReadonlyMap<string, string> = new Map([
  ["BONDDURATION", "DURATION"],
  ["BONDMDURATION", "MDURATION"],
  ...[
    "ACOT",
    "ACOTH",
    "BITAND",
    "BITLSHIFT",
    "BITOR",
    "BITRSHIFT",
    "BITXOR",
    "COMBINA",
    "CONCAT",
    "CONFIDENCE.T",
    "COT",
    "COTH",
    "COVARIANCE.S",
    "CSC",
    "CSCH",
    "DAYS",
    "GAMMA",
    "IFS",
    "ISOWEEKNUM",
    "MAXIFS",
    "MINIFS",
    "PERCENTILE.EXC",
    "PERCENTRANK.EXC",
    "PERMUTATIONA",
    "QUARTILE.EXC",
    "RANK.AVG",
    "SEC",
    "SECH",
    "SWITCH",
    "TEXTJOIN",
    "XLOOKUP",
    "XMATCH",
    "XOR",
  ].map((name) => [name, `_xlfn.${name}`] as const),
]);

/**
 * Functions that Excel lacks, means something else by, or only takes in an
 * array formula, and those that name cells in text, as Numbers spells them.
 */
const UNTRANSLATED: ReadonlySet<string> = new Set(
  (
    "ADDRESS ARRAYTOTEXT BASETONUM BYCOL BYROW CHOOSECOLS CHOOSEROWS COUNTMATCHES CURRENCY " +
    "CURRENCYCODE CURRENCYCONVERT CURRENCYH DAYNAME DROP DUR2DAYS DUR2HOURS DUR2MILLISECONDS " +
    "DUR2MINUTES DUR2SECONDS DUR2WEEKS DURATION EXPAND FILTER FIND.CASEINSENSITIVE FORMULATEXT " +
    "FREQUENCY GETPIVOTDATA HSTACK INDIRECT INTERSECT.RANGES ISDATE ISNUMBERORDATE ISOMITTED " +
    "LAMBDA LAMBDA.APPLY LET LINEST MAKEARRAY MAP MINVERSE MMULT MODE.MULT MONTHNAME MUNIT " +
    "NUMTOBASE PLAINTEXT POLYNOMIAL RANDARRAY REDUCE REFERENCE.NAME REGEX REGEX.EXTRACT SCAN " +
    "SEQUENCE SORT SORTBY STOCK STOCKH STRIPDURATION TAKE TEXTAFTER TEXTBEFORE TEXTBETWEEN " +
    "TEXTSPLIT TOCOL TOROW TRANSPOSE UNION.RANGES UNIQUE VSTACK WRAPCOLS WRAPROWS"
  ).split(" "),
);

// ---------------------------------------------------------------------------
// Nodes
// ---------------------------------------------------------------------------

/** Takes a node's operands off the stack and gives what it comes to; none when Excel has no equivalent. */
type Translate = (
  node: ReadonlyArray<Field>,
  stack: Array<Expression>,
  context: FormulaContext,
) => Option.Option<Expression>;

/** The last `count` expressions, taken off the stack; none when it has fewer. */
const take = (stack: Array<Expression>, count: number): Option.Option<ReadonlyArray<Expression>> =>
  count <= stack.length ? Option.some(stack.splice(stack.length - count)) : Option.none();

const pair = (stack: Array<Expression>): Option.Option<readonly [Expression, Expression]> =>
  Option.flatMap(take(stack, 2), ([firstExpression, secondExpression]) =>
    firstExpression === undefined || secondExpression === undefined
      ? Option.none()
      : Option.some([firstExpression, secondExpression] as const),
  );

const infix =
  (operator: string, binds: Binds): Translate =>
  (_, stack) =>
    // Excel groups a run of equal operators from the left
    Option.map(pair(stack), ([firstExpression, secondExpression]) =>
      expression(
        `${operand(firstExpression, binds)}${operator}${operand(secondExpression, binds + 1)}`,
        binds,
      ),
    );

const callOf: Translate = (node, stack) => {
  const name = FUNCTION_NAMES.get(varintOr0(node, NODE.AST_function_node_index));
  if (name === undefined || UNTRANSLATED.has(name)) return Option.none();
  return Option.map(take(stack, varintOr0(node, NODE.AST_function_node_numArgs)), (args) =>
    expression(`${RENAMED.get(name) ?? name}(${args.map((arg) => arg.text).join(",")})`),
  );
};

const arrayOf: Translate = (node, stack) => {
  const columns = varintOr0(node, NODE.AST_array_node_numCol);
  const rows = varintOr0(node, NODE.AST_array_node_numRow);
  return take(stack, rows * columns).pipe(
    Option.filter((cells) => cells.every((cell) => cell.constant)),
    Option.filter(Array.isReadonlyArrayNonEmpty),
    Option.map((cells) =>
      expression(
        `{${Array.chunksOf(cells, columns)
          .map((row) => row.map((current) => current.text).join(","))
          .join(";")}}`,
      ),
    ),
  );
};

const TRANSLATIONS: ReadonlyMap<number, Translate> = new Map([
  [TYPE.ADDITION_NODE, infix("+", BINDS.sum)],
  [TYPE.SUBTRACTION_NODE, infix("-", BINDS.sum)],
  [TYPE.MULTIPLICATION_NODE, infix("*", BINDS.product)],
  [TYPE.DIVISION_NODE, infix("/", BINDS.product)],
  [TYPE.POWER_NODE, infix("^", BINDS.power)],
  [TYPE.CONCATENATION_NODE, infix("&", BINDS.concatenation)],
  [TYPE.GREATER_THAN_NODE, infix(">", BINDS.comparison)],
  [TYPE.GREATER_THAN_OR_EQUAL_TO_NODE, infix(">=", BINDS.comparison)],
  [TYPE.LESS_THAN_NODE, infix("<", BINDS.comparison)],
  [TYPE.LESS_THAN_OR_EQUAL_TO_NODE, infix("<=", BINDS.comparison)],
  [TYPE.EQUAL_TO_NODE, infix("=", BINDS.comparison)],
  [TYPE.NOT_EQUAL_TO_NODE, infix("<>", BINDS.comparison)],
  [
    TYPE.NEGATION_NODE,
    (_, stack) =>
      Option.map(Option.fromUndefinedOr(stack.pop()), (entry) => ({
        ...expression(`-${operand(entry, BINDS.negation)}`, BINDS.negation),
        constant: entry.constant,
      })),
  ],
  [
    TYPE.PERCENT_NODE,
    (_, stack) =>
      Option.map(Option.fromUndefinedOr(stack.pop()), (entry) =>
        expression(`${operand(entry, BINDS.percent)}%`, BINDS.percent),
      ),
  ],
  [TYPE.FUNCTION_NODE, callOf],
  [TYPE.NUMBER_NODE, numberValue],
  [TYPE.STRING_NODE, textValue],
  [TYPE.BOOLEAN_NODE, booleanValue(NODE.AST_boolean_node_boolean)],
  [TYPE.TOKEN_NODE, booleanValue(NODE.AST_token_node_boolean)],
  [TYPE.DATE_NODE, dateValue],
  [TYPE.EMPTY_ARGUMENT_NODE, () => Option.some(expression(""))],
  [TYPE.ARRAY_NODE, arrayOf],
  [
    // parentheses: around several values they make a union, which Excel takes in few places
    TYPE.LIST_NODE,
    (node, stack) =>
      isVarint(node, NODE.AST_list_node_numArgs, 1)
        ? Option.map(Option.fromUndefinedOr(stack.pop()), (entry) => expression(`(${entry.text})`))
        : Option.none(),
  ],
  [TYPE.CELL_REFERENCE_NODE, (node, _, context) => cellReference(node, context)],
  [TYPE.COLON_TRACT_NODE, (node, _, context) => tractReference(node, context)],
  [
    TYPE.COLON_NODE,
    (_, stack) =>
      Option.flatMap(pair(stack), ([firstExpression, secondExpression]) =>
        rangeOf(firstExpression, secondExpression),
      ),
  ],
  [
    TYPE.COLON_NODE_WITH_UIDS,
    (_, stack) =>
      Option.flatMap(pair(stack), ([firstExpression, secondExpression]) =>
        rangeOf(firstExpression, secondExpression),
      ),
  ],
  [TYPE.REFERENCE_ERROR_NODE, () => Option.some(expression("#REF!"))],
  [TYPE.REFERENCE_ERROR_WITH_UIDS, () => Option.some(expression("#REF!"))],
]);

/** Nodes that change nothing: spacing, a unary plus, and what marks an argument evaluated on demand. */
const IGNORED: ReadonlySet<number> = new Set([
  TYPE.APPEND_WHITESPACE_NODE,
  TYPE.PREPEND_WHITESPACE_NODE,
  TYPE.PLUS_SIGN_NODE,
  TYPE.BEGIN_THUNK_NODE,
  TYPE.END_THUNK_NODE,
]);

/** A formula as Excel's files hold it, without its `=`; none when Excel has no equivalent. */
export const excelFormula = (
  nodes: FormulaNodes,
  context: FormulaContext,
): Option.Option<string> => {
  const stack: Array<Expression> = [];
  for (const node of nodes) {
    const type = varintOr0(node, NODE.AST_node_type);
    if (IGNORED.has(type)) continue;
    const translated = Option.flatMap(Option.fromUndefinedOr(TRANSLATIONS.get(type)), (translate) =>
      translate(node, stack, context),
    );
    if (Option.isNone(translated)) return Option.none();
    stack.push(translated.value);
  }
  const [whole] = stack;
  return whole !== undefined && stack.length === 1 && whole.text.length <= MAX_FORMULA
    ? Option.some(whole.text)
    : Option.none();
};
