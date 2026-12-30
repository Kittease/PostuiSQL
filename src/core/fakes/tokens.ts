/** A piece of SQL. */
export interface Token {
  readonly kind: "word" | "quoted" | "string" | "number" | "param" | "symbol"
  /** Lower case for a word; without its quotes for a quoted name or a string. */
  readonly text: string
  /** Where it starts and ends in the SQL, from 0. */
  readonly start: number
  readonly end: number
}

const pattern =
  /(\s+|--[^\n]*|\/\*[\s\S]*?\*\/)|"((?:[^"]|"")*)"|'((?:[^']|'')*)'|\$(\d+)|(\d+(?:\.\d+)?)|([a-z_][a-z0-9_$]*)|(::|<>|!=|<=|>=|[\s\S])/gi

/** Cuts SQL into tokens, without spaces and comments. Enough for the SQL the fakes run. */
export function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  for (const match of sql.matchAll(pattern)) {
    const start = match.index
    const end = start + match[0].length
    if (match[1] !== undefined) {
      continue
    }
    if (match[2] !== undefined) {
      tokens.push({ kind: "quoted", text: match[2].replaceAll('""', '"'), start, end })
    } else if (match[3] !== undefined) {
      tokens.push({ kind: "string", text: match[3].replaceAll("''", "'"), start, end })
    } else if (match[4] !== undefined) {
      tokens.push({ kind: "param", text: match[4], start, end })
    } else if (match[5] !== undefined) {
      tokens.push({ kind: "number", text: match[5], start, end })
    } else if (match[6] !== undefined) {
      tokens.push({ kind: "word", text: match[6].toLowerCase(), start, end })
    } else {
      tokens.push({ kind: "symbol", text: match[0], start, end })
    }
  }
  return tokens
}

/** Cuts tokens into statements at the semicolons, leaving out the empty ones. */
export function splitStatements(tokens: readonly Token[]): Token[][] {
  const statements: Token[][] = []
  let current: Token[] = []
  for (const token of tokens) {
    if (token.kind === "symbol" && token.text === ";") {
      statements.push(current)
      current = []
    } else {
      current.push(token)
    }
  }
  statements.push(current)
  return statements.filter((statement) => statement.length > 0)
}

/** Writes a statement so that two that differ only by their layout are equal. */
export function normalize(sql: string): string {
  return splitStatements(tokenize(sql))
    .map((statement) => statement.map((token) => `${token.kind}:${token.text}`).join(" "))
    .join(" ; ")
}
