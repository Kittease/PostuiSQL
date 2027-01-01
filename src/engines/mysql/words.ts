// How MySQL and MariaDB tell syntax from names. Each of them gives its own lists of words.

/** Cuts a list of words that are separated by spaces and line breaks. */
export function words(list: string): string[] {
  return list.trim().split(/\s+/)
}

/** The words of a server, in lower case. */
export interface WordLists {
  /** Every word that the server never accepts as a bare table or column name. */
  readonly reserved: readonly string[]
  /** Words that the server allows as names, but that are rarely used so. */
  readonly syntax: readonly string[]
}

/** What the dialect knows of the words of a server. */
export interface Keywords {
  /** Whether a word, in lower case, can never be a bare name. */
  readonly isReserved: (word: string) => boolean
  /** Whether an unquoted word is syntax, given the word or symbol before it, both in lower case. */
  readonly isKeyword: (word: string, previous: string) => boolean
  /** Every word that is syntax, wherever it appears or almost. */
  readonly all: ReadonlySet<string>
}

/**
 * Reserved words that read as types and functions, such as `int` and `rank`. They need quotes to be a
 * name, but are not syntax: as in PostgreSQL, nothing changes their case.
 */
const typesAndFunctions: ReadonlySet<string> = new Set(
  words(`
    bigint binary blob char character dec decimal double float float4 float8 int int1 int2 int3 int4
    int8 integer long longblob longtext mediumblob mediumint mediumtext middleint numeric precision
    real smallint tinyblob tinyint tinytext unsigned varbinary varchar varcharacter varying vector
    zerofill

    cume_dist dense_rank first_value json_table lag last_value lead nth_value ntile percent_rank rank
    row_number
  `),
)

/** Words that both servers allow as names, but that are rarely used so. */
export const sharedSyntax: readonly string[] = words(`
  after any auto_increment begin cascaded commit committed deallocate definer discard do dumpfile
  duplicate end ends escape execute flush following handler identified install invoker isolation
  less locked modify nowait offset partitions preceding prepare reorganize repair repeatable returns
  rollback rollup savepoint serializable skip some sql_buffer_result sql_no_cache starts stored
  subpartition subpartitions tablespace temporary temptable than truncate unbounded uncommitted
  undefined uninstall until virtual without xa
`)

const schemaObjects: readonly string[] = words("event role server user view")

const counters: readonly string[] = words("status variables")

const scopes: readonly string[] = words("global local session")

/** What can start a statement, after nothing or after another one. */
const starts: ReadonlySet<string> = new Set(
  words("binlog cache checksum clone help import merge reset restart shutdown start stop"),
)

/** Words that usually name something, but are syntax right after the word they are listed under. */
const syntaxAfter: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["", starts],
  [";", starts],
  ["create", new Set([...schemaObjects, ...words("aggregate algorithm package sequence")])],
  ["replace", new Set([...schemaObjects, ...words("aggregate algorithm package sequence")])],
  ["alter", new Set([...schemaObjects, ...words("algorithm online sequence")])],
  ["drop", new Set([...schemaObjects, ...words("package sequence")])],
  ["definer", new Set(["view"])],
  ["invoker", new Set(["view"])],
  [
    "show",
    new Set([
      ...schemaObjects,
      ...counters,
      ...scopes,
      ...words(`
        binlog charset collation columns count engine engines errors events extended fields full
        grants indexes open plugins privileges processlist replica replicas slave tables triggers
        warnings
      `),
    ]),
  ],
  ["full", new Set(words("columns fields processlist tables"))],
  ["global", new Set([...counters, "transaction"])],
  ["session", new Set([...counters, "transaction"])],
  [
    "set",
    new Set([
      ...scopes,
      ...words("charset names password persist persist_only role statement transaction"),
    ]),
  ],
  ["start", new Set(words("replica slave transaction"))],
  ["stop", new Set(words("replica slave"))],
  ["commit", new Set(["work"])],
  ["rollback", new Set(["work"])],
  ["begin", new Set(["work"])],
  ["lock", new Set(words("instance tables"))],
  ["unlock", new Set(words("instance tables"))],
  ["flush", new Set(words("hosts local logs privileges status tables"))],
  ["all", new Set(["privileges"])],
  ["explain", new Set(words("extended format"))],
  ["analyze", new Set(words("format local"))],
  ["isolation", new Set(["level"])],
  ["read", new Set(["only"])],
  ["with", new Set(words("consistent parser"))],
  ["consistent", new Set(["snapshot"])],
  ["for", new Set(["share"])],
  ["share", new Set(["mode"])],
  ["delete", new Set(["quick"])],
  ["low_priority", new Set(["quick"])],
  ["not", new Set(["found"])],
  ["no", new Set(["action"])],
  // MATCH (a) AGAINST ('b' IN BOOLEAN MODE)
  [")", new Set(["against"])],
  ["natural", new Set(["language"])],
  ["in", new Set(words("boolean share"))],
  ["boolean", new Set(["mode"])],
  ["language", new Set(["mode"])],
])

/** What the name of a table follows. */
const beforeNames: ReadonlySet<string> = new Set(
  words("exists from into join references table truncate update view"),
)

/** What can follow one of them and is not a name, as in `FOR UPDATE SKIP LOCKED`. */
const neverNames: ReadonlySet<string> = new Set(words("dumpfile nowait of skip wait"))

/** Makes what the dialect of a server has to know of its words. */
export function createKeywords({ reserved, syntax }: WordLists): Keywords {
  const reservedWords: ReadonlySet<string> = new Set(reserved)
  const all: ReadonlySet<string> = new Set([
    ...reserved.filter((word) => !typesAndFunctions.has(word)),
    ...syntax,
  ])

  function isKeyword(word: string, previous: string): boolean {
    // After a dot every word is a name, as in `o.order`.
    if (previous === ".") return false
    // ON DUPLICATE KEY UPDATE a = VALUES(a)
    if (word === "values" && /^[-+*/%=]$/.test(previous)) return false
    if (reservedWords.has(word)) return all.has(word)
    // `FROM end` reads a table, whose name must keep its case.
    if (beforeNames.has(previous) && !neverNames.has(word)) return false
    return all.has(word) || syntaxAfter.get(previous)?.has(word) === true
  }

  return { isReserved: (word) => reservedWords.has(word), isKeyword, all }
}
