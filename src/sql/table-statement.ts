// Finds the columns and the constraints of a `CREATE TABLE`, and changes one of them in its text. What
// is not changed keeps its bytes, comments included: our catalog does not have all that a statement
// says. The statement comes from the server, which accepted it, so nothing here looks for mistakes.
//
// Each change gives a new text. Read it again before another one.
import type { Dialect } from "../core/dialect.ts"
import { unquote } from "./completion-scope.ts"
import { isCommentMark, type Token, tokenAfter, tokenize } from "./tokenizer.ts"

/** Where a part is: `sql.slice(start, end)`. */
export interface Place {
  readonly start: number
  readonly end: number
}

/** A column, from its name to the end of its last clause. */
export interface ColumnPart {
  /** Without its quotes. */
  readonly name: string
  readonly start: number
  readonly end: number
  /** Its name as it is written. */
  readonly namePlace: Place
  /** With its length and words such as `unsigned`. Null when the column has no type. */
  readonly type: Place | null
  /** How its texts are kept: the character set, the collation, the compression. */
  readonly textOptions: readonly Place[]
  /** False with `NOT NULL`. A primary key can refuse NULL without it. */
  readonly nullable: boolean
  /** `NOT NULL` or `NULL`, or null when neither is written. */
  readonly nullability: Place | null
  /** What follows the word `DEFAULT`, or null without a default. */
  readonly defaultValue: Place | null
  /** Where a clause can be added: after the type, its text options and what computes the column. */
  readonly room: number
}

/** What a constraint is. `other` is what only some servers have, such as a period. */
export type ConstraintPartKind =
  "primary-key" | "unique" | "check" | "foreign-key" | "index" | "other"

/** A constraint or an index, of the table or written in a column. */
export interface ConstraintPart {
  readonly kind: ConstraintPartKind
  /** Without its quotes, or null when none is given. */
  readonly name: string | null
  /** The column that it is written in, or null for one of the table. */
  readonly column: string | null
  /** The columns of a key. Empty for a check. An expression of an index is left out. */
  readonly columns: readonly string[]
  /** From its first word, `CONSTRAINT` and its name left out. */
  readonly start: number
  readonly end: number
  /** Where the `CONSTRAINT` that names it is, which can be before another clause, or null. */
  readonly nameStart: number | null
}

/** A `CREATE TABLE` and its parts, in their order. */
export interface TableStatement {
  readonly sql: string
  readonly tokens: readonly Token[]
  /** The name of the table as it is written, with its schema if it has one. */
  readonly name: Place
  readonly columns: readonly ColumnPart[]
  readonly constraints: readonly ConstraintPart[]
}

/** What changes in a column. Null for what stays. The texts are SQL, written as they are. */
export interface ColumnReplacement {
  /** With its quotes when it needs them. Only the column is renamed, not what names it elsewhere. */
  readonly name: string | null
  readonly type: string | null
  readonly nullable: boolean | null
  /** The new default. Without an expression, the column has none any more. */
  readonly default: { readonly expression: string | null } | null
  /** Whether the text options go, as they must when the new type is not a text. */
  readonly dropsTextOptions: boolean
}

/** A piece of the statement and what takes its place. */
interface Edit {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** The words that start a clause in the list of a table, where a column would start with its name. */
const tableWords: ReadonlyMap<string, ConstraintPartKind> = new Map([
  ["PRIMARY", "primary-key"],
  ["UNIQUE", "unique"],
  ["CHECK", "check"],
  ["FOREIGN", "foreign-key"],
  ["KEY", "index"],
  ["INDEX", "index"],
  ["FULLTEXT", "index"],
  ["SPATIAL", "index"],
  ["VECTOR", "index"],
])

/** The words that start a constraint in a column. */
const columnWords: ReadonlyMap<string, ConstraintPartKind> = new Map([
  ["PRIMARY", "primary-key"],
  ["UNIQUE", "unique"],
  ["CHECK", "check"],
  ["REFERENCES", "foreign-key"],
])

/** The words that start a constraint even without a comma before it, which some engines accept. */
const constraintStarts: ReadonlySet<string> = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "UNIQUE",
  "CHECK",
  "FOREIGN",
])

/** The words that end the type of a column, where they are syntax. Elsewhere they are part of it. */
const typeEnds: ReadonlySet<string> = new Set([
  "AS",
  "AUTO_INCREMENT",
  "CHECK",
  "COLLATE",
  "CONSTRAINT",
  "DEFAULT",
  "NOT",
  "NULL",
  "ON",
  "PRIMARY",
  "REFERENCES",
  "UNIQUE",
])

/** What can be between `CREATE` and `TABLE`. */
const tableOptions: ReadonlySet<string> = new Set(["OR", "REPLACE", "TEMP", "TEMPORARY"])

const isComment = ({ kind }: Token) => kind === "line-comment" || kind === "block-comment"

const hasLineBreak = (token: Token | undefined) =>
  token?.kind === "whitespace" && token.text.includes("\n")

/** Reads the parts of a statement. An index is the one of a token, blanks and comments left out. */
class Reader {
  private readonly sql: string
  private readonly dialect: Dialect
  private readonly tokens: readonly Token[]
  private readonly words: readonly Token[]
  private readonly columns: ColumnPart[] = []
  private readonly constraints: ConstraintPart[] = []

  constructor(sql: string, dialect: Dialect) {
    this.sql = sql
    this.dialect = dialect
    this.tokens = tokenize(sql, dialect)
    this.words = this.tokens.filter((token) => token.kind !== "whitespace" && !isComment(token))
  }

  read(): TableStatement | null {
    let at = 1
    while (tableOptions.has(this.word(at))) {
      at++
    }
    if (this.word(0) !== "CREATE" || this.word(at) !== "TABLE") {
      return null
    }
    at += this.word(at + 1) === "IF" && this.word(at + 2) === "NOT" ? 4 : 1
    const first = at
    at += this.is(at + 1, ".") ? 3 : 1
    const close = this.afterGroup(at) - 1
    if (!this.is(at, "(") || !this.is(close, ")")) {
      return null
    }
    const name = this.place(first, at)
    at++
    while (at < close) {
      let end = at
      while (end < close && !this.is(end, ",")) {
        end = this.next(end)
      }
      if (this.startsConstraint(at)) {
        this.readConstraints(at, end)
      } else {
        this.readColumn(at, end)
      }
      at = end + 1
    }
    return {
      sql: this.sql,
      tokens: this.tokens,
      name,
      columns: this.columns,
      constraints: this.constraints,
    }
  }

  /** A bare word in capitals. Empty for anything else, a name between quotes included. */
  private word(at: number): string {
    const token = this.words[at]
    return token?.kind === "keyword" || token?.kind === "identifier" ? token.text.toUpperCase() : ""
  }

  private is(at: number, text: string): boolean {
    return this.words[at]?.text === text
  }

  private start(at: number): number {
    return this.words[at]?.start ?? this.sql.length
  }

  /** The place of the tokens from `from` to the one before `to`. */
  private place(from: number, to: number): Place {
    return { start: this.start(from), end: this.words[to - 1]?.end ?? this.sql.length }
  }

  /** The name that a token stands for. Some engines also take `'a'` for a name. */
  private name(at: number): string {
    const token = this.words[at]
    if (token === undefined) {
      return ""
    }
    return token.kind === "string"
      ? token.text.slice(1, -1).replaceAll("''", "'")
      : unquote(token.text, this.dialect)
  }

  /** The index after the group that opens at `at`, or `at` when none does. */
  private afterGroup(at: number): number {
    if (!this.is(at, "(")) {
      return at
    }
    let depth = 0
    for (let index = at; index < this.words.length; index++) {
      depth += this.is(index, "(") ? 1 : this.is(index, ")") ? -1 : 0
      if (depth === 0) {
        return index + 1
      }
    }
    // Past the end, so that no token passes for the one that closes it.
    return this.words.length + 1
  }

  /** The index after a token, after a whole group, or after a whole comment that the server runs. */
  private next(at: number): number {
    const token = this.words[at]
    if (token !== undefined && isCommentMark(token)) {
      let end = at + 1
      while (end < this.words.length && !this.is(end, "*/")) {
        end++
      }
      return end + 1
    }
    return Math.max(this.afterGroup(at), at + 1)
  }

  private startsConstraint(at: number): boolean {
    const word = this.word(at)
    return (
      ((word === "CONSTRAINT" || tableWords.has(word)) &&
        this.dialect.words.isReserved(word.toLowerCase())) ||
      (word === "PERIOD" && this.word(at + 1) === "FOR")
    )
  }

  /** Reads the constraints of the table between two commas: some engines accept several. */
  private readConstraints(from: number, to: number): void {
    // A name holds for all that follows it, up to the next one or the next comma.
    let name: string | null = null
    let nameStart: number | null = null
    let at = from
    while (at < to) {
      if (this.word(at) === "CONSTRAINT") {
        name = this.name(at + 1)
        nameStart = this.start(at)
        at += 2
      }
      if (at >= to) {
        return
      }
      let end = this.next(at)
      while (end < to && !constraintStarts.has(this.word(end))) {
        end = this.next(end)
      }
      const kind = tableWords.get(this.word(at)) ?? "other"
      const { start, end: last } = this.place(at, end)
      this.constraints.push({
        kind,
        name: this.keyName(at, kind) ?? name,
        column: null,
        columns: kind === "check" ? [] : this.keyColumns(at, end),
        start,
        end: last,
        nameStart,
      })
      at = end
    }
  }

  /** The name that is written after `UNIQUE KEY` or `INDEX`, or null. */
  private keyName(at: number, kind: ConstraintPartKind): string | null {
    if (kind !== "unique" && kind !== "index") {
      return null
    }
    let index = at + 1
    if (this.word(index) === "KEY" || this.word(index) === "INDEX") {
      index++
    }
    return this.is(index, "(") || this.word(index) === "USING" ? null : this.name(index)
  }

  /** The names in the first group from `at` on. */
  private keyColumns(at: number, to: number): readonly string[] {
    let open = at
    while (open < to && !this.is(open, "(")) {
      open++
    }
    const close = this.afterGroup(open) - 1
    const names: string[] = []
    let index = open + 1
    while (index < close) {
      if (!this.is(index, "(")) {
        names.push(this.name(index))
      }
      while (index < close && !this.is(index, ",")) {
        index = this.next(index)
      }
      index++
    }
    return names
  }

  private readColumn(from: number, to: number): void {
    const column = this.name(from)
    let at = from + 1
    while (at < to && !this.endsType(at)) {
      at = this.next(at)
    }
    const type = at === from + 1 ? null : this.place(from + 1, at)
    /** The index after the last clause that must stay next to the type. */
    let room = at
    const textOptions: Place[] = []
    let nullability: Place | null = null
    let nullable = true
    let defaultValue: Place | null = null
    let name: string | null = null
    let nameStart: number | null = null
    while (at < to) {
      const word = this.word(at)
      const kind = columnWords.get(word)
      const end = Math.min(this.afterClause(at), to)
      if (word === "CONSTRAINT") {
        name = this.name(at + 1)
        nameStart = this.start(at)
      } else if (kind !== undefined) {
        const { start, end: last } = this.place(at, end)
        const columns = kind === "check" ? [] : [column]
        this.constraints.push({ kind, name, column, columns, start, end: last, nameStart })
      } else if (word === "NULL" || (word === "NOT" && this.word(at + 1) === "NULL")) {
        nullability = this.place(at, end)
        nullable = word === "NULL"
      } else if (word === "DEFAULT") {
        defaultValue = this.place(at + 1, end)
      } else if (this.isTextOption(at, end)) {
        textOptions.push(this.place(at, end))
        room = room === at ? end : room
      } else if (word === "GENERATED" || word === "AS") {
        room = end
      }
      at = end
    }
    const whole = this.place(from, to)
    this.columns.push({
      name: column,
      start: whole.start,
      end: whole.end,
      namePlace: this.place(from, from + 1),
      type,
      textOptions,
      nullable,
      nullability,
      defaultValue,
      room: this.place(from, room).end,
    })
  }

  /** Whether the type of a column ends before a token. In some engines, any word can be a type. */
  private endsType(at: number): boolean {
    const token = this.words[at]
    const word = this.word(at)
    const following = this.words[at + 1]
    return (
      token === undefined ||
      isCommentMark(token) ||
      (token.kind === "keyword" && typeEnds.has(word)) ||
      (word === "GENERATED" && this.word(at + 1) === "ALWAYS") ||
      (word === "CHARACTER" && this.word(at + 1) === "SET") ||
      (word === "COMMENT" && following?.kind === "string")
    )
  }

  private isTextOption(at: number, end: number): boolean {
    const token = this.words[at]
    if (token !== undefined && isCommentMark(token)) {
      return this.words.slice(at, end).some(({ text }) => /^compressed$/i.test(text))
    }
    return this.word(at) === "COLLATE" || this.word(at) === "CHARACTER"
  }

  /** The index after the clause of a column that starts at `at`. */
  private afterClause(at: number): number {
    switch (this.word(at)) {
      case "CONSTRAINT":
      case "COLLATE":
        return at + 2
      case "CHARACTER":
        return at + 3
      case "NOT":
        return this.afterConflict(at + 2)
      case "NULL":
        return this.afterConflict(at + 1)
      case "DEFAULT":
        return this.afterValue(at + 1)
      case "PRIMARY": {
        const order = this.word(at + 2)
        const end = this.afterConflict(at + (order === "ASC" || order === "DESC" ? 3 : 2))
        return this.word(end) === "AUTOINCREMENT" ? end + 1 : end
      }
      case "UNIQUE":
        return this.afterConflict(at + (this.word(at + 1) === "KEY" ? 2 : 1))
      case "CHECK":
        return this.afterConflict(this.afterGroup(at + 1))
      case "REFERENCES":
        return this.afterReference(at + 1)
      case "GENERATED":
        return this.afterComputed(at + 2)
      case "AS":
        return this.afterComputed(at)
      default:
        return this.next(at)
    }
  }

  /** After `ON CONFLICT ...`, if it is there. */
  private afterConflict(at: number): number {
    return this.word(at) === "ON" && this.word(at + 1) === "CONFLICT" ? at + 3 : at
  }

  /** After the value of a default, which is one piece: a literal, a name, a call or a group. */
  private afterValue(from: number): number {
    let at = from
    while (this.words[at]?.kind === "operator") {
      at++
    }
    if (this.word(at) !== "" || this.words[at]?.kind === "quoted-identifier") {
      while (this.is(at + 1, ".")) {
        at += 2
      }
      // `now(3)`, `_utf8mb4'a'`, `DATE '2026-01-01'`.
      const end = this.afterGroup(at + 1)
      return this.words[end]?.kind === "string" ? end + 1 : end
    }
    return this.next(at)
  }

  /** After `AS (...) STORED` or `AS ROW START`. */
  private afterComputed(at: number): number {
    const end = this.next(at + 1)
    const word = this.word(end)
    return ["STORED", "VIRTUAL", "PERSISTENT", "START", "END"].includes(word) ? end + 1 : end
  }

  /** After the table and the columns of `REFERENCES`, and what happens to the reference. */
  private afterReference(from: number): number {
    let at = this.afterGroup(from + (this.is(from + 1, ".") ? 3 : 1))
    for (;;) {
      const word = this.word(at)
      if (word === "MATCH" || word === "INITIALLY") {
        at += 2
      } else if (word === "ON" && this.word(at + 1) !== "CONFLICT") {
        // The actions of two words are `SET NULL`, `SET DEFAULT` and `NO ACTION`.
        at += this.word(at + 2) === "SET" || this.word(at + 2) === "NO" ? 4 : 3
      } else if (word === "DEFERRABLE") {
        at++
      } else if (word === "NOT" && this.word(at + 1) === "DEFERRABLE") {
        at += 2
      } else {
        return at
      }
    }
  }
}

/** Reads a `CREATE TABLE`. Null for anything else, and for one without a list of columns. */
export function readTableStatement(sql: string, dialect: Dialect): TableStatement | null {
  return new Reader(sql, dialect).read()
}

/** Whether two characters are read as a part of the same token without a space between them. */
function touches(before: string, after: string): boolean {
  return /[\w$\u0080-\uffff]/.test(before)
    ? /[\w$"'`\u0080-\uffff]/.test(after)
    : /["'`]/.test(before) && before === after
}

/** The text between two offsets with its edits, which do not overlap. */
function write(sql: string, start: number, end: number, edits: readonly Edit[]): string {
  let text = ""
  let at = start
  const add = (piece: string) => {
    text += touches(text.slice(-1), piece.charAt(0)) ? ` ${piece}` : piece
  }
  // Edits at the same place stay in their order.
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    if (edit.start > at) {
      add(sql.slice(at, edit.start))
    }
    add(edit.text)
    at = Math.max(at, edit.end)
  }
  add(sql.slice(at, end))
  return text
}

/** The index of the nearest token that is neither a blank nor a comment, from `at` on. */
function wordFrom(tokens: readonly Token[], at: number, step: 1 | -1): number {
  let index = at
  for (;;) {
    const token = tokens[index]
    if (token === undefined || (token.kind !== "whitespace" && !isComment(token))) {
      return index
    }
    index += step
  }
}

/**
 * The index of the `CONSTRAINT` that is right before a clause, when it names nothing else. -1 without
 * one: a clause that shares its name leaves it to the other.
 */
function ownNameOf({ tokens, constraints }: TableStatement, start: number): number {
  const name = wordFrom(tokens, tokenAfter(tokens, start) - 1, -1)
  const index = wordFrom(tokens, name - 1, -1)
  const token = tokens[index]
  if (token?.kind !== "keyword" || token.text.toUpperCase() !== "CONSTRAINT") {
    return -1
  }
  return constraints.some((one) => one.nameStart === token.start && one.start !== start)
    ? -1
    : index
}

/** Removes a clause with its name and the blank before it. */
function withoutClause(table: TableStatement, start: number, end: number): Edit {
  const { tokens } = table
  const named = ownNameOf(table, start)
  const first = named === -1 ? tokenAfter(tokens, start) : named
  const blank = tokens[first - 1]
  // The line break that ends a comment stays.
  const isFree = blank?.kind === "whitespace" && tokens[first - 2]?.kind !== "line-comment"
  const from = isFree ? blank.start : (tokens[first]?.start ?? start)
  return { start: from, end, text: "" }
}

/** The edits of a column, in the order in which what is added is written. */
function editsOf(
  table: TableStatement,
  column: ColumnPart,
  replacement: ColumnReplacement,
): readonly Edit[] {
  const { sql } = table
  const { namePlace, type, textOptions, nullability, defaultValue, room } = column
  const { nullable } = replacement
  const edits: Edit[] = []
  if (replacement.name !== null) {
    edits.push({ start: namePlace.start, end: namePlace.end, text: replacement.name })
  }
  if (replacement.type !== null) {
    edits.push(
      type === null
        ? { start: namePlace.end, end: namePlace.end, text: ` ${replacement.type}` }
        : { start: type.start, end: type.end, text: replacement.type },
    )
  }
  if (replacement.dropsTextOptions) {
    for (const { start, end } of textOptions) {
      edits.push(withoutClause(table, start, end))
    }
  }
  if (nullable !== null && nullable !== column.nullable) {
    // `NULL` is written: without it, an old server reads a timestamp as `NOT NULL`.
    const text = nullable ? "NULL" : "NOT NULL"
    edits.push(
      nullability === null
        ? { start: room, end: room, text: ` ${text}` }
        : { start: nullability.start, end: nullability.end, text },
    )
  }
  // `DEFAULT NULL` says that there is none, and some servers refuse it after `NOT NULL`.
  const isNull =
    defaultValue !== null && /^null$/i.test(sql.slice(defaultValue.start, defaultValue.end))
  const change = replacement.default ?? (nullable === false && isNull ? { expression: null } : null)
  if (change === null) {
    return edits
  }
  const { expression } = change
  if (defaultValue === null) {
    if (expression !== null) {
      const at = Math.max(room, nullability?.end ?? room)
      edits.push({ start: at, end: at, text: ` DEFAULT ${expression}` })
    }
  } else if (expression === null) {
    const { tokens } = table
    const word = wordFrom(tokens, tokenAfter(tokens, defaultValue.start) - 1, -1)
    edits.push(withoutClause(table, tokens[word]?.start ?? defaultValue.start, defaultValue.end))
  } else {
    edits.push({ start: defaultValue.start, end: defaultValue.end, text: expression })
  }
  return edits
}

/** The definition of a column after a change, from its name on, as `MODIFY COLUMN` takes it. */
export function columnWith(
  table: TableStatement,
  column: ColumnPart,
  replacement: ColumnReplacement,
): string {
  return write(table.sql, column.start, column.end, editsOf(table, column, replacement))
}

/** The statement after a change of a column. */
export function replaceColumn(
  table: TableStatement,
  column: ColumnPart,
  replacement: ColumnReplacement,
): string {
  const { sql } = table
  return write(sql, 0, sql.length, editsOf(table, column, replacement))
}

/** The index of the first token from `at` on that is not a comment or a blank of the same line. */
function afterLine(tokens: readonly Token[], at: number): number {
  let index = at
  for (;;) {
    const token = tokens[index]
    const isOnLine =
      token !== undefined &&
      (isComment(token) || (token.kind === "whitespace" && !hasLineBreak(token)))
    if (!isOnLine) {
      return index
    }
    index++
  }
}

/** The end of the last comment that follows an offset on its line, or the offset. */
function endWithComments(tokens: readonly Token[], offset: number): number {
  const first = tokenAfter(tokens, offset)
  const comments = tokens.slice(first, afterLine(tokens, first)).filter(isComment)
  return comments.at(-1)?.end ?? offset
}

/**
 * Where what follows a comma starts. The comments that end the line of the comma are about what is
 * before it.
 */
function afterComma(tokens: readonly Token[], comma: number): number {
  const end = tokens[afterLine(tokens, comma + 1)]
  if (end !== undefined && hasLineBreak(end)) {
    return end.end
  }
  const next = tokens[comma + 1]
  return (next?.kind === "whitespace" ? next.end : next?.start) ?? 0
}

/** Removes what is between two commas, with one of them and the comments that end its line. */
function withoutItem({ sql, tokens }: TableStatement, start: number, end: number): string {
  const following = tokenAfter(tokens, end)
  const comma = wordFrom(tokens, following, 1)
  if (tokens[comma]?.text === ",") {
    const line = afterLine(tokens, following)
    const rest = hasLineBreak(tokens[line]) ? line + 1 : line
    // The comments on lines of their own, when the comma starts a line below them.
    const kept = tokens.slice(rest, comma).map(({ text }) => text)
    return sql.slice(0, start) + kept.join("") + sql.slice(afterComma(tokens, comma))
  }
  const first = tokenAfter(tokens, start)
  const previous = wordFrom(tokens, first - 1, -1)
  const rest = sql.slice(endWithComments(tokens, end))
  const isLast = tokens[previous]?.text === ","
  const kept = tokens.slice(0, first).filter((_, index) => !isLast || index !== previous)
  while (
    isLast &&
    kept.at(-1)?.kind === "whitespace" &&
    (/^\r?\n/.test(rest) || kept.at(-2)?.kind !== "line-comment")
  ) {
    kept.pop()
  }
  return kept.map(({ text }) => text).join("") + rest
}

/** Removes a column and the constraints written in it. Those of the table that name it stay. */
export function removeColumn(table: TableStatement, column: ColumnPart): string {
  return withoutItem(table, column.start, column.end)
}

/** Removes a constraint, of the table or of a column. */
export function removeConstraint(table: TableStatement, constraint: ConstraintPart): string {
  const { sql, tokens } = table
  const { start, end } = constraint
  const named = ownNameOf(table, start)
  const first = named === -1 ? tokenAfter(tokens, start) : named
  const before = tokens[wordFrom(tokens, first - 1, -1)]?.text
  const after = tokens[wordFrom(tokens, tokenAfter(tokens, end), 1)]?.text
  const isItem =
    constraint.column === null &&
    (before === "," || before === "(") &&
    (after === "," || after === ")")
  return isItem
    ? withoutItem(table, tokens[first]?.start ?? start, end)
    : write(sql, 0, sql.length, [withoutClause(table, start, end)])
}

/** Adds a column or a constraint after another one, on a line of its own when that one has one. */
function withItemAfter(
  { sql, tokens }: TableStatement,
  start: number,
  end: number,
  text: string,
): string {
  const blank = tokens[tokenAfter(tokens, start) - 1]
  const line = blank?.kind === "whitespace" ? /\r?\n[^\n]*$/.exec(blank.text)?.[0] : undefined
  if (line === undefined) {
    return `${sql.slice(0, end)}, ${text}${sql.slice(end)}`
  }
  const comma = afterLine(tokens, tokenAfter(tokens, end))
  if (tokens[comma]?.text === ",") {
    if (!hasLineBreak(tokens[afterLine(tokens, comma + 1)])) {
      return `${sql.slice(0, end)},${line}${text}${sql.slice(end)}`
    }
    const at = afterComma(tokens, comma)
    return `${sql.slice(0, at)}${text},${line}${sql.slice(at)}`
  }
  const at = endWithComments(tokens, end)
  return `${sql.slice(0, end)},${sql.slice(end, at)}${line}${text}${sql.slice(at)}`
}

/** Adds a column after the last one. */
export function addColumn(table: TableStatement, definition: string): string {
  const last = table.columns.at(-1)
  return last === undefined ? table.sql : withItemAfter(table, last.start, last.end, definition)
}

/** Adds a constraint of the table, after all that it has. */
export function addConstraint(table: TableStatement, definition: string): string {
  const column = table.columns.at(-1)
  const constraint = table.constraints.findLast((one) => one.column === null)
  if (constraint === undefined || (column !== undefined && column.end > constraint.end)) {
    return addColumn(table, definition)
  }
  const { start, end, nameStart } = constraint
  return withItemAfter(table, nameStart ?? start, end, definition)
}
