// What both directions of COPY share: which statement it is, and what we refuse of it.
import { RefusedError } from "../core/errors.ts"
import { postgresqlDialect } from "../engines/postgresql/dialect.ts"
import { type Token, tokenize } from "../sql/tokenizer.ts"
import { encodeBind, encodeExecute, encodeParse } from "./protocol/encode.ts"

/**
 * Where a COPY takes its rows from or writes them to: `to-client` and `from-client` go through the
 * connection, the others through a file or a program of the server.
 */
export type CopyRoute = "to-client" | "from-client" | "to-server" | "from-server"

/**
 * Tells which way the first statement of a text copies, or null when it is not a COPY.
 *
 * `COPY orders TO PROGRAM 'x'` and `COPY (SELECT 1) TO STDOUT` have the word that matters outside of
 * parentheses, and never quoted: `"to"` is the name of a table.
 */
export function copyRoute(sql: string): CopyRoute | null {
  const tokens = tokenize(sql, postgresqlDialect).filter(counts)
  if (wordOf(tokens[0]) !== "copy") {
    return null
  }
  let depth = 0
  for (const [index, token] of tokens.entries()) {
    const word = wordOf(token)
    if (word === "(") {
      depth++
    } else if (word === ")") {
      depth--
    } else if (depth === 0 && (word === "to" || word === "from")) {
      const place = wordOf(tokens[index + 1])
      // PostgreSQL takes either word in both directions.
      const client = place === "stdin" || place === "stdout"
      if (word === "to") {
        return client ? "to-client" : "to-server"
      }
      return client ? "from-client" : "from-server"
    }
  }
  return null
}

function counts({ kind }: Token): boolean {
  return kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment"
}

/** A word or a sign in lower case, and nothing for what is quoted. */
function wordOf(token: Token | undefined): string {
  return token === undefined || token.kind === "string" || token.kind === "quoted-identifier"
    ? ""
    : token.text.toLowerCase()
}

/** Throws a `RefusedError` unless the statement copies `route`. */
export function checkRoute(sql: string, route: "to-client" | "from-client"): void {
  if (copyRoute(sql) !== route) {
    throw new RefusedError(
      route === "to-client"
        ? "This statement does not send its rows here. Write COPY ... TO STDOUT."
        : "This statement does not take rows from here. Write COPY ... FROM STDIN.",
    )
  }
}

/** Starts a COPY with the extended protocol, which takes one statement only. It has no Sync. */
export function encodeCopy(sql: string): Buffer {
  return Buffer.concat([encodeParse("", sql), encodeBind("", "", []), encodeExecute("", 0)])
}

/** The error for data that is not text. */
export function binaryError(): RefusedError {
  return new RefusedError("The binary format of COPY is not supported. Use the text or CSV format.")
}
