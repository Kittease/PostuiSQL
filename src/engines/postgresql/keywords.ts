// Which words read as SQL syntax. The words come from the keyword list of PostgreSQL 18
// (src/include/parser/kwlist.h).

function words(list: string): string[] {
  return list.trim().split(/\s+/)
}

/** Words PostgreSQL never accepts as a bare table or column name, in lower case. */
export const reservedKeywords: ReadonlySet<string> = new Set(
  words(`
    all analyse analyze and any array as asc asymmetric both case cast check collate column
    constraint create current_catalog current_date current_role current_time current_timestamp
    current_user default deferrable desc distinct do else end except false fetch for foreign from
    grant group having in initially intersect into lateral leading limit localtime localtimestamp
    not null offset on only or order placing primary references returning select session_user some
    symmetric system_user table then to trailing true union unique user using variadic when where
    window with

    authorization binary collation concurrently cross current_schema freeze full ilike inner is
    isnull join left like natural notnull outer overlaps right similar tablesample verbose
  `),
)

/**
 * Every word that is syntax wherever it appears, in lower case: the reserved ones, and those
 * PostgreSQL allows as names but that are rarely used so. Words that often name a column (`type`,
 * `name`, `key`, `role`, `time`), built-in types and functions (`int`, `coalesce`) are left out.
 */
export const keywords: ReadonlySet<string> = new Set([
  ...reservedKeywords,
  ...words(`
    abort add after alter always at atomic attach before begin between by call cascade checkpoint
    close cluster commit committed conflict copy cube current cycle deallocate declare deferred
    delete detach disable discard drop each enable escape exclude excluding execute exists explain
    extension filter first following force function generated grouping if immediate immutable
    include including increment index inherit inherits insert instead isolation last leakproof
    listen lock locked logged matched materialized maxvalue merge minvalue nothing notify nowait
    nulls of ordinality others over overriding owned parallel partition preceding prepare procedure
    range reassign recursive refresh reindex release rename repeatable replace reset restart
    restrict returns revoke rollback rollup row rows savepoint schema security sequence
    serializable set setof sets show skip stable stored strict tablespace temp temporary ties
    transaction trigger truncate uescape unbounded uncommitted unlisten unlogged until update
    vacuum validate values view volatile within without
  `),
])

const schemaObjects: ReadonlySet<string> = new Set(
  words("database domain language policy publication role rule server subscription type"),
)
const key: ReadonlySet<string> = new Set(["key"])
const time: ReadonlySet<string> = new Set(["time"])

/** Words that usually name something, but are syntax right after the word they are listed under. */
const keywordsAfter: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["create", schemaObjects],
  ["alter", schemaObjects],
  ["drop", schemaObjects],
  ["primary", key],
  ["foreign", key],
  ["at", time],
  ["with", time],
  ["without", time],
  ["time", new Set(["zone"])],
  ["no", new Set(["action"])],
  ["isolation", new Set(["level"])],
])

/**
 * Tells whether an unquoted word is syntax, given the word or symbol before it. Both are in lower
 * case. After a dot every word is a name, as in `o.order`.
 */
export function isKeyword(word: string, previous: string): boolean {
  if (previous === ".") return false
  return keywords.has(word) || keywordsAfter.get(previous)?.has(word) === true
}
