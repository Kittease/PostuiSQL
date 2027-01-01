// The SQL of SQLite, as `src/sql` needs to know it. The lexical rules are those of its own tokenizer
// (https://sqlite.org/src/file/src/tokenize.c).
import type { Dialect } from "../../core/index.ts"
import { classify, nesting } from "./classify.ts"
import { completionWords } from "./completion-words.ts"
import { isKeyword, quoteIdentifier, reservedKeywords } from "./keywords.ts"
import { literal } from "./literal.ts"

/** Whether a word is a name as it was typed, and not a symbol or syntax. */
function isName(word: string): boolean {
  return /^["`[\w\u0080-\uffff]/.test(word) && !isKeyword(word.toLowerCase(), "")
}

/** The dialect of SQLite. */
export const sqliteDialect: Dialect = {
  lexical: {
    // Only a line feed ends it. A carriage return before one belongs to the line break.
    lineComment: /--(?:[^\n\r]|\r(?!\n))*/y,
    nestedComments: false,
    stringStart: /[Xx]?'/y,
    hasEscapes: () => false,
    dollarQuotes: false,
    quotedNameStart: /["`[]/y,
    positionalParameter: /\?\d*/y,
    namedParameter: /[:@$][\w$\u0080-\uffff]+/y,
    operatorCharacters: "-+*/%=<>!|&~",
    operator: /->>|->|\|\||<<|<=|<>|>>|>=|==|!=|[-+*/%=<>|&~]/y,
    variable: null,
    executedComment: null,
    delimiterCommand: null,
    isKeyword,
  },
  words: {
    // Of the versions of SQLite that encrypt a file: `PRAGMA key = '...'`, `ATTACH ... KEY '...'`.
    // A column named `key` is common, so what comes before it counts.
    precedesPassword: (word, previous) =>
      /^(?:re|hex|hexre|text|textre)key$/i.test(word) ||
      (/^key$/i.test(word) && (/^pragma$/i.test(previous) || isName(previous))) ||
      (word === "(" && /^(?:re|hex|hexre|text|textre)?key$/i.test(previous)),
    isReserved: (word) => reservedKeywords.has(word),
    looserThanAnd: new Set(),
    completion: completionWords,
    format: {
      unaryOperators: new Set(["-", "+", "~"]),
      values: new Set([
        "current_date",
        "current_time",
        "current_timestamp",
        "end",
        "false",
        "null",
        "true",
      ]),
      functions: new Set(["cast", "glob", "if", "raise", "replace"]),
      keywordsAfterAs: new Set(["materialized", "not", "select", "values", "with"]),
      // The statements of a trigger.
      keepsBodies: true,
    },
  },
  classify,
  nesting,
  quoteIdentifier,
  foldIdentifier: (name) => name,
  ignoresNameCase: true,
  // Always with its schema: a temporary table hides the one of the file that has the same name.
  relationName: ({ schema, name }) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`,
  literal: (value, typeOid) => literal(value, typeOid),
  asText: (expression, longest) => {
    const text = `CAST(${expression} AS TEXT)`
    return longest === null ? text : `substr(${text}, 1, ${longest})`
  },
  // LIKE ignores the case of the letters from A to Z only.
  matches: (expression, placeholder) =>
    `CAST(${expression} AS TEXT) LIKE ${placeholder} ESCAPE '\\'`,
  placeholder: (index) => `?${index}`,
  repeatsPlaceholders: false,
  ordersNulls: true,
  booleans: ["0", "1"],
  isSystemSchema: () => false,
  searchedFirst: ["temp"],
  // The right to write is asked for at once: halfway, another program could have taken it.
  transaction: { begin: "BEGIN IMMEDIATE", commit: "COMMIT", rollback: "ROLLBACK" },
  commits: () => false,
  identityOverride: "",
  defaultRow: "DEFAULT VALUES",
}
