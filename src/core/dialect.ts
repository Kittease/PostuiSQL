// How an engine writes its SQL, as `src/sql` needs to know it.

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

/** A reason to ask before running. `drop` includes `ALTER TABLE ... DROP COLUMN`. */
export type StatementRisk = "update-without-where" | "delete-without-where" | "drop" | "truncate"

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
 * numbers, `:name` and block comments are written the same in every engine.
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
  /** What opens a quoted name: its prefix, if any, and its quote, which also closes it. */
  readonly quotedNameStart: RegExp
  /** A parameter as the server takes it, such as `$1`. */
  readonly positionalParameter: RegExp
  /** Every character that an operator can have. */
  readonly operatorCharacters: string
  /**
   * Whether an unquoted word is syntax, given the word or symbol before it. Both are in lower case,
   * and there is an empty text before the first one.
   */
  readonly isKeyword: (word: string, previous: string) => boolean
}

/** The words of an engine that mean something to PostuiSQL. */
export interface DialectWords {
  /**
   * Whether the string that follows two words is a password, as after `IDENTIFIED BY`. They are as
   * they were typed, quotes included, and `previous` is empty when `word` is the first one.
   */
  readonly precedesPassword: (word: string, previous: string) => boolean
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
   * comments. A quoted name or a string keeps its quotes, so it is never mistaken for syntax.
   */
  readonly classify: (words: string[]) => Classification
  /**
   * Whether the last word of a statement opens (1) or closes (-1) a part where a semicolon does not
   * end it, such as the body of a function, or does neither (0). `depth` is how many are open.
   */
  readonly nesting: (words: string[], depth: number) => number
}
