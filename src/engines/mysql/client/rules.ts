// What a transaction of ours lets through, from the text of a statement. On these servers many
// statements commit what was written before them, so nothing could be undone any more.
import { RefusedError } from "../../../core/index.ts"
import type { Statement } from "../../../sql/statements.ts"

/** What a runner lets through. */
export interface RunnerRules {
  /** Whether it runs inside `Connection.transaction`, whose end belongs to us. */
  readonly inTransaction: boolean
  /** Whether that transaction can only read. */
  readonly readOnly: boolean
}

/** The first word of a statement in upper case, even in a comment that the server runs. */
export function verbOf({ text }: Statement): string {
  return (/^(?:[\s(]|\/\*M?!\d*)*([a-z]+)/i.exec(text)?.[1] ?? "").toUpperCase()
}

/** The statements of the kind `other` that only read, whatever they call. */
const reading: ReadonlySet<string> = new Set([
  ...["ANALYZE", "DESC", "DESCRIBE", "DO", "EXPLAIN", "HELP", "SHOW", "USE"],
])

/** Those that commit what was written before them, besides the definition of tables and accounts. */
const committing: ReadonlySet<string> = new Set([
  ...["CACHE", "CHANGE", "CHECK", "FLUSH", "LOCK", "OPTIMIZE", "PURGE", "REPAIR", "RESET"],
  ...["START", "STOP", "UNLOCK"],
])

/**
 * Whether a statement may change data: its text says so, or it runs something that we cannot read,
 * such as a procedure. A function can write too, but cannot end a transaction.
 */
export function mayWrite(statement: Statement): boolean {
  return statement.writes || (statement.kind === "other" && !reading.has(verbOf(statement)))
}

function commits(statement: Statement): boolean {
  const { kind, text } = statement
  switch (kind) {
    case "ddl":
      return !/^(?:create(?:\s+or\s+replace)?|drop)\s+temporary\b/i.test(text)
    case "set":
      return /\bautocommit\b/i.test(text)
    case "other":
      return (
        committing.has(verbOf(statement)) ||
        /^analyze\s+(?:(?:local|no_write_to_binlog)\s+)?tables?\b/i.test(text)
      )
    default:
      return false
  }
}

/** Throws a `RefusedError` for a statement that the rules do not let through. */
export function checkRules(statement: Statement, { inTransaction, readOnly }: RunnerRules): void {
  if (!inTransaction) {
    return
  }
  const { kind, text } = statement
  const verb = verbOf(statement)
  if (kind === "transaction") {
    throw new RefusedError(
      `${verb} is refused here: these statements already run in one transaction, which ends by itself. Remove it to run the rest.`,
    )
  }
  if (commits(statement)) {
    throw new RefusedError(
      `${verb} is refused here: it would commit the transaction that it runs in, so nothing could be undone. Run it on its own.`,
    )
  }
  if (!readOnly || kind === "insert" || kind === "update" || kind === "delete") {
    // The server refuses these in a transaction that only reads, and says so better.
    return
  }
  // A procedure can commit, then write. A comment can hide one from a version of the server.
  if (mayWrite(statement) || (kind === "other" && text.startsWith("/*"))) {
    throw new RefusedError(
      `${verb} is refused here: it can write, and this transaction only reads.`,
    )
  }
}
