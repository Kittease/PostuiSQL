// What a statement of SQLite does, from its first words. SQLite itself says where a statement ends.

/** What closes each character that opens a string or a quoted name. */
const closing: ReadonlyMap<string, string> = new Map([
  ["'", "'"],
  ['"', '"'],
  ["`", "`"],
  ["[", "]"],
])

/** The statements that open, close or split a transaction. */
const transactionCommands: ReadonlySet<string> = new Set([
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
])

/** What the commands that change the schema work on. */
const schemaObjects: ReadonlySet<string> = new Set(["TABLE", "INDEX", "VIEW", "TRIGGER"])

/** Where a comment or a quoted text that starts at `at` ends, or `at` when none starts there. */
function afterSkipped(sql: string, at: number): number {
  const pair = sql.slice(at, at + 2)
  if (pair === "--") {
    const end = sql.indexOf("\n", at)
    return end < 0 ? sql.length : end + 1
  }
  if (pair === "/*") {
    const end = sql.indexOf("*/", at + 2)
    return end < 0 ? sql.length : end + 2
  }
  const close = closing.get(pair.slice(0, 1))
  if (close === undefined) {
    return at
  }
  // `'a''b'` is read as two texts that touch, which makes no difference here.
  const end = sql.indexOf(close, at + 1)
  return end < 0 ? sql.length : end + 1
}

/**
 * Where the next statement starts, from `from`: after the blanks, the comments and the semicolons.
 * The length of the text when there is none.
 */
export function startOfStatement(sql: string, from = 0): number {
  let at = from
  while (at < sql.length) {
    const char = sql.charAt(at)
    if (/[\s;\uFEFF]/.test(char)) {
      at++
    } else if (char === "-" || char === "/") {
      const after = afterSkipped(sql, at)
      if (after === at) {
        return at
      }
      at = after
    } else {
      return at
    }
  }
  return at
}

/** The words outside of parentheses, in capitals, until `enough` accepts those found so far. */
function wordsOf(sql: string, enough: (words: readonly string[]) => boolean): readonly string[] {
  const words: string[] = []
  let depth = 0
  let at = 0
  while (at < sql.length && !enough(words)) {
    const after = afterSkipped(sql, at)
    const char = sql.charAt(at)
    if (after > at) {
      at = after
    } else if (/\w/.test(char)) {
      const start = at
      while (at < sql.length && /\w/.test(sql.charAt(at))) {
        at++
      }
      if (depth === 0) {
        words.push(sql.slice(start, at).toUpperCase())
      }
    } else {
      depth += char === "(" ? 1 : char === ")" ? -1 : 0
      at++
    }
  }
  return words
}

/** What a statement that starts with `WITH` does once its tables are read. */
function mainCommand(words: readonly string[]): string | null {
  for (const [index, word] of words.entries()) {
    switch (word) {
      case "SELECT":
      case "VALUES":
        return "SELECT"
      case "INSERT":
      case "UPDATE":
      case "DELETE":
        return word
      case "INTO":
        // REPLACE can also be the name of a table, so it is not enough alone.
        if (words[index - 1] === "REPLACE") {
          return "INSERT"
        }
    }
  }
  return null
}

/**
 * The name of what a statement does, as in a command tag: `SELECT`, `INSERT`, `CREATE TABLE`,
 * `COMMIT`. Empty without a statement.
 */
export function commandOf(sql: string): string {
  const [first = "", ...rest] = wordsOf(sql, (words) =>
    words[0] === "WITH" ? mainCommand(words) !== null : words.length >= 4,
  )
  switch (first) {
    case "WITH":
      return mainCommand(rest) ?? first
    case "VALUES":
      return "SELECT"
    case "REPLACE":
      return "INSERT"
    case "END":
      return "COMMIT"
    case "CREATE":
    case "DROP":
    case "ALTER": {
      const object = rest.find((word) => schemaObjects.has(word))
      return object === undefined ? first : `${first} ${object}`
    }
    default:
      return first
  }
}

/** Whether a command opens, closes or splits a transaction. */
export function isTransactionCommand(command: string): boolean {
  return transactionCommands.has(command)
}

/** Whether a command says how many rows it changed. */
export function countsChanges(command: string): boolean {
  return command === "INSERT" || command === "UPDATE" || command === "DELETE"
}

/** The command tag of a statement that is over, with the count of its rows when it has one. */
export function tagOf(command: string, rowCount: number | null): string {
  if (rowCount === null || (command !== "SELECT" && !countsChanges(command))) {
    return command
  }
  return command === "INSERT" ? `INSERT 0 ${rowCount}` : `${command} ${rowCount}`
}

/**
 * Whether a statement leaves something that lasts as long as the session: a temporary table, an
 * attached file, a setting.
 */
export function changesSession(sql: string, command: string): boolean {
  switch (command) {
    case "ATTACH":
    case "DETACH":
      return true
    case "PRAGMA":
      return /=|\(\s*(?:[-+\d]|on\b|off\b|yes\b|no\b|true\b|false\b)/i.test(sql)
    default:
      return (
        command.startsWith("CREATE ") &&
        /^TEMP(?:ORARY)?$/.test(wordsOf(sql, (words) => words.length >= 2)[1] ?? "")
      )
  }
}
