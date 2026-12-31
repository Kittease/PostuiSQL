// The SQL of PostgreSQL, as `src/sql` needs to know it. The lexical rules are those of its own lexer
// (src/backend/parser/scan.l), with standard_conforming_strings on.
import { type Dialect, quoteIdentifier } from "../../core/index.ts"
import { isKeyword } from "../../sql/keywords.ts"
import { classify, nesting } from "./classify.ts"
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
    operatorCharacters: "~!@#^&|`?+-*/%<>=",
    isKeyword,
  },
  words: {
    precedesPassword: (word) => /passw(?:or)?d"?$/i.test(word),
  },
  classify,
  nesting,
  quoteIdentifier,
  // Only ASCII, as in a database in UTF-8.
  foldIdentifier: (name) => name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase()),
  relationName: ({ schema, name }) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`,
  literal,
  asText: (expression, longest) =>
    longest === null ? `${expression}::text` : `${expression}::varchar(${longest})`,
  matches: (expression, placeholder) => `${expression}::text ILIKE ${placeholder}`,
  placeholder: (index) => `$${index}`,
  repeatsPlaceholders: false,
  ordersNulls: true,
}
