// What the completion offers for MySQL besides the names of the catalog.
import type { CompletionWords } from "../../core/index.ts"
import { createCompletionWords } from "./create-completion-words.ts"
import { mysqlKeywords } from "./keywords.ts"

/** The words of `mysqlDialect` for the completion. */
export const mysqlCompletionWords: CompletionWords = createCompletionWords({
  keywords: mysqlKeywords,
  statementStarts: `
    select, insert into, update, delete from, replace into, with, explain, explain analyze,
    create table, create index, create view, alter table, drop table, truncate, start transaction,
    commit, rollback, show, describe, use, set, call, values, table, analyze table, grant, revoke`,
  queryStarts: "select, insert into, update, delete from, replace into, values, with, table",
  explainOptions: "analyze, format = json, format = tree",
  analyzed: "table",
  created: `
    table, temporary table, index, unique index, fulltext index, view, or replace view, database,
    procedure, function, trigger, event, user, role`,
  altered: "table, view, database, procedure, function, event, user",
  dropped: `
    table, index, view, column, constraint, primary key, foreign key, database, procedure, function,
    trigger, event, user, role`,
  changeEnd: "",
  relationStarts: "lateral",
  functions: `
    any_value(value)
    bin_to_uuid(bytes, swap)
    uuid_to_bin(text, swap)
    is_uuid(text)
    json_pretty(json)
    json_overlaps(json, json)
    json_storage_size(json)
    json_schema_valid(schema, json)
    regexp_like(text, pattern, flags)
    grouping(expression)`,
  rowFunctions: "json_table(json, path COLUMNS (...))",
})
