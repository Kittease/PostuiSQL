// Finds which column each parameter of a statement is compared with, or written to, from its text.
//
// MariaDB, and MySQL before 8.0.22, do not say what type they expect of a parameter. They read `abc` as
// 0 beside a number, so `DELETE FROM orders WHERE id = ?` deletes the order 0, often without a word.
// The server is asked for the types of these columns instead: see `describeParameters`.
import type { Dialect } from "../../../core/index.ts"
import { isCommentMark, type Token, tokenize } from "../../../sql/tokenizer.ts"
import { MysqlError } from "../errors.ts"
import type { Session } from "./session.ts"

/** What the parameters of a statement are about. */
export interface ComparedColumns {
  /** The tables that the names come from, as a `FROM` has them. */
  readonly tables: string
  /** The column of each parameter as it is written, or null when it is not a plain column. */
  readonly columns: readonly (string | null)[]
}

const comparisons: ReadonlySet<string> = new Set(["=", "<=>", "<>", "!=", "<", "<=", ">", ">="])

/** What can come before a name that stands alone on its side of a comparison. */
const starts: ReadonlySet<string> = new Set([
  ...["where", "and", "or", "xor", "not", "on", "set", "select", "when", "(", ",", "&&", "||", "!"],
])

/** What ends the tables of a `SELECT` or a `DELETE`. */
const endsOfTables: ReadonlySet<string> = new Set([
  ...["where", "group", "having", "order", "limit", "window", "for", "lock", "into", "returning"],
  ...["offset", "fetch", "procedure"],
])

/** With these, the first tables are not those of the whole statement. */
const severalQueries: ReadonlySet<string> = new Set(["union", "except", "intersect", "minus"])

/** The tokens of a statement that count, with what each name is compared with. */
class Reader {
  readonly #sql: string
  readonly #tokens: readonly Token[]
  readonly #dialect: Dialect

  constructor(sql: string, dialect: Dialect) {
    this.#sql = sql
    this.#dialect = dialect
    this.#tokens = tokenize(sql, dialect).filter(
      ({ kind }) => kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment",
    )
  }

  /** Whether a part of it runs on some servers only. */
  get hasExecutedComment(): boolean {
    return this.#tokens.some(isCommentMark)
  }

  word(index: number): string {
    return this.#tokens[index]?.text.toLowerCase() ?? ""
  }

  /**
   * The text of the tables, or null when it is not clear which ones they are. They are only ever read
   * by the server, to describe columns.
   */
  tables(): string | null {
    const verb = this.word(0)
    let depth = 0
    let start = -1
    let end = this.#tokens.length
    if (verb === "update") {
      start = 1
      while (this.word(start) === "low_priority" || this.word(start) === "ignore") {
        start += 1
      }
    } else if (verb !== "select" && verb !== "delete") {
      return null
    }
    for (let index = 1; index < this.#tokens.length; index++) {
      const word = this.word(index)
      depth += word === "(" ? 1 : word === ")" ? -1 : 0
      if (depth !== 0) {
        continue
      }
      if (severalQueries.has(word)) {
        return null
      }
      // `DELETE FROM a USING a JOIN b`, and not the `USING (id)` of a join.
      const isStart =
        start < 0
          ? word === "from"
          : verb === "delete" && word === "using" && this.word(index + 1) !== "("
      if (isStart && end === this.#tokens.length) {
        start = index + 1
      } else if (start >= 0 && end === this.#tokens.length) {
        const isEnd = verb === "update" ? word === "set" : endsOfTables.has(word)
        end = isEnd && index >= start ? index : end
      }
    }
    const first = this.#tokens[start]
    const last = this.#tokens[end - 1]
    return start < 0 || first === undefined || last === undefined || end <= start
      ? null
      : this.#sql.slice(first.start, last.end)
  }

  /** The column of each parameter. */
  columns(): (string | null)[] {
    const found: (string | null)[] = []
    // Whether each parenthesis that is open holds a query, whose names come from its own tables.
    const open: boolean[] = []
    for (const [index, token] of this.#tokens.entries()) {
      if (token.text === "(") {
        const next = this.word(index + 1)
        open.push(next === "select" || next === "with" || next === "values" || next === "table")
      } else if (token.text === ")") {
        open.pop()
      } else if (token.kind === "positional-parameter") {
        found.push(open.includes(true) ? null : this.#columnOf(index))
      }
    }
    return found
  }

  /** The column that the parameter at `index` is compared with. */
  #columnOf(index: number): string | null {
    const before = this.word(index - 1)
    if (comparisons.has(before)) {
      return this.#nameBefore(index - 1)
    }
    if (comparisons.has(this.word(index + 1))) {
      return this.#nameAfter(index + 2)
    }
    if (before === "between") {
      return this.#nameBefore(this.#skipNot(index - 1))
    }
    if (before === "and" && this.word(index - 3) === "between") {
      return this.#nameBefore(this.#skipNot(index - 3))
    }
    // The start of `IN (?, 2, ?)`.
    let at = index - 1
    while (at > 0 && this.word(at) !== "(" && this.word(at) !== ")") {
      at -= 1
    }
    return this.word(at) === "(" && this.word(at - 1) === "in"
      ? this.#nameBefore(this.#skipNot(at - 1))
      : null
  }

  /** Where the operator at `index` starts, with the `NOT` before it. */
  #skipNot(index: number): number {
    return this.word(index - 1) === "not" ? index - 1 : index
  }

  #isName(index: number): boolean {
    const token = this.#tokens[index]
    return (
      token?.kind === "identifier" ||
      token?.kind === "quoted-identifier" ||
      (token?.kind === "keyword" && !this.#dialect.words.isReserved(token.text.toLowerCase()))
    )
  }

  /** The name that ends before `end`, when nothing else is on that side of the operator. */
  #nameBefore(end: number): string | null {
    let start = end - 1
    if (!this.#isName(start)) {
      return null
    }
    while (this.word(start - 1) === "." && this.#isName(start - 2)) {
      start -= 2
    }
    return starts.has(this.word(start - 1)) ? this.#text(start, end) : null
  }

  /** The name that starts at `start`. What follows it can make it a part of something else. */
  #nameAfter(start: number): string | null {
    if (!this.#isName(start)) {
      return null
    }
    let end = start + 1
    while (this.word(end) === "." && this.#isName(end + 1)) {
      end += 2
    }
    const kind = this.#tokens[end]?.kind
    return kind === "operator" || this.word(end) === "(" ? null : this.#text(start, end)
  }

  #text(start: number, end: number): string {
    return this.#tokens
      .slice(start, end)
      .map(({ text }) => text)
      .join("")
  }
}

/** Reads the parameters of a statement, or returns null when its tables are not clear. */
export function readComparedColumns(sql: string, dialect: Dialect): ComparedColumns | null {
  const reader = new Reader(sql, dialect)
  const tables = reader.hasExecutedComment ? null : reader.tables()
  return tables === null ? null : { tables, columns: reader.columns() }
}

/**
 * Gives the types of the parameters of a statement, as the protocol numbers them: those of the columns
 * that they are compared with, for a server that does not tell them. Null for a parameter that is not
 * compared with a plain column, and where `isNeeded` says that its value can be of any type.
 *
 * Nothing runs: the server only reads a query of these columns.
 */
export async function describeParameters(
  session: Session,
  sql: string,
  dialect: Dialect,
  isNeeded: readonly boolean[],
): Promise<readonly (number | null)[]> {
  const compared = isNeeded.includes(true) ? readComparedColumns(sql, dialect) : null
  if (compared === null) {
    return isNeeded.map((): number | null => null)
  }
  const known = new Map<string, number | null>()
  const types: (number | null)[] = []
  for (const [index, needed] of isNeeded.entries()) {
    const column = compared.columns[index] ?? null
    if (!needed || column === null) {
      types.push(null)
      continue
    }
    let type = known.get(column)
    if (type === undefined) {
      type = await typeOfColumn(session, column, compared.tables)
      known.set(column, type)
    }
    types.push(type)
  }
  return types
}

/** The type of a column, or null when the server finds none of that name there. */
async function typeOfColumn(
  session: Session,
  column: string,
  tables: string,
): Promise<number | null> {
  try {
    const { id, columns } = await session.prepare(`SELECT ${column} FROM ${tables}`)
    session.forget(id)
    return columns[0]?.type ?? null
  } catch (error) {
    if (error instanceof MysqlError) {
      return null
    }
    throw error
  }
}
