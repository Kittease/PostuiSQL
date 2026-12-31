import type { Classification, Dialect } from "../dialect.ts"

/** The keywords of `inventedDialect`. */
const keywords: ReadonlySet<string> = new Set(["fetch", "erase", "body", "done", "secret"])

function classify(words: string[]): Classification {
  const erases = words[0] === "erase"
  return {
    kind: erases ? "delete" : words[0] === "fetch" ? "select" : "other",
    wrappable: !erases,
    writes: erases,
    risks: erases ? ["delete-without-where"] : [],
  }
}

/**
 * A dialect that no engine has, and that differs from PostgreSQL in each of its rules. A test that
 * gives it finds the code that does not follow the dialect it receives.
 */
export const inventedDialect: Dialect = {
  lexical: {
    lineComment: /#[^\n\r]*/y,
    nestedComments: false,
    stringStart: /['"]/y,
    hasEscapes: () => true,
    dollarQuotes: false,
    quotedNameStart: /`/y,
    positionalParameter: /\?/y,
    operatorCharacters: "+-*/<>=!",
    isKeyword: (word) => keywords.has(word),
  },
  words: {
    precedesPassword: (word, previous) => word === "BY" && previous === "SECRET",
  },
  classify,
  nesting: (words) => {
    const last = words.at(-1)
    return last === "body" ? 1 : last === "done" ? -1 : 0
  },
}
