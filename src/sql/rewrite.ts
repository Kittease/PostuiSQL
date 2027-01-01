// Filters and sorts a query by editing its text, and reads the filters and the sort back from it.
//
// A filter only removes rows from the result and a sort only reorders them. The WHERE and ORDER BY
// of `SELECT columns FROM table` can be edited in place without breaking that. Any other query, such
// as one with GROUP BY or LIMIT, becomes `SELECT * FROM (<query>) AS q`, and that one is edited.
import type { Dialect } from "../core/dialect.ts"
import { RefusedError } from "../core/errors.ts"
import type { Value } from "../core/result.ts"
import type { FilterOperator } from "../core/type-registry.ts"
import { type Statement, splitStatements } from "./statements.ts"
import { closingQuote, isCommentMark, type Token, tokenize } from "./tokenizer.ts"

export type { FilterOperator } from "../core/type-registry.ts"

/** A condition on one column. */
export interface ColumnCondition {
  readonly kind: "column"
  readonly column: string
  readonly operator: FilterOperator
  /**
   * What to compare with, as the server writes it: one value, at least one for `IN`, none for
   * `IS NULL` and `IS NOT NULL`. `=` and `<>` with null are written `IS NULL` and `IS NOT NULL`.
   */
  readonly values: readonly Value[]
  /**
   * The type of the column. It only makes numbers and booleans nicer to read, as in `id = 42`:
   * without it they are quoted, which means the same. Never set when read back.
   */
  readonly typeOid?: number
}

/** A condition written in SQL, or one that is there but is not a `ColumnCondition`. */
export interface RawCondition {
  readonly kind: "raw"
  readonly sql: string
}

/** One of the conditions of a query, which all have to be true. */
export type Condition = ColumnCondition | RawCondition

/** A sort on one column. */
export interface ColumnSort {
  readonly kind: "column"
  readonly column: string
  readonly descending: boolean
  /**
   * Where nulls go when the query says it. Otherwise the engine decides: for PostgreSQL they are
   * last, or first when descending. Refused when the dialect cannot say it (`ordersNulls`).
   */
  readonly nulls?: "first" | "last"
}

/** A sort written in SQL, such as `lower(name) DESC`. */
export interface RawSort {
  readonly kind: "raw"
  readonly sql: string
}

/** One of the terms of `ORDER BY`. */
export type Sort = ColumnSort | RawSort

/** The conditions and the sort of a query, in the order of its text. */
export interface Filters {
  readonly conditions: readonly Condition[]
  readonly sorts: readonly Sort[]
}

type ClauseName = "conditions" | "sorts"

/** A condition or a sort in the text of a query. */
interface Part {
  /** Its tokens, without the spaces and comments around it. */
  readonly tokens: readonly Token[]
  readonly start: number
  readonly end: number
  /** Offset of what introduces it: `WHERE`, `AND`, `ORDER BY` or a comma. */
  readonly introducedAt: number
}

/** A query whose `WHERE` and `ORDER BY` can be edited. Offsets are those of the whole text. */
interface Query {
  readonly start: number
  readonly end: number
  /** Offset just after `FROM ...`, where a `WHERE` goes. */
  readonly fromEnd: number
  readonly conditions: readonly Part[]
  readonly sorts: readonly Part[]
  /** The query inside `SELECT * FROM (...) AS q`, or null when there is none. */
  readonly inner: string | null
}

/** What `splitClause` found. */
interface Clause {
  /** The tokens of each part. */
  readonly parts: readonly (readonly Token[])[]
  /** The index of the first token after the clause. */
  readonly next: number
  /** True for `a OR b`, which needs parentheses to stand beside another condition. */
  readonly hasOr: boolean
}

/** Why the rows of a statement cannot be filtered, when `readFilters` returns null. */
export const notFilterable =
  "Only the rows of a single query can be filtered or sorted. Select one SELECT statement."

const conditionSeparator = "\n  AND "

/** Reserved words that end an expression, or that cannot be in one outside parentheses. */
const clauseKeywords: ReadonlySet<string> = new Set([
  "except",
  "fetch",
  "for",
  "group",
  "having",
  "intersect",
  "into",
  "limit",
  "offset",
  "order",
  "select",
  "union",
  "where",
  "window",
])

const closers: ReadonlyMap<string, string> = new Map([
  ["(", ")"],
  ["[", "]"],
])

/** The words that can follow `(SELECT ...)` in a query. */
const afterQuery: ReadonlySet<string> = new Set([
  "except",
  "fetch",
  "intersect",
  "limit",
  "offset",
  "order",
  "union",
])

const plainNumber = /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i

const comparisons: ReadonlyMap<string, FilterOperator> = new Map([
  ["=", "="],
  ["<>", "<>"],
  ["!=", "<>"],
  ["<", "<"],
  ["<=", "<="],
  [">", ">"],
  [">=", ">="],
  ["like", "LIKE"],
  ["ilike", "ILIKE"],
])

function isSpaceOrComment(token: Token): boolean {
  return (
    token.kind === "whitespace" || token.kind === "line-comment" || token.kind === "block-comment"
  )
}

function significantTokens(sql: string, dialect: Dialect): Token[] {
  return tokenize(sql, dialect).filter((token) => !isSpaceOrComment(token))
}

function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === "keyword" && token.text.toLowerCase() === word
}

/** Tells whether the token can name a table or a column. */
function isName(token: Token | undefined, dialect: Dialect): boolean {
  if (token?.kind === "keyword") return !dialect.words.isReserved(token.text.toLowerCase())
  return token?.kind === "identifier" || (token?.kind === "quoted-identifier" && token.closed)
}

/** The source text from the first token to the last. */
function textOf(sql: string, tokens: readonly Token[]): string {
  const first = tokens[0]
  const last = tokens[tokens.length - 1]
  return first && last ? sql.slice(first.start, last.end) : ""
}

/** Returns the index after a name such as `public.orders`, or -1. */
function endOfName(tokens: readonly Token[], from: number, dialect: Dialect): number {
  let at = from
  while (isName(tokens[at], dialect)) {
    if (tokens[at + 1]?.text !== ".") return at + 1
    at += 2
  }
  return -1
}

/** Returns the index after a column of a select list, or -1 if it is not `*`, `o.*` or a name. */
function endOfSelected(tokens: readonly Token[], from: number, dialect: Dialect): number {
  let at = from
  while (isName(tokens[at], dialect) && tokens[at + 1]?.text === ".") at += 2
  return tokens[at]?.text === "*" ? at + 1 : endOfName(tokens, from, dialect)
}

/** Returns the index of the parenthesis that closes the one at `open`, or -1. */
function closingParenthesis(tokens: readonly Token[], open: number): number {
  let depth = 0
  for (let at = open; at < tokens.length; at += 1) {
    const text = tokens[at]?.text
    if (text === "(") depth += 1
    else if (text === ")") depth -= 1
    if (depth === 0) return at
  }
  return -1
}

/** Tells whether a part misses something that what comes next would be taken for. */
function isUnfinished(part: readonly Token[]): boolean {
  const last = part[part.length - 1]
  // After a dot, `AND` would be a name.
  return !last || last.text === "." || isWord(last, "or") || isWord(part[0], "or")
}

/**
 * Reads conditions separated by `AND`, or sorts separated by commas, until the next clause or the
 * end. Returns null when a part is empty or unfinished: adding to it would change its meaning.
 */
function splitClause(
  tokens: readonly Token[],
  from: number,
  name: ClauseName,
  dialect: Dialect,
): Clause | null {
  const parts: (readonly Token[])[] = []
  // What closes each part being read: a parenthesis, a bracket, or the END of a CASE.
  const open: string[] = []
  // The AND of `a BETWEEN 1 AND 2` does not separate conditions.
  let betweens = 0
  let hasOr = false
  let start = from
  let at = from
  for (; at < tokens.length; at += 1) {
    const token = tokens[at] as Token
    if (!token.closed) return null
    const text = token.text.toLowerCase()
    const isKeyword = token.kind === "keyword"
    const closer = isKeyword && text === "case" ? "end" : closers.get(text)
    if (closer !== undefined) {
      open.push(closer)
      continue
    }
    if (text === ")" || text === "]" || (isKeyword && text === "end")) {
      if (open.pop() !== text) return null
      continue
    }
    if (text === ";") return null
    if (open.length > 0) continue
    if (isKeyword && clauseKeywords.has(text)) break
    if (name === "sorts") {
      if (text !== ",") continue
    } else {
      if (text === ",") return null
      const isOperator = isKeyword || token.kind === "operator"
      if (isOperator && dialect.words.looserThanAnd.has(text)) hasOr = true
      if (!isKeyword) continue
      if (text === "or") hasOr = true
      if (text === "between") betweens += 1
      if (text !== "and") continue
      if (betweens > 0) {
        betweens -= 1
        continue
      }
    }
    parts.push(tokens.slice(start, at))
    start = at + 1
  }
  if (open.length > 0 || betweens > 0) return null
  parts.push(tokens.slice(start, at))
  if (parts.some(isUnfinished)) return null
  // AND binds tighter than OR and its like, so `a AND b OR c` is one condition.
  return { parts: hasOr ? [tokens.slice(from, at)] : parts, next: at, hasOr }
}

/** Tells whether a condition is `(a OR b)`, with any number of parentheses. */
function isGroup(tokens: readonly Token[], dialect: Dialect): boolean {
  if (tokens[0]?.text !== "(" || closingParenthesis(tokens, 0) !== tokens.length - 1) return false
  const inside = tokens.slice(1, -1)
  const clause = splitClause(inside, 0, "conditions", dialect)
  if (clause === null || clause.next !== inside.length) return false
  return clause.hasOr || isGroup(inside, dialect)
}

/**
 * Writes a condition so that it can stand beside others. A group gets one more pair of parentheses,
 * so that `ungrouped` always gives back what the user had written.
 */
function grouped(condition: string, dialect: Dialect): string {
  const tokens = significantTokens(condition, dialect)
  const needed = splitClause(tokens, 0, "conditions", dialect)?.hasOr || isGroup(tokens, dialect)
  return needed ? `(${condition})` : condition
}

/** Undoes `grouped`. */
function ungrouped(sql: string, tokens: readonly Token[], dialect: Dialect): string {
  const text = textOf(sql, tokens)
  return isGroup(tokens, dialect) ? text.slice(1, -1) : text
}

/** Removes the spaces around a query, but not the line break that ends a comment. */
function trimQuery(sql: string, dialect: Dialect): string {
  const tokens = tokenize(sql, dialect)
  if (tokens[0]?.kind === "whitespace") tokens.shift()
  const isLastSpace = tokens[tokens.length - 1]?.kind === "whitespace"
  if (isLastSpace && tokens[tokens.length - 2]?.kind !== "line-comment") tokens.pop()
  return textOf(sql, tokens)
}

/** Tells whether what is in the parentheses of `FROM (...)` is a query, and not a join. */
function isQuery(sql: string, dialect: Dialect): boolean {
  const statements = splitStatements(sql, dialect)
  if (statements.length !== 1 || statements[0]?.wrappable !== true) return false
  const tokens = significantTokens(sql, dialect)
  if (tokens[0]?.text !== "(") return true
  const next = tokens[closingParenthesis(tokens, 0) + 1]
  return next === undefined || (next.kind === "keyword" && afterQuery.has(next.text.toLowerCase()))
}

/** Returns the only statement of the text, or null when it has no rows that can be filtered. */
function filterable(sql: string, dialect: Dialect): Statement | null {
  const statements = splitStatements(sql, dialect)
  const statement = statements[0]
  return statements.length === 1 && statement?.wrappable ? statement : null
}

/**
 * Tells whether a comment that the server runs starts or ends outside parentheses. A condition that
 * starts in one and ends after it cannot be removed alone.
 */
function hasOuterMark(tokens: readonly Token[]): boolean {
  let depth = 0
  for (const token of tokens) {
    if (token.text === "(") depth += 1
    else if (token.text === ")") depth -= 1
    else if (depth === 0 && isCommentMark(token)) return true
  }
  return false
}

/** Reads a query that can be edited in place. Returns null for any other. */
function parse(sql: string, statement: Statement, dialect: Dialect): Query | null {
  const { start, end } = statement
  const tokens = significantTokens(sql, dialect).filter(
    (token) => token.start >= start && token.end <= end,
  )
  if (!isWord(tokens[0], "select")) return null
  if (hasOuterMark(tokens)) return null

  // Only plain columns: a condition cannot use the name given by `AS`, and a function in the list
  // may be an aggregate or return several rows.
  let at = 1
  for (;;) {
    at = endOfSelected(tokens, at, dialect)
    if (at === -1) return null
    if (tokens[at]?.text !== ",") break
    at += 1
  }
  if (!isWord(tokens[at], "from")) return null
  at += 1

  let inner: string | null = null
  const open = tokens[at]
  if (open?.text === "(") {
    const closeAt = closingParenthesis(tokens, at)
    const close = tokens[closeAt]
    const isWrapper = tokens[1]?.text === "*" && at === 3
    if (!isWrapper || !close || !isWord(tokens[closeAt + 1], "as")) return null
    if (tokens[closeAt + 2]?.text !== "q") return null
    inner = trimQuery(sql.slice(open.end, close.start), dialect)
    if (!isQuery(inner, dialect)) return null
    at = closeAt + 3
  } else {
    if (isWord(open, "only")) at += 1
    at = endOfName(tokens, at, dialect)
    if (at === -1) return null
    if (isWord(tokens[at], "as")) {
      if (!isName(tokens[at + 1], dialect)) return null
      at += 2
    } else if (isName(tokens[at], dialect)) {
      at += 1
    }
  }
  const fromEnd = tokens[at - 1]?.end ?? end

  /** Reads a clause that starts at `at`. Returns null when it cannot be edited. */
  function readClause(name: ClauseName, keywords: readonly string[]): readonly Part[] | null {
    const first = tokens[at]
    if (!first || !isWord(first, keywords[0] ?? "")) return []
    if (keywords.some((keyword, index) => !isWord(tokens[at + index], keyword))) return null
    // What is added goes before this word. Without a space there, one would have to be added, and
    // removing what was added would not give the same text back.
    if (tokens[at - 1]?.end === first.start) return null
    const clause = splitClause(tokens, at + keywords.length, name, dialect)
    if (!clause) return null
    let introducedAt = first.start
    let index = at + keywords.length
    const parts: Part[] = []
    for (const own of clause.parts) {
      const text = { start: own[0]?.start ?? 0, end: own[own.length - 1]?.end ?? 0 }
      parts.push({ tokens: own, start: text.start, end: text.end, introducedAt })
      index += own.length + 1
      introducedAt = tokens[index - 1]?.start ?? end
    }
    at = clause.next
    return parts
  }

  const conditions = readClause("conditions", ["where"])
  const sorts = conditions && readClause("sorts", ["order", "by"])
  if (!conditions || !sorts || at < tokens.length) return null
  // A bare `SELECT * FROM (...) AS q` was written by the user: ours always has a clause.
  if (inner !== null && conditions.length + sorts.length === 0) return null
  return { start, end, fromEnd, conditions, sorts, inner }
}

/** Joins two pieces of SQL, with a space where they would otherwise make one word. */
function glue(left: string, right: string): string {
  const touches = /[\w$\u0080-\uffff'"]$/.test(left) && /^[\w$\u0080-\uffff'":]/.test(right)
  return touches ? `${left} ${right}` : left + right
}

function splice(sql: string, start: number, end: number, text: string): string {
  return glue(glue(sql.slice(0, start), text), sql.slice(end))
}

/** Returns where to cut to remove a word and the spaces before it. */
function startOfGap(sql: string, offset: number, dialect: Dialect): number {
  const before = tokenize(sql, dialect).filter((token) => token.end <= offset)
  const space = before[before.length - 1]
  if (space?.kind !== "whitespace") return offset
  // Without its line break, a comment would take the rest of the line.
  return before[before.length - 2]?.kind === "line-comment" ? offset : space.start
}

function writeColumnCondition(condition: ColumnCondition, dialect: Dialect): string {
  const { operator, values } = condition
  // A pattern is text, whatever the column is.
  const typeOid = operator === "LIKE" || operator === "ILIKE" ? 0 : (condition.typeOid ?? 0)
  const column = dialect.quoteIdentifier(condition.column)
  const literals: string[] = []
  for (const value of values) {
    if (value !== null) literals.push(dialect.literal(value, typeOid, "condition"))
  }
  const hasNull = literals.length < values.length

  if (operator === "IS NULL" || operator === "IS NOT NULL") {
    if (values.length > 0) throw new RefusedError(`${operator} does not take a value.`)
    return `${column} ${operator}`
  }
  if (operator === "IN") {
    if (values.length === 0) throw new RefusedError("IN needs at least one value.")
    if (literals.length === 0) return `${column} IS NULL`
    // NULL in the list would never match.
    const list = `${column} IN (${literals.join(", ")})`
    return hasNull ? `${list} OR ${column} IS NULL` : list
  }
  if (values.length !== 1) throw new RefusedError(`${operator} needs exactly one value.`)
  if (!hasNull) return `${column} ${operator} ${literals.join("")}`
  if (operator === "=") return `${column} IS NULL`
  if (operator === "<>") return `${column} IS NOT NULL`
  throw new RefusedError(`${operator} cannot compare with NULL. Use = or <> instead.`)
}

/** Writes conditions or sorts, without the parentheses that `grouped` adds. */
function writeRaw(sql: string, name: ClauseName, dialect: Dialect): string[] {
  let tokens: readonly Token[] = significantTokens(sql, dialect)
  if (tokens[tokens.length - 1]?.text === ";") tokens = tokens.slice(0, -1)
  while (name === "conditions" && isGroup(tokens, dialect)) tokens = tokens.slice(1, -1)
  const clause = splitClause(tokens, 0, name, dialect)
  if (!clause || clause.next < tokens.length) {
    throw new RefusedError(
      name === "conditions"
        ? "This is not a complete condition. Write only what goes after WHERE, such as total > 10."
        : "This is not a complete sort. Write only what goes after ORDER BY, such as total DESC.",
    )
  }
  if (name === "sorts") return clause.parts.map((part) => textOf(sql, part))
  return clause.parts.map((part) => ungrouped(sql, part, dialect))
}

function writeCondition(condition: Condition, dialect: Dialect): string[] {
  return writeRaw(
    condition.kind === "raw" ? condition.sql : writeColumnCondition(condition, dialect),
    "conditions",
    dialect,
  )
}

function writeSort(sort: Sort, dialect: Dialect): string[] {
  if (sort.kind === "raw") return writeRaw(sort.sql, "sorts", dialect)
  if (sort.nulls !== undefined && !dialect.ordersNulls) {
    throw new RefusedError("This database cannot sort NULL first or last. Sort without it.")
  }
  const direction = sort.descending ? " DESC" : ""
  const nulls = sort.nulls === undefined ? "" : ` NULLS ${sort.nulls.toUpperCase()}`
  return [`${dialect.quoteIdentifier(sort.column)}${direction}${nulls}`]
}

/** Returns the statement of a text whose rows can be filtered, or refuses. */
function requireFilterable(sql: string, dialect: Dialect): Statement {
  const statement = filterable(sql, dialect)
  if (statement) return statement
  throw new RefusedError(notFilterable)
}

/** Appends to a clause. Wraps the query first when it cannot be edited in place. */
function add(sql: string, name: ClauseName, texts: readonly string[], dialect: Dialect): string {
  const statement = requireFilterable(sql, dialect)
  const query = parse(sql, statement, dialect)
  const isCondition = name === "conditions"
  const separator = isCondition ? conditionSeparator : ", "
  const keyword = isCondition ? "\nWHERE " : "\nORDER BY "

  if (!query) {
    const { start, end, text } = statement
    const line = /[\n\r]/.test(text) ? "\n" : ""
    const written =
      isCondition && texts.length > 1 ? texts.map((text) => grouped(text, dialect)) : texts
    const wrapped = `SELECT * FROM (${line}${text}${line}) AS q`
    return splice(sql, start, end, `${wrapped}${keyword}${written.join(separator)}`)
  }

  const parts = query[name]
  const written =
    isCondition && parts.length + texts.length > 1
      ? texts.map((text) => grouped(text, dialect))
      : texts
  const first = parts[0]
  const last = parts[parts.length - 1]
  if (!first || !last) {
    const lastCondition = query.conditions[query.conditions.length - 1]
    const at = isCondition ? query.fromEnd : (lastCondition?.end ?? query.fromEnd)
    return splice(sql, at, at, `${keyword}${written.join(separator)}`)
  }
  const added = splice(sql, last.end, last.end, `${separator}${written.join(separator)}`)
  if (!isCondition || parts.length > 1) return added
  return splice(added, first.start, first.end, grouped(textOf(sql, first.tokens), dialect))
}

/** Finds a condition or a sort, by its index in what `readFilters` returns. */
function find(
  sql: string,
  name: ClauseName,
  index: number,
  dialect: Dialect,
): { query: Query; part: Part } {
  const query = parse(sql, requireFilterable(sql, dialect), dialect)
  const part = query?.[name][index]
  if (!query || !part) throw new RangeError(`The query has no ${name}[${index}].`)
  return { query, part }
}

function replace(
  sql: string,
  name: ClauseName,
  index: number,
  texts: readonly string[],
  dialect: Dialect,
): string {
  const { query, part } = find(sql, name, index, dialect)
  if (name === "sorts") return splice(sql, part.start, part.end, texts.join(", "))
  const isAlone = query.conditions.length + texts.length === 2
  const written = isAlone ? texts : texts.map((text) => grouped(text, dialect))
  return splice(sql, part.start, part.end, written.join(conditionSeparator))
}

function remove(sql: string, name: ClauseName, index: number, dialect: Dialect): string {
  const { query, part } = find(sql, name, index, dialect)
  const parts = query[name]
  const second = parts[1]
  if (!second && query.inner !== null && query.conditions.length + query.sorts.length === 1) {
    return splice(sql, query.start, query.end, query.inner)
  }
  const removed =
    index === 0 && second
      ? splice(sql, part.start, second.start, "")
      : splice(sql, startOfGap(sql, part.introducedAt, dialect), part.end, "")
  if (name === "sorts" || parts.length !== 2) return removed
  const { part: alone } = find(removed, name, 0, dialect)
  return splice(removed, alone.start, alone.end, ungrouped(removed, alone.tokens, dialect))
}

/** Returns the name a token stands for, or null for one with a prefix, such as `U&"..."`. */
function readName(token: Token | undefined, dialect: Dialect): string | null {
  if (!token) return null
  const { kind, text } = token
  if (kind !== "quoted-identifier") return dialect.foldIdentifier(text)
  const quote = text.charAt(0)
  const closing = closingQuote(quote)
  if (!text.endsWith(closing)) return null
  const name = text.slice(1, -1)
  return quote === closing ? name.replaceAll(quote + quote, quote) : name
}

/**
 * Reads a string whose value is certain: `'a'`, or one with backslashes, such as `E'a'`, when they
 * only escape a backslash or the quote.
 */
function readString(text: string, dialect: Dialect): string | null {
  const { stringStart, hasEscapes } = dialect.lexical
  stringStart.lastIndex = 0
  if (!stringStart.test(text)) return null
  const opening = text.slice(0, stringStart.lastIndex)
  const quote = opening.slice(-1)
  const content = text.slice(opening.length, -1)
  if (!hasEscapes(opening)) {
    // A prefix gives the text another meaning, as in `B'101'`.
    return opening === quote ? content.replaceAll(quote + quote, quote) : null
  }
  let value = ""
  for (let at = 0; at < content.length; at += 1) {
    const character = content.charAt(at)
    if (character === "\\" || character === quote) {
      // What it escapes: a quote is doubled, or it would end the string.
      at += 1
      const escaped = content.charAt(at)
      if (escaped !== "\\" && escaped !== quote) return null
    }
    value += content.charAt(at)
  }
  return value
}

/** Reads a constant at `at`. Returns null for anything else, NULL included. */
function readValue(
  tokens: readonly Token[],
  at: number,
  dialect: Dialect,
): { value: string; next: number } | null {
  const token = tokens[at]
  if (!token) return null
  const [no, yes] = dialect.booleans
  if (isWord(token, "true")) return { value: yes, next: at + 1 }
  if (isWord(token, "false")) return { value: no, next: at + 1 }
  if (token.kind === "string") {
    const value = readString(token.text, dialect)
    return value === null ? null : { value, next: at + 1 }
  }
  const isNegative = token.text === "-"
  const number = isNegative ? tokens[at + 1] : token
  if (number?.kind !== "number" || !plainNumber.test(number.text)) return null
  return {
    value: isNegative ? `-${number.text}` : number.text,
    next: isNegative ? at + 2 : at + 1,
  }
}

function readColumnCondition(tokens: readonly Token[], dialect: Dialect): ColumnCondition | null {
  const at = endOfName(tokens, 0, dialect)
  const column = at === -1 ? null : readName(tokens[at - 1], dialect)
  if (column === null) return null

  function condition(operator: FilterOperator, values: readonly Value[]): ColumnCondition {
    return { kind: "column", column: column ?? "", operator, values }
  }

  if (isWord(tokens[at], "is")) {
    const isNot = isWord(tokens[at + 1], "not")
    const nullAt = isNot ? at + 2 : at + 1
    if (!isWord(tokens[nullAt], "null") || nullAt !== tokens.length - 1) return null
    return condition(isNot ? "IS NOT NULL" : "IS NULL", [])
  }

  if (isWord(tokens[at], "in")) {
    if (tokens[at + 1]?.text !== "(") return null
    const values: Value[] = []
    let next = at + 2
    for (;;) {
      const found = readValue(tokens, next, dialect)
      if (!found) return null
      values.push(found.value)
      next = found.next + 1
      const separator = tokens[found.next]?.text
      if (separator === ")") return next === tokens.length ? condition("IN", values) : null
      if (separator !== ",") return null
    }
  }

  const operator = comparisons.get(tokens[at]?.text.toLowerCase() ?? "")
  const found = readValue(tokens, at + 1, dialect)
  if (operator === undefined || found?.next !== tokens.length) return null
  return condition(operator, [found.value])
}

function readSort(sql: string, tokens: readonly Token[], dialect: Dialect): Sort {
  const raw: RawSort = { kind: "raw", sql: textOf(sql, tokens) }
  let at = endOfName(tokens, 0, dialect)
  const column = at === -1 ? null : readName(tokens[at - 1], dialect)
  if (column === null) return raw
  const descending = isWord(tokens[at], "desc")
  if (descending || isWord(tokens[at], "asc")) at += 1
  if (at === tokens.length) return { kind: "column", column, descending }
  if (!dialect.ordersNulls) return raw
  const isFirst = isWord(tokens[at + 1], "first")
  if (!isWord(tokens[at], "nulls") || !(isFirst || isWord(tokens[at + 1], "last"))) return raw
  if (at + 2 !== tokens.length) return raw
  return { kind: "column", column, descending, nulls: isFirst ? "first" : "last" }
}

/**
 * Reads the conditions and the sort of a query, whether the functions below wrote them or the user
 * did. Both are empty for a query that is not wrapped yet, such as one with `GROUP BY`: its own
 * clauses are not filters on its result.
 *
 * Like every function here it takes a text with exactly one statement, and leaves the semicolon and
 * the comments around it alone.
 *
 * @returns null when the text is not a query whose rows can be filtered. The functions that change
 * the text throw a `RefusedError` for it.
 */
export function readFilters(sql: string, dialect: Dialect): Filters | null {
  const statement = filterable(sql, dialect)
  if (!statement) return null
  const query = parse(sql, statement, dialect)
  if (!query) return { conditions: [], sorts: [] }
  const isAlone = query.conditions.length === 1
  return {
    conditions: query.conditions.map(
      ({ tokens }) =>
        readColumnCondition(tokens, dialect) ?? {
          kind: "raw",
          sql: textOf(sql, !isAlone && isGroup(tokens, dialect) ? tokens.slice(1, -1) : tokens),
        },
    ),
    sorts: query.sorts.map(({ tokens }) => readSort(sql, tokens, dialect)),
  }
}

/**
 * The text of each condition that `readFilters` returns, in the same order, as the query has it.
 * Like a raw condition, it is without the parentheses that only keep it apart from the others.
 */
export function conditionTexts(sql: string, dialect: Dialect): readonly string[] {
  const statement = filterable(sql, dialect)
  const conditions = (statement && parse(sql, statement, dialect)?.conditions) ?? []
  const isAlone = conditions.length === 1
  return conditions.map(({ tokens }) =>
    isAlone ? textOf(sql, tokens) : ungrouped(sql, tokens, dialect),
  )
}

/**
 * The text of a condition, as the functions below write it on its own. Throws a `RefusedError` for
 * one that they refuse.
 */
export function conditionText(condition: Condition, dialect: Dialect): string {
  const texts = writeCondition(condition, dialect)
  return (texts.length > 1 ? texts.map((text) => grouped(text, dialect)) : texts).join(" AND ")
}

/**
 * Adds a condition after the others. Removing it gives back the exact text there was.
 *
 * A raw condition such as `a AND b` counts as two. Throws a `RefusedError` when a raw condition is
 * incomplete or holds more than a condition, and when an operator does not get the values it needs.
 */
export function addCondition(sql: string, condition: Condition, dialect: Dialect): string {
  return add(sql, "conditions", writeCondition(condition, dialect), dialect)
}

/** Replaces a condition, by its index in what `readFilters` returns. */
export function replaceCondition(
  sql: string,
  index: number,
  condition: Condition,
  dialect: Dialect,
): string {
  return replace(sql, "conditions", index, writeCondition(condition, dialect), dialect)
}

/** Removes a condition, by its index. A wrapped query without filters nor sort is unwrapped. */
export function removeCondition(sql: string, index: number, dialect: Dialect): string {
  return remove(sql, "conditions", index, dialect)
}

/** Adds a sort after the others, which stay more important. */
export function addSort(sql: string, sort: Sort, dialect: Dialect): string {
  return add(sql, "sorts", writeSort(sort, dialect), dialect)
}

/** Replaces a sort, by its index in what `readFilters` returns. */
export function replaceSort(sql: string, index: number, sort: Sort, dialect: Dialect): string {
  return replace(sql, "sorts", index, writeSort(sort, dialect), dialect)
}

/** Removes a sort, by its index. A wrapped query without filters nor sort is unwrapped. */
export function removeSort(sql: string, index: number, dialect: Dialect): string {
  return remove(sql, "sorts", index, dialect)
}

/**
 * Removes every condition and every sort that `readFilters` returns, those of the user included. A
 * text without any is returned as it is.
 */
export function clearFilters(sql: string, dialect: Dialect): string {
  const filters = readFilters(sql, dialect)
  let cleared = sql
  // From the last to the first, the reverse of how they were added.
  for (let index = (filters?.sorts.length ?? 0) - 1; index >= 0; index -= 1) {
    cleared = removeSort(cleared, index, dialect)
  }
  for (let index = (filters?.conditions.length ?? 0) - 1; index >= 0; index -= 1) {
    cleared = removeCondition(cleared, index, dialect)
  }
  return cleared
}
