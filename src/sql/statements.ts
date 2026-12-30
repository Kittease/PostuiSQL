// Splits SQL into statements and tells what each one does, from its text alone: nothing here knows
// what a function, a view or a prepared statement does when it runs.
import { type Token, tokenize } from "./tokenizer.ts"

/**
 * What a statement is.
 *
 * - `select`: `SELECT`, `VALUES`, `TABLE`, with or without `WITH` or parentheses.
 * - `insert`, `update`, `delete`: with or without `WITH`.
 * - `ddl`: whatever changes the schema or its rights, and `TRUNCATE`.
 * - `transaction`: `BEGIN`, `COMMIT`, `SAVEPOINT`... but not `SET TRANSACTION`.
 * - `set`: `SET` and `RESET` in all their forms.
 * - `other`: the rest, such as `EXPLAIN`, `MERGE`, `COPY`, `CALL`, `DO`, `SHOW`.
 */
export type StatementKind =
  "select" | "insert" | "update" | "delete" | "ddl" | "transaction" | "set" | "other"

/** A reason to ask before running. `drop` includes `ALTER TABLE ... DROP COLUMN`. */
export type StatementRisk = "update-without-where" | "delete-without-where" | "drop" | "truncate"

/** What the text of a statement tells about it. */
export interface Classification {
  kind: StatementKind
  /** True when it can run as `SELECT * FROM (<text>) AS q` and still mean the same. */
  wrappable: boolean
  /**
   * True when the text shows that it changes data or the schema, or locks rows. False is not a
   * promise: `SELECT f()`, `CALL`, `DO` and `EXECUTE` may write. Only a read-only transaction on
   * the server prevents that.
   */
  writes: boolean
  /** Each risk once, in the order of the text. */
  risks: StatementRisk[]
}

/** One statement of a longer text. Offsets are those of that text. */
export interface Statement extends Classification {
  /** The statement without its semicolon, nor the spaces and comments around it. */
  text: string
  /** Offset of the first character of `text`. */
  start: number
  /** Offset just after the last character of `text`. */
  end: number
  /** Offset just after the semicolon, or `end` when there is none. */
  stop: number
}

const ddlCommands: ReadonlySet<string> = new Set([
  "comment",
  "grant",
  "import",
  "reassign",
  "refresh",
  "revoke",
  "security",
])

const transactionCommands: ReadonlySet<string> = new Set([
  "abort",
  "begin",
  "commit",
  "end",
  "release",
  "rollback",
  "savepoint",
  "start",
])

/** What `ALTER TABLE` can drop without losing data. */
const harmlessDrops: ReadonlySet<string> = new Set([
  "constraint",
  "default",
  "expression",
  "identity",
  "not",
])

const falseValues: ReadonlySet<string> = new Set(["0", "false", "off", "'0'", "'false'", "'off'"])

// The functions below read a statement as `words`: its tokens in lower case, without spaces and
// comments. A quoted name or a string keeps its quotes, so it is never mistaken for syntax.

/** Tells whether the word is a name: `t.where`, or the label in `1 AS where`. */
function isNameAt(words: string[], index: number): boolean {
  const previous = words[index - 1]
  return previous === "." || previous === "as"
}

/** Returns the index of the first `word` that is syntax and outside parentheses, or -1. */
function indexOfClause(words: string[], word: string): number {
  let depth = 0
  return words.findIndex((candidate, index) => {
    if (candidate === "(") depth += 1
    else if (candidate === ")") depth -= 1
    return depth === 0 && candidate === word && !isNameAt(words, index)
  })
}

/** Returns the index of the parenthesis that closes the one at `open`, or the end. */
function closingParenthesis(words: string[], open: number): number {
  let depth = 0
  for (let index = open; index < words.length; index += 1) {
    if (words[index] === "(") depth += 1
    else if (words[index] === ")") depth -= 1
    if (depth === 0) return index
  }
  return words.length
}

/** Returns the index after the first `word` from `from` on, or the end. */
function indexAfter(words: string[], word: string, from: number): number {
  const index = words.indexOf(word, from)
  return index === -1 ? words.length : index + 1
}

/** Tells whether a query has `FOR UPDATE`, `FOR SHARE` or alike, even in a sub-select. */
function locksRows(words: string[]): boolean {
  return words.some((word, index) => {
    if (word !== "for" || isNameAt(words, index)) return false
    const next = words[index + 1]
    if (next === "update" || next === "share") return true
    return (next === "no" || next === "key") && /^(?:key|share)$/.test(words[index + 2] ?? "")
  })
}

function classification(
  kind: StatementKind,
  writes: boolean,
  risks: StatementRisk[] = [],
): Classification {
  return { kind, wrappable: false, writes, risks }
}

function classifyWith(words: string[]): Classification {
  const queries: Classification[] = []
  let at = 1
  // `recursive` can also be the name of the first query.
  if (words[1] === "recursive" && words[2] !== "as" && words[2] !== "(") at = 2
  while (at < words.length) {
    // The name comes first and may be any word, even `delete`.
    at += 1
    if (words[at] === "(") at = closingParenthesis(words, at) + 1
    const open = indexAfter(words, "(", at)
    const close = closingParenthesis(words, open - 1)
    queries.push(classify(words.slice(open, close)))
    at = close + 1
    if (words[at] === "search") at = indexAfter(words, "set", at) + 1
    if (words[at] === "cycle") at = indexAfter(words, "using", at) + 1
    if (words[at] !== ",") break
    at += 1
  }
  const main = classify(words.slice(at))
  const writes = queries.some((query) => query.writes)
  return {
    kind: main.kind,
    wrappable: main.wrappable && !writes,
    writes: main.writes || writes,
    risks: [...queries, main].flatMap((query) => query.risks),
  }
}

function classifyExplain(words: string[]): Classification {
  let runs = false
  let at = 1
  if (words[1] === "(") {
    at = closingParenthesis(words, 1) + 1
    runs = words
      .slice(0, at)
      .some(
        (word, index) =>
          /^analy[sz]e$/.test(word) &&
          /^[(,]$/.test(words[index - 1] ?? "") &&
          !falseValues.has(words[index + 1] ?? ""),
      )
  } else {
    while (/^(?:analy[sz]e|verbose)$/.test(words[at] ?? "")) {
      if (words[at] !== "verbose") runs = true
      at += 1
    }
  }
  if (!runs) return classification("other", false)
  const explained = classify(words.slice(at))
  return classification("other", explained.writes, explained.risks)
}

function classify(words: string[]): Classification {
  const first = words[0] ?? ""
  switch (first) {
    case "(": {
      // `(SELECT 1) UNION (SELECT 2)`: what comes first says what it is.
      let at = 1
      while (words[at] === "(") at += 1
      return classify(words.slice(at))
    }
    case "with":
      return classifyWith(words)
    case "select":
    case "values":
    case "table": {
      // INTO is reserved and no INSERT can be inside a query, so this is SELECT INTO.
      const createsTable = words.some((word, index) => word === "into" && !isNameAt(words, index))
      const writes = createsTable || locksRows(words)
      return { kind: "select", wrappable: !writes, writes, risks: [] }
    }
    case "insert":
      return classification("insert", true)
    case "update":
    case "delete": {
      const filtered = indexOfClause(words, "where") !== -1
      return classification(first, true, filtered ? [] : [`${first}-without-where`])
    }
    case "merge":
      return classification("other", true)
    case "drop":
    case "truncate":
      return classification("ddl", true, [first])
    case "alter": {
      const isTable = words[1] === "table" || (words[1] === "foreign" && words[2] === "table")
      const dropsColumn = words.some(
        (word, index) =>
          word === "drop" &&
          !isNameAt(words, index) &&
          // In parentheses it is about options: `OPTIONS (DROP user)`.
          words[index - 1] !== "(" &&
          !harmlessDrops.has(words[index + 1] ?? ""),
      )
      return classification("ddl", true, isTable && dropsColumn ? ["drop"] : [])
    }
    case "create": {
      // CREATE TABLE ... AS WITH moved AS (DELETE ...) SELECT ...
      const as = words.slice(1, 4).includes("table") ? indexOfClause(words, "as") : -1
      return classification("ddl", true, as === -1 ? [] : classify(words.slice(as + 1)).risks)
    }
    case "explain":
      return classifyExplain(words)
    case "copy": {
      if (words[1] !== "(") return classification("other", indexOfClause(words, "from") !== -1)
      const copied = classify(words.slice(2, closingParenthesis(words, 1)))
      return classification("other", copied.writes, copied.risks)
    }
    case "declare":
      return classification("other", locksRows(words))
    case "set":
    case "reset":
      return classification("set", false)
    case "prepare":
      // `PREPARE transaction AS SELECT 1` prepares a statement of that name.
      return words[1] === "transaction" && words[2] !== "as" && words[2] !== "("
        ? classification("transaction", false)
        : classification("other", false)
    default:
      if (ddlCommands.has(first)) return classification("ddl", true)
      if (transactionCommands.has(first)) return classification("transaction", false)
      return classification("other", false)
  }
}

/** Tells whether every string, quoted name, comment and parenthesis is closed. */
function isComplete(tokens: Token[]): boolean {
  let depth = 0
  for (const token of tokens) {
    if (!token.closed) return false
    if (token.text === "(") depth += 1
    else if (token.text === ")") depth -= 1
    if (depth < 0) return false
  }
  return depth === 0
}

/**
 * Tells whether the last word opens (1) or closes (-1) a part that may contain semicolons:
 * `CREATE RULE ... DO (a; b)` and `CREATE FUNCTION ... BEGIN ATOMIC a; b; END`. Elsewhere a
 * semicolon always ends the statement, so a forgotten parenthesis does not swallow the next ones.
 */
function nesting(words: string[], depth: number): number {
  if (words[0] !== "create") return 0
  const created = words[1] === "or" ? words[3] : words[1]
  const last = words.length - 1
  const word = words[last]
  if (created === "rule") return word === "(" ? 1 : word === ")" ? -1 : 0
  if (created !== "function" && created !== "procedure") return 0
  if (isNameAt(words, last)) return 0
  if (depth === 0) return word === "atomic" && words[last - 1] === "begin" ? 1 : 0
  // CASE ends with END too.
  return word === "case" ? 1 : word === "end" ? -1 : 0
}

/** Splits SQL into its statements. What holds only spaces and comments is not a statement. */
export function splitStatements(sql: string): Statement[] {
  const statements: Statement[] = []
  // Those of the current statement, from its first word on.
  let tokens: Token[] = []
  let words: string[] = []
  // How many of `tokens` there are up to the last word: spaces and comments may follow it.
  let length = 0
  let depth = 0

  function finish(semicolon?: Token): void {
    const own = tokens.slice(0, length)
    const first = own[0]
    const last = own[length - 1]
    if (first && last) {
      const found = classify(words)
      statements.push({
        ...found,
        // Wrapping `SELECT 1) AS a, (SELECT 2` would turn an error into another query.
        wrappable: found.wrappable && isComplete(own),
        risks: [...new Set(found.risks)],
        text: sql.slice(first.start, last.end),
        start: first.start,
        end: last.end,
        stop: semicolon?.end ?? last.end,
      })
    }
    tokens = []
    words = []
    length = 0
    depth = 0
  }

  for (const token of tokenize(sql)) {
    if (token.text === ";" && depth <= 0) {
      finish(token)
      continue
    }
    const isWord =
      token.kind !== "whitespace" && token.kind !== "line-comment" && token.kind !== "block-comment"
    if (!isWord && words.length === 0) continue
    tokens.push(token)
    if (!isWord) continue
    length = tokens.length
    words.push(token.text.toLowerCase())
    depth += nesting(words, depth)
  }
  finish()
  return statements
}

/**
 * Returns the statement to run when the cursor is at `offset`, or undefined when there is none.
 *
 * Between two statements it is the next one, whose leading comments the cursor may be on, except
 * on the line where the previous one ends. After the last statement it is the last one.
 */
export function statementAt(sql: string, offset: number): Statement | undefined {
  const statements = splitStatements(sql)
  const next = statements.findIndex((statement) => statement.start > offset)
  const previous = statements[next === -1 ? statements.length - 1 : next - 1]
  if (next === -1 || !previous) return previous ?? statements[next]
  const isAfter = /[\n\r]/.test(sql.slice(previous.stop, offset))
  return isAfter ? statements[next] : previous
}
