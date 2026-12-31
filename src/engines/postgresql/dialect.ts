// The SQL of PostgreSQL, as `src/sql` needs to know it. The lexical rules are those of its own lexer
// (src/backend/parser/scan.l), with standard_conforming_strings on.
import type { Dialect } from "../../core/index.ts"
import { isKeyword } from "../../sql/keywords.ts"
import { classify, nesting } from "./classify.ts"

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
}
