// Which words read as SQL syntax in SQLite. It lets most of its keywords be names, in any case, so a
// word that often names a column is only syntax after the words that make it so.

function words(list: string): string[] {
  return list.trim().split(/\s+/)
}

/**
 * Words that are never read as a bare table or column name, in lower case. SQLite refuses most of
 * them. It accepts the last ones, but not everywhere, or they would be mistaken for the syntax they
 * nearly always are: a table or a column named so needs quotes.
 */
export const reservedKeywords: ReadonlySet<string> = new Set(
  words(`
    add all alter and as autoincrement between case check collate commit constraint create default
    deferrable delete distinct drop else escape except exists foreign from group having in index
    insert intersect into is isnull join limit not nothing notnull null on or order primary
    references returning select set table then to transaction union unique update using values when
    where

    cast cross current_date current_time current_timestamp full indexed inner left natural outer
    raise right

    asc desc end false for glob like offset regexp true window
  `),
)

/** Every word that is syntax wherever it appears, in lower case, the reserved ones included. */
const keywords: ReadonlySet<string> = new Set([
  ...reservedKeywords,
  ...words(`
    abort after always analyze attach before begin by cascade conflict current deferred detach do
    each exclude exclusive explain following generated if immediate initially instead match
    materialized nulls of over partition pragma preceding range recursive reindex release rename
    replace restrict rollback rows savepoint trigger unbounded vacuum view virtual with without
  `),
])

const resolutions: ReadonlySet<string> = new Set(["fail", "ignore"])
const temporary: ReadonlySet<string> = new Set(["temp", "temporary"])
const column: ReadonlySet<string> = new Set(["column"])
const row: ReadonlySet<string> = new Set(["row"])
const key: ReadonlySet<string> = new Set(["key"])
const database: ReadonlySet<string> = new Set(["database"])

/** Words that usually name something, but are syntax right after the word they are listed under. */
const keywordsAfter: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["create", temporary],
  ["add", column],
  ["alter", column],
  ["drop", column],
  ["rename", column],
  ["primary", key],
  ["foreign", key],
  ["attach", database],
  ["detach", database],
  ["or", resolutions],
  ["conflict", resolutions],
  ["explain", new Set(["query"])],
  ["query", new Set(["plan"])],
  ["nulls", new Set(["first", "last"])],
  ["current", row],
  ["each", row],
  ["exclude", new Set(["no", "ties"])],
  ["no", new Set(["action", "others"])],
  ["without", new Set(["rowid"])],
  [")", new Set(["filter", "stored", "strict"])],
])

/**
 * Tells whether an unquoted word is syntax, given the word or symbol before it. Both are in lower
 * case. After a dot every word is a name, as in `o.key`.
 */
export function isKeyword(word: string, previous: string): boolean {
  if (previous === ".") return false
  return keywords.has(word) || keywordsAfter.get(previous)?.has(word) === true
}

/** Every word that can be syntax, in upper case and sorted. */
export const allKeywords: readonly string[] = [
  ...new Set([...keywords, ...[...keywordsAfter.values()].flatMap((after) => [...after])]),
]
  .map((word) => word.toUpperCase())
  .sort()

/**
 * Writes a name for use in SQL, quoted when SQLite or PostuiSQL would misread it bare. The case
 * needs no quotes: SQLite finds a name whatever its case.
 */
export function quoteIdentifier(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !keywords.has(name.toLowerCase())
    ? name
    : `"${name.replaceAll('"', '""')}"`
}
