// What the completion offers for SQLite besides the names of the catalog.
import type { CompletionWords, KnownFunction } from "../../core/index.ts"
import { allKeywords } from "./keywords.ts"
import { pragmaNames } from "./pragmas.ts"

function phrases(list: string): string[] {
  return list.split(",").map((phrase) => phrase.trim().toUpperCase())
}

const queryStarts: readonly string[] = phrases(
  "select, insert into, update, delete from, replace into, values, with",
)

const joins = "join, left join, inner join, right join, full join, cross join"
const conditions = "and, or, is null, is not null, in, not in, like, glob, between, collate nocase"
const queryEnd = "group by, having, order by, limit, union, union all"

const clauseWords: ReadonlyMap<string, readonly string[]> = new Map([
  ["select", phrases(`from, as, over, filter, when, then, else, end, ${conditions}`)],
  ["from", phrases(`where, ${joins}, as, using, on, set, ${queryEnd}, returning, indexed by`)],
  ["join", phrases(`on, using, as, where, ${joins}, ${queryEnd}`)],
  ["using", phrases(`where, ${joins}, on, as, ${queryEnd}, returning`)],
  ["on", phrases(`${conditions}, where, ${joins}, ${queryEnd}`)],
  ["where", phrases(`${conditions}, ${queryEnd}, returning`)],
  ["group", phrases("having, order by, limit, union, union all")],
  ["having", phrases(`${conditions}, order by, limit, union, union all`)],
  ["order", phrases("desc, asc, nulls last, nulls first, limit, collate nocase")],
  ["limit", phrases("offset")],
  ["update", phrases("set, as")],
  ["set", phrases("where, from, returning, and, or, when, then, else, end")],
  ["into", phrases("values, select, default values, as, on conflict, returning")],
  ["values", phrases("on conflict, returning")],
  ["conflict", phrases("do nothing, do update set, where, returning")],
  ["returning", phrases("as")],
  ["table", phrases("add column, drop column, rename column, rename to")],
])

const followingWords: ReadonlyMap<string, readonly string[]> = new Map([
  ["group", ["BY"]],
  ["order", ["BY"]],
  ["partition", ["BY"]],
  ["insert", phrases("into, or replace into, or ignore into")],
  ["replace", ["INTO"]],
  ["delete", ["FROM"]],
  ["do", phrases("nothing, update set")],
  // Only after DO: elsewhere a table follows.
  ["update", ["SET"]],
  ["left", phrases("join, outer join")],
  ["right", phrases("join, outer join")],
  ["full", phrases("join, outer join")],
  ["inner", ["JOIN"]],
  ["outer", ["JOIN"]],
  ["cross", ["JOIN"]],
  ["natural", phrases("join, left join, right join")],
  ["is", phrases("null, not null, true, false, distinct from, not distinct from")],
  ["is not", phrases("null, true, false, distinct from")],
  ["nulls", phrases("last, first")],
  ["with", ["RECURSIVE"]],
  ["union", phrases("all, select, values")],
  ["intersect", phrases("select, values")],
  ["except", phrases("select, values")],
  ["collate", phrases("nocase, binary, rtrim")],
  ["query", ["PLAN"]],
  ["query plan", queryStarts],
  ["begin", phrases("immediate, exclusive, deferred, transaction")],
  ["attach", ["DATABASE"]],
  ["vacuum", ["INTO"]],
  ["pragma", pragmaNames],
  ["create", phrases("table, index, unique index, view, trigger, temp table, virtual table")],
  ["drop", phrases("table, index, view, trigger, column")],
  ["alter", ["TABLE"]],
])

function functions(list: string, returnsRows: boolean): KnownFunction[] {
  return list
    .trim()
    .split("\n")
    .map((line) => {
      const text = line.trim()
      const open = text.indexOf("(")
      return { name: text.slice(0, open), signature: text.slice(open), returnsRows }
    })
}

const knownFunctions: readonly KnownFunction[] = [
  ...functions(
    `count(expression)
    sum(number)
    total(number)
    avg(number)
    min(value, ...)
    max(value, ...)
    group_concat(text, separator)
    string_agg(text, separator)
    coalesce(value, ...)
    ifnull(value, value)
    nullif(value, value)
    iif(condition, value, value)
    date(time, modifier, ...)
    time(time, modifier, ...)
    datetime(time, modifier, ...)
    strftime(format, time, modifier, ...)
    julianday(time, modifier, ...)
    unixepoch(time, modifier, ...)
    timediff(time, time)
    lower(text)
    upper(text)
    length(text)
    octet_length(value)
    substr(text, start, count)
    instr(text, part)
    replace(text, from, to)
    trim(text, characters)
    ltrim(text, characters)
    rtrim(text, characters)
    printf(format, value, ...)
    format(format, value, ...)
    concat(value, ...)
    concat_ws(separator, value, ...)
    char(code, ...)
    unicode(text)
    hex(value)
    unhex(text, ignored)
    quote(value)
    abs(number)
    round(number, digits)
    sign(number)
    random()
    randomblob(size)
    zeroblob(size)
    typeof(value)
    last_insert_rowid()
    changes()
    total_changes()
    sqlite_version()
    json(text)
    json_extract(json, path, ...)
    json_array(value, ...)
    json_object(key, value, ...)
    json_array_length(json, path)
    json_type(json, path)
    json_valid(json)
    json_set(json, path, value, ...)
    json_insert(json, path, value, ...)
    json_replace(json, path, value, ...)
    json_remove(json, path, ...)
    json_patch(json, json)
    json_quote(value)
    json_group_array(value)
    json_group_object(key, value)
    jsonb(text)
    row_number()
    rank()
    dense_rank()
    percent_rank()
    cume_dist()
    ntile(buckets)
    lag(value, offset, default)
    lead(value, offset, default)
    first_value(value)
    last_value(value)
    nth_value(value, row)`,
    false,
  ),
  ...functions(
    `json_each(json, path)
    json_tree(json, path)
    pragma_table_info(table)
    pragma_table_list()
    pragma_index_list(table)
    pragma_index_info(index)
    pragma_foreign_key_list(table)
    pragma_database_list()`,
    true,
  ),
]

/** The words of `sqliteDialect` for the completion. */
export const completionWords: CompletionWords = {
  statementStarts: phrases(`
    select, insert into, update, delete from, with, explain query plan, explain, create table,
    create index, create view, create trigger, alter table, drop table, begin, commit, rollback,
    values, replace into, pragma, attach, detach, vacuum, analyze, reindex`),
  queryStarts,
  expressionStarts: phrases(
    "not, exists, case, null, true, false, cast, current_date, current_timestamp",
  ),
  relationStarts: [],
  explainOptions: ["QUERY PLAN"],
  clauses: clauseWords,
  following: followingWords,
  // Without `default`: SQLite has it in no list of values.
  values: new Set([
    "null",
    "true",
    "false",
    "end",
    "asc",
    "desc",
    "nothing",
    "current_date",
    "current_time",
    "current_timestamp",
  ]),
  keywords: allKeywords,
  functions: knownFunctions,
}
