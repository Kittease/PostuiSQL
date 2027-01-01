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

function quoted(name: string): string {
  return `\`${name.replaceAll("`", "``")}\``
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
    namedParameter: /[:&][a-z]+/y,
    operatorCharacters: "+-*/<>=!",
    operator: /<>|[<>!]=|[-+*/<>=!]/y,
    variable: /%\w+/y,
    executedComment: /\/\*>/y,
    delimiterCommand: /until +(\S+)[^\n]*/y,
    isKeyword: (word) => keywords.has(word),
  },
  words: {
    precedesPassword: (word, previous) => word === "BY" && previous === "SECRET",
    isReserved: (word) => word === "fetch",
    looserThanAnd: new Set(["/"]),
    completion: {
      statementStarts: ["FETCH", "ERASE"],
      queryStarts: ["FETCH"],
      expressionStarts: ["NOTHING"],
      relationStarts: ["EVERY"],
      explainOptions: ["SLOWLY"],
      clauses: new Map([["from", ["KEEPING"]]]),
      following: new Map([["body", ["OF"]]]),
      values: new Set(["done"]),
      keywords: ["BODY", "DONE", "ERASE", "FETCH", "SECRET"],
      functions: [
        { name: "tally", signature: "(value)", returnsRows: false },
        { name: "spread", signature: "(list)", returnsRows: true },
      ],
    },
    format: {
      unaryOperators: new Set(["!"]),
      values: new Set(["done"]),
      functions: new Set(["secret"]),
      keywordsAfterAs: new Set(["body"]),
      keepsBodies: true,
    },
  },
  classify,
  nesting: (words) => {
    const last = words.at(-1)
    return last === "body" ? 1 : last === "done" ? -1 : 0
  },
  quoteIdentifier: quoted,
  foldIdentifier: (name) => name,
  ignoresNameCase: true,
  relationName: ({ schema, name }) => `${quoted(schema)}.${quoted(name)}`,
  literal: (value) =>
    value === null ? "NULL" : `"${value.replaceAll("\\", "\\\\").replaceAll('"', '""')}"`,
  asText: (expression, longest) => {
    const text = `CAST(${expression} AS CHAR)`
    return longest === null ? text : `LEFT(${text}, ${longest})`
  },
  matches: (expression, placeholder) => `UPPER(${expression}) LIKE UPPER(${placeholder})`,
  placeholder: () => "?",
  repeatsPlaceholders: true,
  ordersNulls: false,
  booleans: ["f", "t"],
  isSystemSchema: (schema) => schema === "hidden",
  searchedFirst: ["hidden"],
  transaction: { begin: "OPEN", commit: "KEEP", rollback: "DROP IT" },
  commits: (kind) => kind === "ddl",
  identityOverride: "FORCING IDS",
  defaultRow: "() VALUES ()",
}
