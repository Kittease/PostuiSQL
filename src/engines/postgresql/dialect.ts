// The SQL of PostgreSQL, as `src/sql` needs to know it. The lexical rules are those of its own lexer
// (src/backend/parser/scan.l), with standard_conforming_strings on.
import { type Dialect, quoteIdentifier } from "../../core/index.ts"
import { classify, nesting } from "./classify.ts"
import { completionWords } from "./completion-words.ts"
import { formatWords } from "./format-words.ts"
import { isKeyword, reservedKeywords } from "./keywords.ts"
import { literal } from "./literal.ts"

/** The dialect of `postgresqlEngine`. */
export const postgresqlDialect: Dialect = {
  lexical: {
    lineComment: /--[^\n\r]*/y,
    nestedComments: true,
    stringStart: /(?:[EeBbXxNn]|[Uu]&)?'/y,
    hasEscapes: (opening) => opening.startsWith("E") || opening.startsWith("e"),
    dollarQuotes: true,
    quotedNameStart: /(?:[Uu]&)?"/y,
    positionalParameter: /\$\d+/y,
    namedParameter: /:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/y,
    operatorCharacters: "~!@#^&|`?+-*/%<>=",
    operator: null,
    variable: null,
    executedComment: null,
    delimiterCommand: null,
    isKeyword,
  },
  words: {
    precedesPassword: (word) => /passw(?:or)?d"?$/i.test(word),
    isReserved: (word) => reservedKeywords.has(word),
    looserThanAnd: new Set(),
    completion: completionWords,
    format: formatWords,
  },
  classify,
  nesting,
  quoteIdentifier,
  // Only ASCII, as in a database in UTF-8.
  foldIdentifier: (name) => name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()),
  ignoresNameCase: false,
  relationName: ({ schema, name }) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`,
  literal,
  asText: (expression, longest) =>
    longest === null ? `${expression}::text` : `${expression}::varchar(${longest})`,
  matches: (expression, placeholder) => `${expression}::text ILIKE ${placeholder}`,
  placeholder: (index) => `$${index}`,
  repeatsPlaceholders: false,
  ordersNulls: true,
  booleans: ["f", "t"],
  // The catalog of a connection has no temporary schema but its own, which is of the user.
  isSystemSchema: (schema) => schema === "information_schema" || /^pg_(?!temp_)/.test(schema),
  searchedFirst: ["pg_catalog"],
  transaction: { begin: "BEGIN", commit: "COMMIT", rollback: "ROLLBACK" },
  // What cannot be undone, such as VACUUM, is refused in a transaction.
  commits: () => false,
  identityOverride: "OVERRIDING SYSTEM VALUE",
  defaultRow: "DEFAULT VALUES",
}
