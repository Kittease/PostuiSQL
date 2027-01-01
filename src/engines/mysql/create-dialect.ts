// What the SQL of MySQL and MariaDB has in common, which is most of it.
import type { CompletionWords, Dialect } from "../../core/index.ts"
import { classify, nesting } from "./classify.ts"
import { commits } from "./commits.ts"
import { formatWords } from "./format-words.ts"
import { createLiteral } from "./literal.ts"
import { precedesPassword } from "./passwords.ts"
import type { Keywords } from "./words.ts"

/** What one of them does not write as the other. */
export interface DialectParts {
  readonly keywords: Keywords
  readonly completion: CompletionWords
  /** What opens a comment that the server runs: see `LexicalRules.executedComment`. */
  readonly executedComment: RegExp
  /** Whether the body of a routine in another language can be between `$$` and `$$`. */
  readonly dollarQuotes: boolean
  /** Whether JSON is a type of its own, which no string is equal to. */
  readonly comparesJson: boolean
}

const systemSchemas: ReadonlySet<string> = new Set([
  "information_schema",
  "mysql",
  "performance_schema",
  "sys",
])

/**
 * Makes the dialect of a server of the family. Its lexical rules are those of its own lexer
 * (sql/sql_lex.cc) for the `sql_mode` that the connections of PostuiSQL ask for, which has neither
 * `ANSI_QUOTES` nor `NO_BACKSLASH_ESCAPES`.
 */
export function createDialect({
  keywords,
  completion,
  executedComment,
  dollarQuotes,
  comparesJson,
}: DialectParts): Dialect {
  const { isKeyword, isReserved, all } = keywords

  /**
   * A word that is rarely a name gets quotes too, though the server does not need them: the formatter
   * would write it in upper case, which is another table on most servers.
   */
  function quoteIdentifier(name: string): string {
    const word = name.toLowerCase()
    const isPlain = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !isReserved(word) && !all.has(word)
    return isPlain ? name : `\`${name.replaceAll("`", "``")}\``
  }

  return {
    lexical: {
      // `--` needs a space after it: `5--1` is 6. Only a line feed ends the comment.
      lineComment: /(?:#|--(?=[ \t-\r]|$))(?:[^\n\r]|\r(?!\n))*/y,
      nestedComments: false,
      stringStart: /[BbNnXx]?'|"/y,
      hasEscapes: (opening) => !/^[BbXx]/.test(opening),
      dollarQuotes,
      quotedNameStart: /`/y,
      positionalParameter: /\?/y,
      namedParameter: /:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/y,
      operatorCharacters: "+-*/%^&|~!<>=:",
      operator: /<=>|->>|<<|>>|<>|<=|>=|!=|&&|\|\||->|:=|[-+*/%^&|~!<>=]/y,
      variable:
        /@@?(?:[\w$.\u0080-\uffff]+|'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`(?:[^`]|``)*`)/y,
      executedComment,
      // The client of both reads it on a line of its own. The server never sees it.
      delimiterCommand: /delimiter[ \t]+(\S+)[^\n\r]*/iy,
      isKeyword,
    },
    words: {
      precedesPassword,
      isReserved,
      // `||` is OR, unless `sql_mode` has `PIPES_AS_CONCAT`: the parentheses change nothing then.
      looserThanAnd: new Set(["||", "xor", ":="]),
      completion,
      format: formatWords,
    },
    classify,
    nesting,
    quoteIdentifier,
    // The names of tables keep their case, which counts on most servers.
    foldIdentifier: (name) => name,
    // The completion is more useful when it finds a table typed in another case, as on macOS and
    // Windows. Columns never depend on it.
    ignoresNameCase: true,
    relationName: ({ schema, name }) => `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`,
    literal: createLiteral(comparesJson),
    asText: (expression, longest) =>
      longest === null
        ? `CAST(${expression} AS CHAR)`
        : `LEFT(CAST(${expression} AS CHAR), ${longest})`,
    // The collation of a column may tell the cases apart.
    matches: (expression, placeholder) =>
      `LOWER(CAST(${expression} AS CHAR)) LIKE LOWER(${placeholder})`,
    placeholder: () => "?",
    repeatsPlaceholders: true,
    ordersNulls: false,
    booleans: ["0", "1"],
    isSystemSchema: (schema) => systemSchemas.has(schema.toLowerCase()),
    searchedFirst: [],
    transaction: { begin: "START TRANSACTION", commit: "COMMIT", rollback: "ROLLBACK" },
    commits,
    identityOverride: "",
    defaultRow: "() VALUES ()",
  }
}
