// Reads the statements that `sqlite_schema` keeps, for what no PRAGMA tells: the names of the
// constraints, the checks, the expressions and the condition of an index, and the table of a trigger.
// SQLite accepted them, so nothing here looks for mistakes.
import type { CheckConstraint } from "../../core/catalog.ts"
import { unquote } from "../../sql/completion-scope.ts"
import { type Token, tokenize } from "../../sql/tokenizer.ts"
import { sqliteDialect } from "./dialect.ts"
import { folded } from "./numbers.ts"

/** A `UNIQUE` constraint, as it is written. */
export interface UniqueConstraint {
  readonly name: string | null
  readonly columns: readonly string[]
}

/** The constraints of a table, in the order of its statement. A name is null when none is given. */
export interface TableConstraints {
  /** The name of the primary key. */
  readonly primaryKey: string | null
  readonly uniques: readonly UniqueConstraint[]
  readonly checks: readonly CheckConstraint[]
  /** The name of each foreign key. */
  readonly foreignKeys: readonly (string | null)[]
}

/** What `ON` names in a trigger. */
export interface TriggerTarget {
  readonly schema: string | null
  readonly name: string
}

/** The words that start a constraint of the table, where a column would start with its name. */
const tableWords: ReadonlySet<string> = new Set([
  "CONSTRAINT",
  "PRIMARY",
  "UNIQUE",
  "CHECK",
  "FOREIGN",
])

/** The tokens without the blanks and the comments. */
export function meaningful(sql: string): readonly Token[] {
  return tokenize(sql, sqliteDialect).filter(
    ({ kind }) => kind !== "whitespace" && kind !== "line-comment" && kind !== "block-comment",
  )
}

/** A bare word in capitals. Empty for anything else, a name between quotes included. */
function wordOf(token: Token | undefined): string {
  return token?.kind === "keyword" || token?.kind === "identifier" ? token.text.toUpperCase() : ""
}

/** The name that a token stands for. SQLite also takes `'a'` for a name here. */
function nameOf(token: Token | undefined): string {
  if (token === undefined) {
    return ""
  }
  return token.kind === "string"
    ? token.text.slice(1, -1).replaceAll("''", "'")
    : unquote(token.text, sqliteDialect)
}

/** Everything that a piece of SQL names, without the case of the letters from A to Z. */
export function namesIn(sql: string): ReadonlySet<string> {
  const names = new Set<string>()
  for (const token of meaningful(sql)) {
    if (token.kind === "identifier" || token.kind === "quoted-identifier") {
      names.add(folded(nameOf(token)))
    }
  }
  return names
}

/** The index of the parenthesis that closes the one at `open`. */
export function closeOf(tokens: readonly Token[], open: number): number {
  let depth = 0
  for (let at = open; at < tokens.length; at++) {
    const text = tokens[at]?.text
    depth += text === "(" ? 1 : text === ")" ? -1 : 0
    if (depth === 0) {
      return at
    }
  }
  return tokens.length
}

/** The tokens of each item of the list whose parenthesis is at `open`. */
function itemsIn(tokens: readonly Token[], open: number): readonly (readonly Token[])[] {
  const close = closeOf(tokens, open)
  const items: Token[][] = []
  let item: Token[] = []
  let depth = 0
  for (const token of tokens.slice(open + 1, close)) {
    if (token.text === "," && depth === 0) {
      items.push(item)
      item = []
      continue
    }
    depth += token.text === "(" ? 1 : token.text === ")" ? -1 : 0
    item.push(token)
  }
  items.push(item)
  return items
}

/** Reads the constraints of a `CREATE TABLE`, those of its columns included. */
export function constraintsOf(sql: string): TableConstraints {
  const tokens = meaningful(sql)
  const uniques: UniqueConstraint[] = []
  const checks: CheckConstraint[] = []
  const foreignKeys: (string | null)[] = []
  let primaryKey: string | null = null
  // As in SQLite, a name holds for all that follows it, up to the next one or the next comma.
  let name: string | null = null
  /** The column that is described, or null in a constraint of the table. */
  let column: string | null = null
  let startsItem = true
  const open = tokens.findIndex(({ text }) => text === "(")
  const end = open < 0 ? 0 : closeOf(tokens, open)
  let at = open + 1
  while (at < end) {
    const token = tokens[at]
    const word = wordOf(token)
    if (startsItem) {
      startsItem = false
      name = null
      column = tableWords.has(word) ? null : nameOf(token)
      if (column !== null) {
        at++
        continue
      }
    }
    if (token?.text === ",") {
      startsItem = true
      at++
    } else if (token?.text === "(") {
      at = closeOf(tokens, at) + 1
    } else if (word === "CONSTRAINT") {
      name = nameOf(tokens[at + 1])
      at += 2
    } else if (word === "PRIMARY") {
      primaryKey = name
      at += 2
    } else if (word === "UNIQUE") {
      const columns =
        column === null ? itemsIn(tokens, at + 1).map(([first]) => nameOf(first)) : [column]
      uniques.push({ name, columns })
      at++
    } else if (word === "CHECK") {
      const close = closeOf(tokens, at + 1)
      const inside = sql.slice(tokens[at + 1]?.end, tokens[close]?.start)
      // Without a name, SQLite uses the condition in its errors.
      checks.push({ name: name ?? inside.trim(), definition: `CHECK (${inside})` })
      at = close + 1
    } else if (word === "FOREIGN") {
      foreignKeys.push(name)
      // After `KEY (...) REFERENCES`, which is not a second one.
      at = closeOf(tokens, at + 2) + 2
    } else if (word === "REFERENCES") {
      foreignKeys.push(name)
      at += 2
    } else {
      at++
    }
  }
  return { primaryKey, uniques, checks, foreignKeys }
}

/** What a `CREATE INDEX` indexes: names or expressions, with their order, as they are written. */
export function indexKeysOf(sql: string): readonly string[] {
  const tokens = meaningful(sql)
  const open = tokens.findIndex(({ text }) => text === "(")
  return itemsIn(tokens, open).map((item) => sql.slice(item.at(0)?.start, item.at(-1)?.end))
}

/** What follows `WHERE` in the `CREATE INDEX` of a partial index, or null for another index. */
export function indexConditionOf(sql: string): string | null {
  const tokens = meaningful(sql).filter(({ text }) => text !== ";")
  const open = tokens.findIndex(({ text }) => text === "(")
  const where = closeOf(tokens, open) + 1
  return wordOf(tokens[where]) === "WHERE"
    ? sql.slice(tokens[where + 1]?.start, tokens.at(-1)?.end)
    : null
}

/** The table or the view of a `CREATE TRIGGER`. */
export function triggerTargetOf(sql: string): TriggerTarget {
  const tokens = meaningful(sql)
  const at = tokens.findIndex((token) => wordOf(token) === "ON") + 1
  const first = nameOf(tokens[at])
  return tokens[at + 1]?.text === "."
    ? { schema: first, name: nameOf(tokens[at + 2]) }
    : { schema: null, name: first }
}

/** A statement of `sqlite_schema` with its semicolon, which a comment at the end must not hide. */
export function terminated(sql: string): string {
  const last = tokenize(sql, sqliteDialect).at(-1)
  return last?.kind === "line-comment" ? `${sql}\n;` : `${sql};`
}
