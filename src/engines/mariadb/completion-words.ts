// What the completion offers for MariaDB besides the names of the catalog.
import type { CompletionWords } from "../../core/index.ts"
import { createCompletionWords } from "../mysql/create-completion-words.ts"
import { mariadbKeywords } from "./keywords.ts"

/** The words of `mariadbDialect` for the completion. */
export const mariadbCompletionWords: CompletionWords = createCompletionWords({
  keywords: mariadbKeywords,
  // Its EXPLAIN never runs the statement: ANALYZE does.
  statementStarts: `
    select, insert into, update, delete from, replace into, with, explain, analyze, create table,
    create index, create view, alter table, drop table, truncate, start transaction, commit,
    rollback, show, describe, use, set, set statement, call, values, analyze table, grant, revoke`,
  queryStarts: "select, insert into, update, delete from, replace into, values, with",
  explainOptions: "extended, partitions, format = json",
  analyzed: "table, format = json, select, insert into, update, delete from, replace into, with",
  created: `
    table, or replace table, temporary table, index, unique index, fulltext index, view,
    or replace view, database, sequence, procedure, or replace procedure, function,
    or replace function, trigger, event, user, role`,
  altered: "table, view, database, sequence, procedure, function, event, user",
  dropped: `
    table, index, view, column, constraint, primary key, foreign key, database, sequence, procedure,
    function, trigger, event, user, role`,
  changeEnd: "returning",
  relationStarts: "",
  functions: `
    nextval(sequence)
    lastval(sequence)
    setval(sequence, value)
    nvl(value, value)
    nvl2(value, then, else)
    to_char(date, format)
    add_months(date, count)
    median(number)
    json_query(json, path)
    json_exists(json, path)
    json_detailed(json)
    json_compact(json)
    json_overlaps(json, json)
    json_normalize(json)
    sformat(format, value, ...)
    natural_sort_key(text)
    uuid_v7()
    column_json(columns)`,
  rowFunctions: "json_table(json, path COLUMNS (...))",
})
