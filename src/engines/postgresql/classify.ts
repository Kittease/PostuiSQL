// Tells what a statement of PostgreSQL does, from its text alone: nothing here knows what a function,
// a view or a prepared statement does when it runs.
import type { Classification, StatementKind, StatementRisk } from "../../core/index.ts"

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

/** Tells what a statement does: see `Dialect.classify`. */
export function classify(words: string[]): Classification {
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

/**
 * Whether the last word opens or closes a part that may contain semicolons, as `Dialect.nesting` says:
 * `CREATE RULE ... DO (a; b)` and `CREATE FUNCTION ... BEGIN ATOMIC a; b; END`. Elsewhere a
 * semicolon always ends the statement, so a forgotten parenthesis does not swallow the next ones.
 */
export function nesting(words: string[], depth: number): number {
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
