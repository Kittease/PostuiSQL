// Tells what a statement of SQLite does, from its text alone.
import type { Classification, StatementKind, StatementRisk } from "../../core/index.ts"
import { classifyPragma } from "./pragmas.ts"

const transactionCommands: ReadonlySet<string> = new Set([
  "begin",
  "commit",
  "end",
  "release",
  "rollback",
  "savepoint",
])

/**
 * What writes without being about rows or the schema: `ATTACH` creates a file that is missing,
 * `VACUUM INTO` writes another one, `ANALYZE` fills a table of its own.
 */
const writingCommands: ReadonlySet<string> = new Set(["analyze", "attach", "reindex", "vacuum"])

/** What can follow the queries of `WITH`. */
const afterWith: ReadonlySet<string> = new Set([
  "delete",
  "insert",
  "replace",
  "select",
  "update",
  "values",
])

/** What `ALTER TABLE` can drop without losing data. */
const harmlessDrops: ReadonlySet<string> = new Set(["constraint", "not"])

function classification(
  kind: StatementKind,
  writes: boolean,
  risks: StatementRisk[] = [],
): Classification {
  return { kind, wrappable: false, writes, risks }
}

/** Tells whether the statement has a `WHERE` of its own, outside parentheses. */
function isFiltered(words: string[]): boolean {
  let depth = 0
  return words.some((word) => {
    if (word === "(") depth += 1
    else if (word === ")") depth -= 1
    return depth === 0 && word === "where"
  })
}

/**
 * The index of the statement that follows the queries of `WITH`, or the end. A query can have the
 * name of a command, as in `WITH replace AS (...)`, but only the statement comes after a parenthesis.
 */
function indexAfterWith(words: string[]): number {
  let depth = 0
  for (let at = 1; at < words.length; at += 1) {
    const word = words[at] ?? ""
    if (word === "(") depth += 1
    else if (word === ")") depth -= 1
    else if (depth === 0 && words[at - 1] === ")" && afterWith.has(word)) return at
  }
  return words.length
}

/** Tells what a statement does: see `Dialect.classify`. */
export function classify(words: string[]): Classification {
  const first = words[0] ?? ""
  // `INSERT OR REPLACE`, `UPDATE OR REPLACE`.
  const replaces: StatementRisk[] = words[1] === "or" && words[2] === "replace" ? ["replace"] : []
  switch (first) {
    case "with":
      // Its queries only read: SQLite has no INSERT, UPDATE or DELETE there.
      return classify(words.slice(indexAfterWith(words)))
    case "select":
    case "values":
      return { kind: "select", wrappable: true, writes: false, risks: [] }
    case "insert":
      return classification("insert", true, replaces)
    case "replace":
      return classification("insert", true, ["replace"])
    case "update":
    case "delete":
      return classification(
        first,
        true,
        isFiltered(words) ? replaces : [`${first}-without-where`, ...replaces],
      )
    case "create":
      return classification("ddl", true)
    case "drop":
      return classification("ddl", true, ["drop"])
    case "alter": {
      // COLUMN is optional: `ALTER TABLE orders DROP note`.
      const dropsColumn = words.some(
        (word, index) =>
          word === "drop" && words[index - 1] !== "." && !harmlessDrops.has(words[index + 1] ?? ""),
      )
      return classification("ddl", true, dropsColumn ? ["drop"] : [])
    }
    case "pragma":
      return classifyPragma(words)
    case "explain": {
      const at = words[1] === "query" && words[2] === "plan" ? 3 : 1
      // SQLite applies many settings when it reads the statement, so EXPLAIN does not stop them.
      return words[at] === "pragma"
        ? classifyPragma(words.slice(at))
        : classification("other", false)
    }
    default:
      if (transactionCommands.has(first)) return classification("transaction", false)
      return classification("other", writingCommands.has(first))
  }
}

/** The index of `TRIGGER` in the statement that creates one, or -1. */
function triggerAt(words: string[]): number {
  let at = 0
  if (words[0] === "explain") at = words[1] === "query" && words[2] === "plan" ? 3 : 1
  if (words[at] !== "create") return -1
  at += words[at + 1] === "temp" || words[at + 1] === "temporary" ? 2 : 1
  return words[at] === "trigger" ? at : -1
}

/**
 * Whether the last word opens or closes the body of a trigger, as `Dialect.nesting` says. The body
 * goes from `BEGIN` to an `END` that follows a semicolon, which that of `CASE` never does. Were it
 * split, its statements would run on their own: `DELETE FROM log` would empty the table.
 */
export function nesting(words: string[], depth: number): number {
  const last = words.length - 1
  const word = words[last]
  if (word !== "begin" && word !== "end") return 0
  const trigger = triggerAt(words)
  if (trigger === -1) return 0
  const previous = words[last - 1]
  if (word === "end") return depth > 0 && previous === ";" ? -1 : 0
  // `begin` can also name the trigger, a column of `UPDATE OF`, or the table after ON.
  const isName = previous === "on" || previous === "." || !words.includes("on", trigger)
  return depth === 0 && !isName ? 1 : 0
}
