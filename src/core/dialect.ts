// How an engine writes its SQL, as `src/sql` needs to know it.
import type { RelationRef } from "./catalog.ts"
import type { Value } from "./result.ts"

/**
 * What a statement is.
 *
 * - `select`: `SELECT`, `VALUES`, `TABLE`, with or without `WITH` or parentheses.
 * - `insert`, `update`, `delete`: with or without `WITH`.
 * - `ddl`: whatever changes the schema or its rights, and `TRUNCATE`.
 * - `transaction`: `BEGIN`, `COMMIT`, `SAVEPOINT`... but not `SET TRANSACTION`.
 * - `set`: `SET` and `RESET` in all their forms.
 * - `other`: the rest, such as `EXPLAIN`, `MERGE`, `COPY`, `CALL`, `DO`, `SHOW`.
 */
export type StatementKind =
  "select" | "insert" | "update" | "delete" | "ddl" | "transaction" | "set" | "other"

/**
 * A reason to ask before running.
 *
 * - `drop` includes `ALTER TABLE ... DROP COLUMN`.
 * - `replace`: a row that is written deletes those with the same key, as `REPLACE INTO` does.
 * - `damage`: a setting with which the database can be corrupted.
 */
export type StatementRisk =
  "update-without-where" | "delete-without-where" | "drop" | "truncate" | "replace" | "damage"

/** What the text of a statement tells about it. */
export interface Classification {
  kind: StatementKind
  /** True when it can run as `SELECT * FROM (<text>) AS q` and still mean the same. */
  wrappable: boolean
  /**
   * True when the text shows that it changes data or the schema, or locks rows. False is not a
   * promise: `SELECT f()`, `CALL`, `DO` and `EXECUTE` may write. Only a read-only transaction on
   * the server prevents that.
   */
  writes: boolean
  /** The risks in the order of the text. `splitStatements` gives each once. */
  risks: StatementRisk[]
}

/**
 * How a text is cut into tokens. Every pattern is sticky (`y`): it is tried at one place. Words,
 * numbers and block comments are written the same in every engine.
 */
export interface LexicalRules {
  /** A line comment, without the line break that ends it. */
  readonly lineComment: RegExp
  /** Whether a block comment can hold others. */
  readonly nestedComments: boolean
  /** What opens a string: its prefix, if any, and its quote, which also closes it. */
  readonly stringStart: RegExp
  /** Whether a backslash escapes the next character in a string opened by this text. */
  readonly hasEscapes: (opening: string) => boolean
  /** Whether `$$a$$` and `$tag$a$tag$` are strings. */
  readonly dollarQuotes: boolean
  /**
   * What opens a quoted name: its prefix, if any, and its quote. The same quote closes it, apart
   * from `[`, which `]` closes.
   */
  readonly quotedNameStart: RegExp
  /** A parameter as the server takes it, such as `$1`. */
  readonly positionalParameter: RegExp
  /** A parameter with a name, such as `:name`: one character, then the name. */
  readonly namedParameter: RegExp
  /** Every character that an operator can have. */
  readonly operatorCharacters: string
  /**
   * One operator, for an engine with a fixed list of them: it reads `a!=-1` as `a != -1`. Null when
   * any run of `operatorCharacters` is an operator, as for PostgreSQL.
   */
  readonly operator: RegExp | null
  /** A variable with its mark, or the host of an account, such as `@a`, `@@global.a` and `@'a'`. */
  readonly variable: RegExp | null
  /**
   * What opens a comment that the server runs, such as `/*!50001`, up to where its SQL starts. What
   * is inside is read as any other SQL, or a write could hide there.
   */
  readonly executedComment: RegExp | null
  /**
   * The line of a client, not of the server, that changes what ends a statement, such as
   * `DELIMITER $$`. Its first group is what ends them from there on. It is read as a comment.
   */
  readonly delimiterCommand: RegExp | null
  /**
   * Whether an unquoted word is syntax, given the word or symbol before it. Both are in lower case,
   * and there is an empty text before the first one.
   */
  readonly isKeyword: (word: string, previous: string) => boolean
}

/** A function that the completion offers. */
export interface KnownFunction {
  readonly name: string
  /** Its arguments, in parentheses. */
  readonly signature: string
  /** True when it returns rows, so that it can follow `FROM`. */
  readonly returnsRows: boolean
}

/**
 * What the completion offers besides the names of the catalog. What is offered is in upper case,
 * apart from the functions and the names of settings, and the likeliest comes first. What it is
 * looked up by is in lower case.
 */
export interface CompletionWords {
  /** What can start a statement. */
  readonly statementStarts: readonly string[]
  /** What can start a query, or what `WITH` ends with. */
  readonly queryStarts: readonly string[]
  /** What can start an expression. */
  readonly expressionStarts: readonly string[]
  /** What can come before a relation in `FROM`. */
  readonly relationStarts: readonly string[]
  /** What can come between `EXPLAIN` and its statement. */
  readonly explainOptions: readonly string[]
  /** What usually follows a name or a value, by the clause it is in. */
  readonly clauses: ReadonlyMap<string, readonly string[]>
  /** What must follow a keyword, or two, that is not complete alone. */
  readonly following: ReadonlyMap<string, readonly string[]>
  /**
   * The keywords that end an expression, as a value does. With `default` among them, it is offered
   * where a value is written.
   */
  readonly values: ReadonlySet<string>
  /** Every single keyword, sorted. */
  readonly keywords: readonly string[]
  /** The functions used most. */
  readonly functions: readonly KnownFunction[]
}

/** The words that the formatter does not write as the others. All are in lower case. */
export interface FormatWords {
  /** The operators that can have nothing on their left, as in `-1`. */
  readonly unaryOperators: ReadonlySet<string>
  /** The keywords that are values: an operator after them has something on its left. */
  readonly values: ReadonlySet<string>
  /** The keywords written like a function: no space before the bracket. */
  readonly functions: ReadonlySet<string>
  /** The keywords that stay so after `AS`. Any other is the name of a column: `AS first`. */
  readonly keywordsAfterAs: ReadonlySet<string>
  /** Whether a statement that holds others, such as `CREATE PROCEDURE`, stays as it was written. */
  readonly keepsBodies: boolean
}

/** The words of an engine that mean something to PostuiSQL. */
export interface DialectWords {
  /**
   * Whether the string that follows two words is a password, as after `IDENTIFIED BY`. They are as
   * they were typed, quotes included, and `previous` is empty when `word` is the first one.
   */
  readonly precedesPassword: (word: string, previous: string) => boolean
  /** Whether a word, in lower case, can never name a table or a column without quotes. */
  readonly isReserved: (word: string) => boolean
  /**
   * The operators besides `OR` that bind less tightly than `AND`, in lower case, such as the `||` of
   * MySQL. A condition that has one goes between parentheses before another is added to it.
   */
  readonly looserThanAnd: ReadonlySet<string>
  readonly completion: CompletionWords
  readonly format: FormatWords
}

/**
 * What a literal is written for:
 *
 * - `condition`: to compare it with a column, in a filter that the user reads and edits.
 * - `change`: in a statement of the change queue, where it must mean what the parameter means.
 * - `export`: in an `INSERT` of an export, to assign it to a column of its type.
 */
export type LiteralUse = "condition" | "change" | "export"

/** The statements around those that are written together, without a semicolon. */
export interface TransactionWords {
  readonly begin: string
  readonly commit: string
  readonly rollback: string
}

/**
 * The SQL of an engine. The functions that read or write SQL receive one, and never have a default:
 * with the rules of another engine, they would miss a risk or a write.
 *
 * Pass it whole, and never compare two of them with `===`: the native build may copy one.
 */
export interface Dialect {
  readonly lexical: LexicalRules
  readonly words: DialectWords
  /**
   * Tells what a statement does. It is given as words: its tokens in lower case, without spaces and
   * comments. A quoted name or a string keeps its quotes, so it is never mistaken for syntax. What
   * opens and closes a comment that the server runs is there too.
   */
  readonly classify: (words: string[]) => Classification
  /**
   * Whether the last word of a statement opens (1) or closes (-1) a part where a semicolon does not
   * end it, such as the body of a function, or does neither (0). `depth` is how many are open.
   */
  readonly nesting: (words: string[], depth: number) => number
  /** Writes the name of a column, a table or a schema, with quotes when it needs them. */
  readonly quoteIdentifier: (name: string) => string
  /** The name that a word without quotes stands for: PostgreSQL reads `Orders` as `orders`. */
  readonly foldIdentifier: (name: string) => string
  /** Whether a name finds `Orders` whatever its case, even in quotes: `orders` and `"ORDERS"`. */
  readonly ignoresNameCase: boolean
  /** Writes the name of a relation, with its schema when the engine has schemas. */
  readonly relationName: (relation: RelationRef) => string
  /**
   * Writes a value, as `Row` has it. A type only makes it nicer to read: without quotes for a number,
   * for example. `typeOid` is 0 when the type is not known.
   */
  readonly literal: (value: Value, typeOid: number, use: LiteralUse) => string
  /** Converts an expression to text, cut after `longest` characters unless it is null. */
  readonly asText: (expression: string, longest: number | null) => string
  /**
   * Compares the text of an expression with the pattern that a parameter holds, whatever the case.
   * In the pattern, `%` is any text, `_` any character, and a backslash comes before one of these
   * that is only itself.
   */
  readonly matches: (expression: string, placeholder: string) => string
  /** The parameter that takes the value of that number, from 1: `$1`, or `?` for each of them. */
  readonly placeholder: (index: number) => string
  /**
   * Whether a parameter has no number, as `?`: the values are then sent in the order of the text, and
   * one that is used twice is sent twice.
   */
  readonly repeatsPlaceholders: boolean
  /** Whether a sort can say where nulls go, with `NULLS FIRST` and `NULLS LAST`. */
  readonly ordersNulls: boolean
  /** The text of the values that `FALSE` and `TRUE` are: `f` and `t`, or `0` and `1`. */
  readonly booleans: readonly [no: string, yes: string]
  /** Whether a schema is one of the server itself, given its name in the catalog of a connection. */
  readonly isSystemSchema: (schema: string) => boolean
  /**
   * The schemas where the server looks for a name without a schema before those of the search path,
   * unless the path has them.
   */
  readonly searchedFirst: readonly string[]
  readonly transaction: TransactionWords
  /**
   * Whether a statement commits the transaction that it runs in, without being `COMMIT`, as
   * `CREATE TABLE` does on some servers: nothing that came before it can be undone any more.
   */
  readonly commits: (kind: StatementKind, text: string) => boolean
  /**
   * What an `INSERT` needs between its columns and `VALUES` to write in an identity column that the
   * server always numbers itself, or an empty text when it needs nothing.
   */
  readonly identityOverride: string
  /** What follows the table in an `INSERT` that gives every column its default. */
  readonly defaultRow: string
}
