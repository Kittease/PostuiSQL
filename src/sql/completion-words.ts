// The words completion offers that do not come from the catalog.
import { keywords } from "./keywords.ts"

function lines(list: string): string[] {
  return list
    .trim()
    .split("\n")
    .map((line) => line.trim())
}

function phrases(list: string): string[] {
  return list.split(",").map((phrase) => phrase.trim().toUpperCase())
}

/** What can start a statement. */
export const statementStarts: readonly string[] = phrases(`
  select, insert into, update, delete from, with, explain, explain analyze, create table,
  create index, create view, alter table, drop table, truncate, begin, commit, rollback, values,
  table, merge into, set, show, vacuum, analyze, refresh materialized view, grant, revoke`)

/** What can start a query, or what `WITH` ends with. */
export const queryStarts: readonly string[] = phrases(
  "select, insert into, update, delete from, values, with, table",
)

/** What can start an expression. */
export const expressionStarts: readonly string[] = phrases(`
  not, exists, case, null, true, false, cast, array, any, current_date, current_timestamp`)

const joins = "join, left join, inner join, right join, full join, cross join"
const conditions = `and, or, is null, is not null, in, not in, like, ilike, between`
const queryEnd = "group by, having, order by, limit, offset, union, union all"

/** What usually follows a name or a value, by the clause it is in. The likeliest come first. */
export const clauseWords: ReadonlyMap<string, readonly string[]> = new Map([
  ["select", phrases(`from, as, over, filter, when, then, else, end, ${conditions}`)],
  ["from", phrases(`where, ${joins}, as, using, on, set, ${queryEnd}, returning`)],
  ["join", phrases(`on, using, as, where, ${joins}, ${queryEnd}`)],
  ["using", phrases(`where, ${joins}, on, as, ${queryEnd}, returning`)],
  ["on", phrases(`${conditions}, where, ${joins}, ${queryEnd}, when matched then`)],
  ["where", phrases(`${conditions}, ${queryEnd}, returning, for update`)],
  ["group", phrases("having, order by, limit, offset, union, union all")],
  ["having", phrases(`${conditions}, order by, limit, offset, union, union all`)],
  ["order", phrases("desc, asc, nulls last, nulls first, limit, offset, for update")],
  ["limit", phrases("offset, for update, union, union all")],
  ["offset", phrases("limit, for update, union, union all")],
  ["update", phrases("set, as")],
  ["set", phrases("where, from, returning, and, or, when, then, else, end")],
  ["into", phrases("values, select, default values, as, on conflict, returning, using")],
  ["values", phrases("on conflict, returning, order by, limit")],
  ["conflict", phrases("do nothing, do update set, where, returning")],
  ["returning", phrases("as")],
  [
    "table",
    phrases(`add column, drop column, alter column, rename column, rename to, add constraint,
      drop constraint, cascade, restrict`),
  ],
])

/** What must follow a keyword, or two, that is not complete alone. */
export const followingWords: ReadonlyMap<string, readonly string[]> = new Map([
  ["group", ["BY"]],
  ["order", ["BY"]],
  ["partition", ["BY"]],
  ["insert", ["INTO"]],
  ["merge", ["INTO"]],
  ["delete", ["FROM"]],
  ["do", phrases("nothing, update set")],
  // Only after DO or in MERGE: elsewhere a table follows.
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
  ["intersect", phrases("all, select, values")],
  ["except", phrases("all, select, values")],
  [
    "create",
    phrases(`table, index, unique index, view, or replace view, materialized view, schema, type,
      or replace function, extension, sequence, trigger, role, database`),
  ],
  [
    "drop",
    phrases(`table, index, view, materialized view, column, constraint, schema, type, function,
      extension, sequence, trigger, role, database`),
  ],
  [
    "alter",
    phrases(
      "table, column, index, view, materialized view, schema, type, sequence, role, database",
    ),
  ],
])

/** Every single keyword, in upper case and sorted. */
export const allKeywords: readonly string[] = [...keywords].map((word) => word.toUpperCase()).sort()

/** A function of PostgreSQL. */
export interface KnownFunction {
  readonly name: string
  /** Its arguments, in parentheses. */
  readonly signature: string
  /** True when it returns rows, so that it can follow `FROM`. */
  readonly returnsRows: boolean
}

function functions(list: string, returnsRows: boolean): KnownFunction[] {
  return lines(list).map((line) => {
    const open = line.indexOf("(")
    return { name: line.slice(0, open), signature: line.slice(open), returnsRows }
  })
}

/** The functions used most, the likeliest first. */
export const knownFunctions: readonly KnownFunction[] = [
  ...functions(
    `count(expression)
    sum(number)
    avg(number)
    min(value)
    max(value)
    coalesce(value, ...)
    now()
    date_trunc(unit, timestamp)
    to_char(value, format)
    extract(field FROM timestamp)
    lower(text)
    upper(text)
    length(text)
    round(number, digits)
    nullif(value, value)
    greatest(value, ...)
    least(value, ...)
    concat(value, ...)
    concat_ws(separator, value, ...)
    substring(text, start, count)
    replace(text, from, to)
    trim(text)
    ltrim(text, characters)
    rtrim(text, characters)
    btrim(text, characters)
    left(text, count)
    right(text, count)
    lpad(text, length, fill)
    rpad(text, length, fill)
    split_part(text, separator, position)
    strpos(text, part)
    position(part IN text)
    initcap(text)
    reverse(text)
    repeat(text, count)
    starts_with(text, prefix)
    format(format, value, ...)
    md5(text)
    regexp_replace(text, pattern, replacement, flags)
    regexp_match(text, pattern, flags)
    abs(number)
    ceil(number)
    floor(number)
    trunc(number, digits)
    mod(number, divisor)
    power(number, exponent)
    sqrt(number)
    sign(number)
    random()
    age(timestamp, timestamp)
    date_part(field, timestamp)
    date_bin(stride, timestamp, origin)
    make_date(year, month, day)
    make_interval(years, months, weeks, days, hours, mins, secs)
    to_date(text, format)
    to_timestamp(text, format)
    to_number(text, format)
    clock_timestamp()
    array_agg(value)
    string_agg(text, separator)
    bool_and(boolean)
    bool_or(boolean)
    json_agg(value)
    jsonb_agg(value)
    json_object_agg(key, value)
    jsonb_object_agg(key, value)
    json_build_object(key, value, ...)
    jsonb_build_object(key, value, ...)
    json_build_array(value, ...)
    jsonb_build_array(value, ...)
    to_json(value)
    to_jsonb(value)
    jsonb_set(target, path, value)
    jsonb_typeof(value)
    jsonb_array_length(array)
    jsonb_pretty(value)
    row_to_json(record)
    array_length(array, dimension)
    cardinality(array)
    array_append(array, value)
    array_remove(array, value)
    array_position(array, value)
    array_to_string(array, separator)
    string_to_array(text, separator)
    row_number()
    rank()
    dense_rank()
    ntile(buckets)
    lag(value, offset, default)
    lead(value, offset, default)
    first_value(value)
    last_value(value)
    percentile_cont(fraction)
    percentile_disc(fraction)
    stddev(number)
    variance(number)
    gen_random_uuid()
    nextval(sequence)
    currval(sequence)
    current_setting(name)
    pg_size_pretty(bytes)
    pg_total_relation_size(relation)
    pg_relation_size(relation)
    pg_typeof(value)
    version()`,
    false,
  ),
  ...functions(
    `generate_series(start, stop, step)
    unnest(array)
    jsonb_array_elements(array)
    jsonb_array_elements_text(array)
    jsonb_each(object)
    jsonb_each_text(object)
    jsonb_object_keys(object)
    json_array_elements(array)
    json_each(object)
    regexp_matches(text, pattern, flags)
    regexp_split_to_table(text, pattern)
    string_to_table(text, separator)`,
    true,
  ),
]
