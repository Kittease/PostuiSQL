// Which statements of MySQL and MariaDB commit what was written before them, without being COMMIT.
import type { StatementKind } from "../../core/index.ts"

/** The first word of a statement in upper case, even in a comment that the server runs. */
export function firstWord(text: string): string {
  return (/^(?:[\s(]|\/\*M?!\d*)*([a-z]+)/i.exec(text)?.[1] ?? "").toUpperCase()
}

/** Those that do, besides the definition of tables and accounts. */
const committing: ReadonlySet<string> = new Set([
  ...["CACHE", "CHANGE", "CHECK", "FLUSH", "LOCK", "OPTIMIZE", "PURGE", "REPAIR", "RESET"],
  ...["START", "STOP", "UNLOCK"],
])

/** `Dialect.commits` of both. What a procedure does cannot be told from its call. */
export function commits(kind: StatementKind, text: string): boolean {
  switch (kind) {
    case "ddl":
      return !/^(?:create(?:\s+or\s+replace)?|drop)\s+temporary\b/i.test(text)
    case "set":
      return /\bautocommit\b/i.test(text)
    case "other":
      return (
        committing.has(firstWord(text)) ||
        /^analyze\s+(?:(?:local|no_write_to_binlog)\s+)?tables?\b/i.test(text)
      )
    default:
      return false
  }
}
