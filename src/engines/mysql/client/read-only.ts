// What a session that may only read refuses to send, from the text of a statement. The server refuses
// the writes to the tables by itself, in the transactions of `xa.ts`. This keeps what is typed from
// leaving them, and from changing what they do not protect: the settings and the files of the server.
import { type Dialect, RefusedError } from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"
import { tokenize } from "../../../sql/tokenizer.ts"

/** What `PREPARE` and a block run can be made from strings, so their text says nothing. */
const opaque: ReadonlySet<string> = new Set(["execute", "prepare"])

/**
 * Commands that change the server or its replication, and that one of the servers lets through.
 * `CHANGE MASTER` and `START SLAVE` of MariaDB would even bring rows from elsewhere.
 */
const serverCommands: ReadonlySet<string> = new Set([
  ...["binlog", "cache", "change", "lock", "purge"],
  ...["reset", "restart", "shutdown", "start", "stop"],
])

/**
 * Throws a `RefusedError` for a statement that would let the session write, or change the server. One
 * that writes to a table passes: the server refuses it, and its error says more.
 */
export function checkReadOnly(statement: Statement, dialect: Dialect): void {
  const reason = refusalOf(statement, wordsOf(statement, dialect))
  if (reason !== null) {
    throw new RefusedError(`${reason} Remove it to run the rest.`)
  }
}

/**
 * A command that the client does itself on a read-only session. It ends the transaction that is open,
 * which `BEGIN` does too on these servers.
 */
export interface TransactionCommand {
  /** Whether a transaction is open after it. */
  readonly begins: boolean
  /** Whether it asks to see the rows as they are now, and not as at the first query. */
  readonly wantsSnapshot: boolean
}

const mode = "(?:read only|with consistent snapshot)"
const beginning = new RegExp(`^(?:begin(?: work)?|start transaction(?: ${mode}(?: , ${mode})*)?)$`)
const ending = /^(?:commit|rollback)(?: work)?( and chain| and no chain)?(?: no release)?$/

/**
 * Reads a command that opens or ends a transaction, or returns null for any other statement. The
 * server runs `SAVEPOINT` and `ROLLBACK TO` as usual.
 */
export function transactionCommandOf(
  statement: Statement,
  dialect: Dialect,
): TransactionCommand | null {
  if (statement.kind !== "transaction") {
    return null
  }
  const text = wordsOf(statement, dialect).join(" ")
  if (beginning.test(text)) {
    return { begins: true, wantsSnapshot: text.includes("snapshot") }
  }
  const end = ending.exec(text)
  return end === null ? null : { begins: end[1] === " and chain", wantsSnapshot: false }
}

function refusalOf({ kind }: Statement, words: readonly string[]): string | null {
  const first = firstWords(words)
  if (first.includes("xa")) {
    return onlyReads("XA")
  }
  const unread = first.find((word) => opaque.has(word))
  if (unread !== undefined || (first.includes("begin") && words.includes("atomic"))) {
    const name = unread === undefined ? "BEGIN NOT ATOMIC" : unread.toUpperCase()
    return `${name} is refused here, where statements can only read: PostuiSQL cannot tell what it runs.`
  }
  if (kind === "transaction") {
    if (words.some(isMark)) {
      // Another server would read another command, such as START SLAVE.
      return onlyReads("A transaction command with a comment that the server runs")
    }
    return follows(words, "read", "write") ? onlyReads("A transaction that can write") : null
  }
  const command = first.find((word) => serverCommands.has(word))
  if (command !== undefined) {
    return changesServer(command.toUpperCase())
  }
  // No name can be OUTFILE without quotes, except after a dot.
  if (words.some((word, at) => word === "outfile" && words[at - 1] !== ".")) {
    return changesServer("INTO OUTFILE")
  }
  if (words.includes("dumpfile") && words.includes("into")) {
    return changesServer("INTO DUMPFILE")
  }
  return first.includes("set") ? refusalOfSet(words) : null
}

function refusalOfSet(words: readonly string[]): string | null {
  const scope = globalScopeIn(words)
  if (scope !== null) {
    return changesServer(`SET ${scope.toUpperCase()}`)
  }
  if (follows(words, "read", "write")) {
    return onlyReads("SET TRANSACTION READ WRITE")
  }
  const setting = words.find(
    (word, at) =>
      /(?:^|[.@`])(?:transaction|tx)_read_only`?$/.test(word) && /^:?=$/.test(words[at + 1] ?? ""),
  )
  if (setting !== undefined) {
    return onlyReads("Changing whether transactions can write")
  }
  if (follows(words, "set", "transaction")) {
    return "SET TRANSACTION is refused here, where each statement already runs in a transaction: write SET SESSION TRANSACTION."
  }
  return null
}

/** The scope of an assignment that counts for the whole server, such as `global`, or null. */
function globalScopeIn(words: readonly string[]): string | null {
  // A comment that only some servers run can hold a parenthesis or the start of an assignment.
  const hasMarks = words.some(isMark)
  let depth = 0
  for (const [at, word] of words.entries()) {
    if (word === "(") {
      depth += 1
    } else if (word === ")") {
      depth -= 1
    }
    const previous = words[at - 1] ?? ""
    const starts = previous === "set" || previous === "," || isMark(previous)
    if (starts && (depth === 0 || hasMarks)) {
      const scope = /^(?:@@)?(global|persist|persist_only)(?:\.|$)/.exec(word)?.[1]
      if (scope !== undefined) {
        return scope
      }
    }
  }
  return null
}

function onlyReads(what: string): string {
  return `${what} is refused here, where statements can only read.`
}

function changesServer(what: string): string {
  return `${what} is refused here, where statements can only read: it changes the server.`
}

function follows(words: readonly string[], word: string, next: string): boolean {
  const plain = words.filter((each) => !isMark(each))
  return plain.some((each, at) => each === word && plain[at + 1] === next)
}

/** The words of a statement in lower case, with the marks of the comments that a server runs. */
function wordsOf({ text }: Statement, dialect: Dialect): string[] {
  return tokenize(text, dialect)
    .filter(
      ({ kind }) => kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment",
    )
    .map((token) => token.text.toLowerCase())
}

/** Whether a word opens or closes a comment that the server runs. */
function isMark(word: string): boolean {
  return word === "*/" || word.startsWith("/*")
}

/**
 * The words that the statement can start with: a server that skips the first comment starts after it.
 * `SET STATEMENT ... FOR` of MariaDB has another statement after it.
 */
function firstWords(words: readonly string[]): string[] {
  const found: string[] = []
  let isInComment = false
  let isTaken = false
  for (const word of words) {
    if (isMark(word)) {
      isInComment = word !== "*/"
      isTaken = false
    } else if (!isTaken) {
      found.push(word)
      isTaken = true
      if (!isInComment) {
        break
      }
    }
  }
  if (found.includes("set") && words.includes("statement")) {
    found.push(...words.filter((_, at) => words[at - 1] === "for" || isMark(words[at - 1] ?? "")))
  }
  return found
}
