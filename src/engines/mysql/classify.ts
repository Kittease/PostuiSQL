// Tells what a statement of MySQL or MariaDB does, from its text alone: nothing here knows what a
// function, a view or a prepared statement does when it runs. One reading serves both: what only one
// of them has is an error for the other.
import type { Classification, StatementKind, StatementRisk } from "../../core/index.ts"
import { words as list } from "./words.ts"

const ddlCommands: ReadonlySet<string> = new Set(
  list("grant import install rename revoke uninstall"),
)

const transactionCommands: ReadonlySet<string> = new Set(
  list("begin commit release rollback savepoint xa"),
)

/** Commands that change the data, the files or the settings of the server, or lock tables. */
const serverCommands: ReadonlySet<string> = new Set(
  list("binlog change clone flush lock optimize purge repair reset restart shutdown start stop"),
)

/** What `ALTER TABLE` can drop without losing data. */
const harmlessDrops: ReadonlySet<string> = new Set(
  list("check constraint default foreign index key primary"),
)

/** What can come between `SELECT` and its columns. */
const selectModifiers: ReadonlySet<string> = new Set(
  list(`
    all distinct distinctrow high_priority sql_big_result sql_buffer_result sql_cache
    sql_calc_found_rows sql_no_cache sql_small_result straight_join
  `),
)

/** Those of them that a query inside another one cannot have. */
const outerModifiers: ReadonlySet<string> = new Set(
  list("high_priority sql_cache sql_calc_found_rows sql_no_cache"),
)

/**
 * What a statement follows in `BEGIN ... END`, besides a semicolon. `label:LOOP` reads as a name and a
 * parameter.
 */
const beforeStatements: ReadonlySet<string> = new Set(
  list("begin do else loop repeat then :begin :loop :repeat"),
)

/** The statements that can have these words themselves, as in `CASE ... THEN ... ELSE ... END`. */
const wholeStatements: ReadonlySet<string> = new Set(
  list(`
    alter analyze call create delete drop explain insert replace return select set table truncate
    update values with
  `),
)

/** What `CREATE`, `ALTER` and `DROP` are about, with whether its definition holds statements. */
const objects: ReadonlyMap<string, boolean> = new Map([
  ["event", true],
  ["function", true],
  ["package", true],
  ["procedure", true],
  ["trigger", true],
  ["database", false],
  ["index", false],
  ["role", false],
  ["schema", false],
  ["sequence", false],
  ["server", false],
  ["table", false],
  ["tablespace", false],
  ["user", false],
  ["view", false],
])

/** Whether a word opens or closes a comment that the server runs. */
function isMark(word: string): boolean {
  return word === "*/" || word.startsWith("/*")
}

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

function classification(
  kind: StatementKind,
  writes: boolean,
  risks: StatementRisk[] = [],
): Classification {
  return { kind, wrappable: false, writes, risks }
}

/** Tells whether a query locks the rows it reads, even in a sub-select. */
function locksRows(words: string[]): boolean {
  return words.some((word, index) => {
    if (isNameAt(words, index)) return false
    const next = words[index + 1]
    if (word === "lock") return next === "in" && words[index + 2] === "share"
    return word === "for" && (next === "update" || next === "share")
  })
}

function classifySelect(words: string[]): Classification {
  const into = words.findIndex((word, index) => word === "into" && !isNameAt(words, index))
  const writesFile = into !== -1 && /^(?:outfile|dumpfile)$/.test(words[into + 1] ?? "")
  let isOuter = false
  for (let at = 1; selectModifiers.has(words[at] ?? ""); at += 1) {
    if (outerModifiers.has(words[at] ?? "")) isOuter = true
  }
  const writes = writesFile || locksRows(words)
  // INTO @a gives no rows. Like PROCEDURE ANALYSE(), it is refused inside another query.
  const isOutermost = isOuter || into !== -1 || indexOfClause(words, "procedure") !== -1
  return { kind: "select", wrappable: !writes && !isOutermost, writes, risks: [] }
}

function classifyWith(words: string[]): Classification {
  let at = words[1] === "recursive" ? 2 : 1
  while (at < words.length) {
    at += 1
    if (words[at] === "(") at = closingParenthesis(words, at) + 1
    at = closingParenthesis(words, indexAfter(words, "(", at) - 1) + 1
    if (words[at] === "cycle") at = indexAfter(words, "restrict", at)
    if (words[at] !== ",") break
    at += 1
  }
  return read(words.slice(at))
}

/**
 * `EXPLAIN` of both, which only runs the statement with `ANALYZE`, and the `ANALYZE` of MariaDB, which
 * does without `EXPLAIN`. MySQL 8.4 and 9.7 showed the plan of a change without doing it, but their
 * documentation does not promise it.
 */
function classifyExplain(words: string[]): Classification {
  let runs = words[0] === "analyze"
  let at = 1
  for (;;) {
    const word = words[at]
    if (word === "analyze") {
      runs = true
      at += 1
    } else if (word === "extended" || word === "partitions") at += 1
    else if (word === "format") at += words[at + 1] === "=" ? 3 : 2
    else if (word === "into") at += 2
    else if (word === "for" && /^(?:database|schema)$/.test(words[at + 1] ?? "")) at += 3
    else break
  }
  if (!runs) return classification("other", false)
  const explained = read(words.slice(at))
  return classification("other", explained.writes, explained.risks)
}

/** Whether `ANALYZE` is about the statistics of tables, and not a statement to run. */
function analyzesTables(words: string[]): boolean {
  const at = /^(?:local|no_write_to_binlog)$/.test(words[1] ?? "") ? 2 : 1
  return words[at] === "table" || words[at] === "tables"
}

function classifySet(words: string[]): Classification {
  if (words[1] === "statement") {
    // SET STATEMENT max_statement_time = 1 FOR DELETE FROM a
    const at = indexOfClause(words, "for")
    const found = read(at === -1 ? [] : words.slice(at + 1))
    return { kind: found.kind, wrappable: false, writes: found.writes, risks: found.risks }
  }
  const changesAccount = words[1] === "password" || (words[1] === "default" && words[2] === "role")
  if (changesAccount) return classification("ddl", true)
  const changesServer = words.some(
    (word, index) =>
      (words[index - 1] === "set" || words[index - 1] === ",") &&
      /^(?:@@)?(?:global|persist|persist_only)(?:\.|$)/.test(word),
  )
  return classification("set", changesServer)
}

/** Where the statement of `DECLARE EXIT HANDLER FOR NOT FOUND DELETE FROM a` is: or else, `start`. */
function handledFrom(words: string[], start: number, end: number): number {
  if (words[start] !== "declare" || words[start + 2] !== "handler") return start
  for (let index = start + 3; index < end; index += 1) {
    if (wholeStatements.has(words[index] ?? "")) return index
  }
  return start
}

/** Several statements that run together: what each one does counts. */
function classifyBlock(words: string[], from: number): Classification {
  const parts: Classification[] = []
  let start = from
  for (let index = from; index <= words.length; index += 1) {
    const word = words[index] ?? ";"
    const opens = beforeStatements.has(word) && !wholeStatements.has(words[start] ?? "")
    if (word !== ";" && !opens) continue
    if (index > start) parts.push(read(words.slice(handledFrom(words, start, index), index)))
    start = index + 1
  }
  const risks = parts.flatMap((part) => part.risks)
  return classification(
    "other",
    parts.some((part) => part.writes),
    risks,
  )
}

function classifyAlter(words: string[]): Classification {
  // ALTER IGNORE TABLE and ALTER ONLINE TABLE
  const isTable = words[1] === "table" || words[2] === "table"
  if (!isTable) return classification("ddl", true)
  const risks: StatementRisk[] = []
  for (const [index, word] of words.entries()) {
    if (isNameAt(words, index)) continue
    const next = words[index + 1] ?? ""
    if (word === "drop" && !harmlessDrops.has(next)) risks.push("drop")
    // DISCARD TABLESPACE and DISCARD PARTITION a TABLESPACE delete the file of the rows.
    if (word === "discard" && /^(?:partition|tablespace)$/.test(next)) risks.push("drop")
    if (word === "truncate" && next === "partition") risks.push("truncate")
  }
  return classification("ddl", true, risks)
}

function classifyCreate(words: string[]): Classification {
  // CREATE OR REPLACE TABLE first drops the table there is, and its rows.
  const replaces = words[1] === "or" && words[2] === "replace"
  const object = words[words[3] === "temporary" ? 4 : 3] ?? ""
  const loses = /^(?:database|schema|sequence|table)$/.test(object)
  return classification("ddl", true, replaces && loses ? ["drop"] : [])
}

/** Reads a statement without the marks of the comments that the server runs. */
function read(words: string[]): Classification {
  const first = words[0] ?? ""
  if (first === "create") return classifyCreate(words)
  if (first === "begin" && words[1] === "not") return classifyBlock(words, 3)
  // The servers refuse several statements at once, but nothing should hide behind the first one.
  if (words.includes(";") && first !== "alter") return classifyBlock(words, 0)
  switch (first) {
    case "(": {
      // `(SELECT 1) UNION (SELECT 2)`: what comes first says what it is.
      let at = 1
      while (words[at] === "(") at += 1
      return read(words.slice(at))
    }
    case "with":
      return classifyWith(words)
    case "select":
      return classifySelect(words)
    case "values":
    case "table": {
      const writes = words.includes("outfile") || words.includes("dumpfile") || locksRows(words)
      const isRead = !writes && !words.includes("into")
      return { kind: "select", wrappable: isRead, writes, risks: [] }
    }
    case "insert":
      return classification("insert", true)
    case "replace":
      return classification("insert", true, ["replace"])
    case "load": {
      // LOAD DATA INFILE 'a' REPLACE INTO TABLE b
      const replaces = words.some((word, at) => word === "replace" && words[at + 1] === "into")
      return classification("other", true, replaces ? ["replace"] : [])
    }
    case "update":
    case "delete": {
      const filtered = indexOfClause(words, "where") !== -1
      return classification(first, true, filtered ? [] : [`${first}-without-where`])
    }
    case "drop":
      // DROP PREPARE forgets a statement of the session.
      return words[1] === "prepare"
        ? classification("other", false)
        : classification("ddl", true, ["drop"])
    case "truncate":
      return classification("ddl", true, ["truncate"])
    case "alter":
      return classifyAlter(words)
    case "analyze":
      return analyzesTables(words) ? classification("other", false) : classifyExplain(words)
    case "explain":
    case "describe":
    case "desc":
      return classifyExplain(words)
    case "set":
      return classifySet(words)
    case "start":
      return words[1] === "transaction"
        ? classification("transaction", false)
        : classification("other", true)
    default:
      if (ddlCommands.has(first)) return classification("ddl", true)
      if (transactionCommands.has(first)) return classification("transaction", false)
      return classification("other", serverCommands.has(first))
  }
}

/** The version of a mark such as `/*!50001`, from which servers run the comment, or null. */
function versionOf(mark: string): number | null {
  const digits = /\d+$/.exec(mark)?.[0]
  return digits === undefined ? null : Number(digits)
}

/** The words of a statement, with those of a comment only if the server runs it. */
function wordsRun(words: string[], runs: (mark: string) => boolean): string[] {
  const kept: string[] = []
  let isRun = true
  for (const word of words) {
    if (isMark(word)) isRun = word === "*/" || runs(word)
    else if (isRun) kept.push(word)
  }
  return kept
}

/**
 * Tells what a statement does: see `Dialect.classify`.
 *
 * A comment with a version, such as one that holds the `WHERE` of a `DELETE`, runs on some servers
 * only. The statement is read as each of them does, and what it does on any of them counts.
 */
export function classify(words: string[]): Classification {
  if (!words.some(isMark)) return read(words)
  const found = read(wordsRun(words, () => true))
  const versions = new Set<number>()
  for (const word of words) {
    const version = isMark(word) ? versionOf(word) : null
    if (version !== null) versions.add(version)
  }
  if (versions.size === 0) return found

  let { writes } = found
  const risks = [...found.risks]
  for (const limit of [0, ...versions]) {
    const isOldEnough = (mark: string) => (versionOf(mark) ?? 0) <= limit
    // MariaDB skips what is for MySQL from 5.7 on, whose features it may not have.
    const isForMariadb = (mark: string) => {
      const version = versionOf(mark) ?? 0
      return version <= limit && (mark.startsWith("/*m") || version < 50700 || version > 99999)
    }
    for (const runs of [isOldEnough, isForMariadb]) {
      const other = read(wordsRun(words, runs))
      writes = writes || other.writes
      risks.push(...other.risks)
    }
  }
  // Inside another query, the two readings could end at different places.
  return { kind: found.kind, wrappable: false, writes, risks }
}

/** Whether a statement holds others, such as `CREATE PROCEDURE` and `BEGIN NOT ATOMIC`. */
function holdsStatements(words: string[]): boolean {
  const plain = words.slice(0, 40).filter((word) => !isMark(word))
  if (plain[0] === "begin") return plain[1] === "not" && plain[2] === "atomic"
  if (plain[0] !== "create" && plain[0] !== "alter") return false
  // The first object says what it is: a table can have a column named `event`.
  for (const [index, word] of plain.entries()) {
    const holds = index > 0 && plain[index - 1] !== "=" ? objects.get(word) : undefined
    if (holds !== undefined) return holds
  }
  return false
}

/**
 * Whether the last word opens or closes a part that may contain semicolons, as `Dialect.nesting`
 * says: `BEGIN ... END` in the body of a procedure, a function, a trigger or an event. A body without
 * `BEGIN`, such as a trigger that is only an `IF`, needs `DELIMITER`.
 */
export function nesting(words: string[], depth: number): number {
  const last = words.length - 1
  const word = words[last] ?? ""
  if (!/^:?(?:begin|end|case|atomic|if|loop|while|repeat|for)$/.test(word)) return 0
  if (isNameAt(words, last) || !holdsStatements(words)) return 0
  const previous = words[last - 1] ?? ""
  switch (word) {
    case "begin":
    // `label:BEGIN` reads as a parameter.
    case ":begin":
      return 1
    case "atomic":
      return previous === "not" && depth === 0 ? 1 : 0
    case "case":
      // END CASE
      return previous === "end" ? 0 : 1
    case "end":
      return -1
    default:
      // END IF closes an IF, which opened nothing: this undoes its END.
      return previous === "end" ? 1 : 0
  }
}
