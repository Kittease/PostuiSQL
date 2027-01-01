// What a session that may only read refuses to send. The server refuses the writes by itself, in a
// read-only transaction: this keeps a statement from opening one that can write.
import { RefusedError } from "../core/errors.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import type { Statement } from "../sql/statements.ts"
import { type Token, tokenize } from "../sql/tokenizer.ts"
import { copyRoute } from "./copy.ts"

const readOnlySettings: ReadonlySet<string> = new Set([
  "default_transaction_read_only",
  "transaction_read_only",
])

/** `SET ROLE x` can also be written `SET role = x`. */
const roleSettings: ReadonlySet<string> = new Set(["role", "session_authorization"])

/**
 * Throws a `RefusedError` for a statement that would let the session write, or change its role, and
 * for a COPY that writes outside of the database, which the server lets through.
 * Any other one that writes passes: the server refuses it, and its error says more.
 */
export function checkReadOnly(statement: Statement): void {
  const reason = refusalOf(statement)
  if (reason !== null) {
    throw new RefusedError(`${reason} Remove it to run the rest.`)
  }
}

/** The text of a statement that opens a transaction, which then can only read. */
export function beginReadOnly(statement: Statement): string {
  const [first] = wordsOf(statement.text)
  // The last mode wins, and each may be given several times.
  return first === "begin" || first === "start" ? `${statement.text} READ ONLY` : statement.text
}

function refusalOf({ kind, text }: Statement): string | null {
  if (/^copy\b/i.test(text) && copyRoute(text) === "to-server") {
    return onlyReads("COPY to a file or a program of the server")
  }
  if (kind !== "set" && kind !== "transaction") {
    return null
  }
  const words = wordsOf(text)
  if (kind === "transaction") {
    if (words[0] === "prepare" || words[1] === "prepared") {
      return onlyReads("Two-phase commit")
    }
    return opensForWriting(words) ? onlyReads("A transaction that can write") : null
  }
  const [setting, next] = settingOf(words)
  if (setting === "session" && next === "characteristics") {
    return onlyReads("SET SESSION CHARACTERISTICS")
  }
  if (roleSettings.has(setting) || (setting === "session" && next === "authorization")) {
    const name = setting === "role" ? "ROLE" : "SESSION AUTHORIZATION"
    return onlyReads(`Changing the role (${name})`)
  }
  if (readOnlySettings.has(setting)) {
    return onlyReads(`Changing ${setting}`)
  }
  if (setting === "transaction" && opensForWriting(words)) {
    return onlyReads("SET TRANSACTION READ WRITE")
  }
  if (setting.startsWith('u&"')) {
    return onlyReads("A setting whose name is written with U&")
  }
  return null
}

function onlyReads(what: string): string {
  return `${what} is refused here, where statements can only read.`
}

/** The first two words after `SET` or `RESET`, without `SESSION` and `LOCAL` when they only tell how long. */
function settingOf(words: readonly string[]): [string, string] {
  const scoped = words[1] === "session" || words[1] === "local"
  const isName = words[2] === "characteristics" || words[2] === "authorization"
  const at = scoped && !isName ? 2 : 1
  return [words[at] ?? "", words[at + 1] ?? ""]
}

function opensForWriting(words: readonly string[]): boolean {
  return words.some((word, index) => word === "read" && words[index + 1] === "write")
}

/** The words of a statement in lower case, as the names of settings ignore it, even quoted. */
function wordsOf(text: string): string[] {
  return tokenize(text, postgresqlDialect).filter(isWord).map(plain)
}

function isWord({ kind }: Token): boolean {
  return kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment"
}

function plain({ kind, text }: Token): string {
  const word = text.toLowerCase()
  return kind === "quoted-identifier" && word.startsWith('"')
    ? word.slice(1, -1).replaceAll('""', '"')
    : word
}
