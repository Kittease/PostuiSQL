// What the completion offers for both MySQL and MariaDB besides the names of the catalog.
import type { CompletionWords, KnownFunction } from "../../core/index.ts"
import type { Keywords } from "./words.ts"

/** Cuts a list of words or groups of words that are separated by commas. */
function phrases(list: string): string[] {
  return list
    .split(",")
    .map((phrase) => phrase.trim().toUpperCase())
    .filter((phrase) => phrase !== "")
}

/** Reads functions, one on each line with its arguments. */
function functions(list: string, returnsRows: boolean): KnownFunction[] {
  const found: KnownFunction[] = []
  for (const line of list.split("\n")) {
    const text = line.trim()
    const open = text.indexOf("(")
    if (open === -1) continue
    found.push({ name: text.slice(0, open), signature: text.slice(open), returnsRows })
  }
  return found
}

const joins = "join, left join, inner join, right join, cross join, straight_join"
const conditions = "and, or, is null, is not null, in, not in, like, regexp, between"
const queryEnd = "group by, having, order by, limit, union, union all"

const values: ReadonlySet<string> = new Set([
  "null",
  "true",
  "false",
  "default",
  "end",
  "asc",
  "desc",
  "current_date",
  "current_time",
  "current_timestamp",
  "current_role",
  "current_user",
  "localtime",
  "localtimestamp",
  "maxvalue",
  "utc_date",
  "utc_time",
  "utc_timestamp",
])

const sharedFunctions: readonly KnownFunction[] = functions(
  `count(expression)
  sum(number)
  avg(number)
  min(value)
  max(value)
  coalesce(value, ...)
  ifnull(value, value)
  if(condition, then, else)
  nullif(value, value)
  now()
  curdate()
  curtime()
  date(timestamp)
  time(timestamp)
  year(date)
  month(date)
  day(date)
  hour(time)
  minute(time)
  second(time)
  date_format(date, format)
  str_to_date(text, format)
  date_add(date, INTERVAL count unit)
  date_sub(date, INTERVAL count unit)
  datediff(date, date)
  timestampdiff(unit, start, end)
  timestampadd(unit, count, timestamp)
  extract(unit FROM date)
  last_day(date)
  dayname(date)
  dayofweek(date)
  week(date, mode)
  quarter(date)
  unix_timestamp(date)
  from_unixtime(seconds, format)
  convert_tz(timestamp, from, to)
  sec_to_time(seconds)
  time_to_sec(time)
  lower(text)
  upper(text)
  length(text)
  char_length(text)
  concat(value, ...)
  concat_ws(separator, value, ...)
  group_concat(expression SEPARATOR text)
  substring(text, start, count)
  substring_index(text, separator, count)
  replace(text, from, to)
  trim(text)
  ltrim(text)
  rtrim(text)
  left(text, count)
  right(text, count)
  lpad(text, length, fill)
  rpad(text, length, fill)
  locate(part, text, start)
  instr(text, part)
  position(part IN text)
  insert(text, start, count, replacement)
  repeat(text, count)
  reverse(text)
  space(count)
  field(value, value, ...)
  find_in_set(text, list)
  elt(index, text, ...)
  format(number, digits)
  quote(text)
  ascii(text)
  hex(value)
  unhex(text)
  to_base64(text)
  from_base64(text)
  strcmp(text, text)
  regexp_replace(text, pattern, replacement)
  regexp_substr(text, pattern)
  regexp_instr(text, pattern)
  greatest(value, ...)
  least(value, ...)
  abs(number)
  ceil(number)
  floor(number)
  round(number, digits)
  truncate(number, digits)
  mod(number, divisor)
  power(number, exponent)
  sqrt(number)
  sign(number)
  ln(number)
  log10(number)
  exp(number)
  rand()
  md5(text)
  sha1(text)
  sha2(text, bits)
  crc32(text)
  uuid()
  json_extract(json, path, ...)
  json_unquote(json)
  json_value(json, path)
  json_object(key, value, ...)
  json_array(value, ...)
  json_arrayagg(value)
  json_objectagg(key, value)
  json_contains(json, value, path)
  json_contains_path(json, mode, path, ...)
  json_keys(json, path)
  json_length(json, path)
  json_set(json, path, value, ...)
  json_insert(json, path, value, ...)
  json_replace(json, path, value, ...)
  json_remove(json, path, ...)
  json_merge_patch(json, json, ...)
  json_search(json, mode, text)
  json_type(json)
  json_valid(text)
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
  nth_value(value, position)
  stddev_samp(number)
  var_samp(number)
  bit_and(number)
  bit_or(number)
  inet_aton(address)
  inet_ntoa(number)
  database()
  user()
  current_user()
  version()
  connection_id()
  last_insert_id()
  row_count()
  sleep(seconds)`,
  false,
)

/** What one of the servers has besides what both have. */
export interface CompletionParts {
  readonly keywords: Keywords
  /** What can start a statement or follow a word, as texts separated by commas. */
  readonly statementStarts: string
  readonly queryStarts: string
  readonly explainOptions: string
  /** What can follow `ANALYZE` when it starts a statement. */
  readonly analyzed: string
  /** What can be created, altered and dropped. */
  readonly created: string
  readonly altered: string
  readonly dropped: string
  /** What can follow `INSERT`, `DELETE` and `REPLACE`, such as `RETURNING`. */
  readonly changeEnd: string
  /** What can come before a relation in `FROM`. */
  readonly relationStarts: string
  /** Functions, one on each line with its arguments. */
  readonly functions: string
  readonly rowFunctions: string
}

/** Makes the words of a server of the family for the completion. */
export function createCompletionWords(parts: CompletionParts): CompletionWords {
  const { changeEnd } = parts
  return {
    statementStarts: phrases(parts.statementStarts),
    queryStarts: phrases(parts.queryStarts),
    expressionStarts: phrases(
      "not, exists, case, null, true, false, cast, interval, binary, current_date, current_timestamp",
    ),
    relationStarts: phrases(parts.relationStarts),
    explainOptions: phrases(parts.explainOptions),
    clauses: new Map([
      ["select", phrases(`from, as, over, separator, when, then, else, end, into, ${conditions}`)],
      [
        "from",
        phrases(`where, ${joins}, as, using, on, set, force index, ${queryEnd}, ${changeEnd}`),
      ],
      ["join", phrases(`on, using, as, set, where, ${joins}, ${queryEnd}`)],
      ["using", phrases(`where, ${joins}, on, as, set, ${queryEnd}`)],
      ["on", phrases(`${conditions}, set, where, ${joins}, ${queryEnd}`)],
      ["where", phrases(`${conditions}, ${queryEnd}, for update, ${changeEnd}`)],
      ["group", phrases("with rollup, having, order by, limit, union, union all")],
      ["having", phrases(`${conditions}, order by, limit, union, union all`)],
      ["order", phrases(`desc, asc, limit, for update, ${changeEnd}`)],
      ["limit", phrases(`offset, for update, union, union all, ${changeEnd}`)],
      ["offset", phrases("for update, union, union all")],
      ["update", phrases(`set, as, ${joins}`)],
      ["set", phrases("where, order by, limit, and, or, when, then, else, end")],
      ["into", phrases(`values, select, set, on duplicate key update, ${changeEnd}`)],
      ["values", phrases(`on duplicate key update, ${changeEnd}, order by, limit`)],
      ["returning", phrases("as")],
      [
        "table",
        phrases(`add column, drop column, modify column, change column, rename column, rename to,
          add index, drop index, add primary key, add constraint, drop constraint, engine,
          auto_increment, comment`),
      ],
    ]),
    following: new Map([
      ["group", ["BY"]],
      ["order", ["BY"]],
      ["partition", ["BY"]],
      ["insert", phrases("into, ignore into")],
      ["replace", ["INTO"]],
      ["ignore", ["INTO"]],
      ["delete", ["FROM"]],
      ["duplicate", ["KEY UPDATE"]],
      ["left", phrases("join, outer join")],
      ["right", phrases("join, outer join")],
      ["inner", ["JOIN"]],
      ["outer", ["JOIN"]],
      ["cross", ["JOIN"]],
      ["natural", phrases("join, left join, right join")],
      ["force", ["INDEX"]],
      ["is", phrases("null, not null, true, false")],
      ["is not", phrases("null, true, false")],
      ["with", ["RECURSIVE"]],
      ["union", phrases("all, select, values")],
      ["intersect", phrases("select, values")],
      ["except", phrases("select, values")],
      ["start", phrases("transaction, transaction read only")],
      [
        "show",
        phrases(`tables, databases, columns from, index from, create table, create view,
          table status, processlist, variables like, status like, warnings, grants, engines`),
      ],
      ["analyze", phrases(parts.analyzed)],
      ["create", phrases(parts.created)],
      ["drop", phrases(parts.dropped)],
      ["alter", phrases(parts.altered)],
    ]),
    values,
    keywords: [...parts.keywords.all].map((word) => word.toUpperCase()).sort(),
    functions: [
      ...sharedFunctions,
      ...functions(parts.functions, false),
      ...functions(parts.rowFunctions, true),
    ],
  }
}
